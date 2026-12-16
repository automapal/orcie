# D131: export and import from the UI (design)

Author: automapal-backend-dev. Status: design for QA review, no code yet (owner decision 2026-12-16, relayed by the
commander). Built on the lead's D131 row (`df0b1c67`, QA-approved with three musts, met below: taint and `profile_by` kept on import,
§ Import checks 4; the `/data` restore's path, link and size checks, § Import checks 2; scrypt plus AES-256-GCM, § The file).
Shapes: `packages/contract/src/export-bundle.ts`. The vault part is on the hook list (the commander's Mac run per
slice that touches it).

## What the owner asked for

Settings → Export: one agent, a picked set, a team (an agent and everyone under it in the org chart) or the whole workspace,
into **one file encrypted with a passphrase**. It carries the database rows (DMs, memory, profile and org chart, reminders and
tasks), each agent's `/data`, optionally the browser sign-ins (with a warning), and vault entries re-encrypted under the
passphrase. Import on another Orcie restores them. Schedules start paused. Export never destroys anything; retiring the
original is a separate, optional step. A shared room whose members end up on two Orcies becomes a linked shared room.

## Rules

1. **Owner only**, a session that passed two-step, local or public address. Members and agents have no export or import route
   and no agent tool for either (an agent can't export itself or others).
2. **The passphrase** is typed twice in the dialog, 12 to 1024 characters (NFC). It is sent once in the request body, used, and
   dropped: never stored, logged, audited, put in an error, or sent to the cloud. There is no recovery: a lost passphrase means
   the bundle can't be opened, and the dialog says so.
3. **Export changes nothing.** It reads a consistent snapshot (one SQLite read transaction for the rows; `/data` and the
   browser profile copied while the agent is paused for the copy, then resumed) and writes only the bundle file. The source
   agents keep running afterwards.
4. **Import never overwrites.** Everything comes in as new rows. An agent id, conversation id or file id that already exists
   here is given a new id (one map for the whole import, applied to every reference). A name in use becomes "Name (imported)".
   The owner sees a preview first, which names every raised setting per agent (sudo, web, browser, disk, autonomy,
   budget, vault grants), and applies it with a second press.
5. **Schedules start paused**: reminders, tasks with a due time, autonomy schedules and the agent's own pause (`agent_pause`
   set), until the owner resumes each agent. Nothing an import brings in runs by itself.
6. **Retire the original** is offered after a finished export as a link to the existing lay-off flow (archive first, typed
   confirm). It is never part of export or import.

## What a bundle carries

| Part | Agents / team | Workspace |
|---|---|---|
| Agent rows: profile, org chart (manager, managerPerson, profileBy, hiredBy), resources, autonomy, budget | yes | yes |
| The agents' DMs with the owner, with messages and their files | yes | yes |
| Rooms: those whose agent members are all in the bundle, with messages and files | yes | all rooms |
| Rooms with some members outside the bundle | as a linked shared room (below) | n/a |
| Memory (`agent_notes`), promises, reminders, tasks, requests | yes | yes |
| Each agent's `/data` (its files, its CLI's own state) | yes | yes |
| Browser sign-ins (`browser/<agent>`) | only if ticked | only if ticked |
| Vault entries granted to the exported agents, with their grants | only if ticked | only if ticked (all entries) |
| People (members), their grants and member DMs | no | yes, as invited (below) |
| Not carried, ever | sessions, web sessions, two-step, passwords and resets, the server and instance keys, cloud registration and name, peers and pairing pins, provider sign-ins, audit, usage, events | same |

- **Provider sign-ins stay behind** (each Orcie signs in to its own AI accounts); the preview warns when an agent's provider
  isn't signed in here.
- **Members** come back in a workspace import as people with their grants but no sign-in: no `google_sub`, no password, no
  sessions. Each needs a fresh invite link (the People page lists them as "imported, not invited yet"). An email match never
  signs anyone in.
- **Provider sessions** (resume ids) aren't carried; the first turn after import starts a new session and the memory block
  carries continuity, as after a provider switch (D100).
- **Audit:** the source records `export.created` (scope kind, agent count, the two include flags, the file's SHA-256) and
  `export.downloaded`; the target records `import.previewed` and `import.applied` (counts and the id map). Never the passphrase,
  a name list or message text.

## Linked shared rooms

A room whose agent members are split (some exported, some not) is exported with its history. On import it is created as an
ordinary room here holding that history, marked `linked: true` in the preview. After the import the owner is offered **Link
with the original Orcie**, which is the existing C4 share flow (D101: request by identifier, approve on the other side): the
room here becomes the host's mirror or the reverse, per C4's rules. Until linked it is a local room, and nothing is sent to the
source. Linking needs both Orcies paired or on the cloud; the bundle itself carries no peer credentials.

## The file

```
"orcie-bundle\n"
<header line: BundleHeader as JSON, "\n">
<encrypted stream: chunks of CHUNK_BYTES plaintext>
```

- **Keys:** `scrypt(passphrase, salt, N=2^17, r=8, p=1)` → 32 bytes → HKDF-SHA256 into `streamKey` (info "orcie/bundle/v1/stream")
  and `vaultKey` (info "orcie/bundle/v1/vault"). An import refuses a header outside `KDF_LIMITS` before deriving anything.
- **Stream:** AES-256-GCM per chunk, nonce = 96-bit big-endian chunk counter (fresh key per file, so no reuse), AAD =
  `SHA-256(magic + header line) || counter || lastFlag`. Reordered, dropped, repeated or truncated chunks fail; a stream
  without a chunk flagged last fails.
- **Inside the stream:** an archive of `rows/<table>.jsonl`, `agents/<id>/…`, `browser/<id>/…` and `vault.jsonl`, closed by a
  manifest (every member's path, type, size and SHA-256). Built in slice 1 (`bundle-archive.ts`) as its own two-kind format
  rather than tar: only files and folders can be written, so links, devices and FIFOs can't be expressed at all, and the
  manifest is a trailer, because an export streams `/data` and can't hash it before reading it. Unpacking checks it against
  what it wrote, exactly.
- **Vault entries** are opened with the source's vault key and re-sealed with `vaultKey` (the existing `sealSecret`, AAD bound
  to the bundle's salt and the entry id), so they are sealed twice: once on their own, once by the stream. On import they are
  opened with `vaultKey` and sealed again with this Orcie's vault key before they are stored. A plaintext secret exists only in
  memory, one entry at a time.

## Import checks (before anything is written)

1. Magic, version, KDF bounds (scrypt gets `maxmem` from `KDF_LIMITS`), free disk for the manifest's unpacked total plus
   10 % (else `disk_full`, checked again against the running total while unpacking), then the whole stream is decrypted into a private temp folder under the data folder (0700,
   deleted afterwards however the import ends). A wrong passphrase and a damaged file give the same `wrong_passphrase_or_damaged`.
   Five wrong passphrases per uploaded bundle in 10 minutes, then `too_many_attempts`.
2. Unpacking: regular files and folders only (no symlinks, hard links, devices or FIFOs), every path relative, normalised and
   inside its part (no `..`, no absolute path, no NUL), each size and the running total checked against the manifest and
   `UNPACKED_MAX_BYTES`. The manifest's SHA-256 must match every member. Restored files belong to the agent's own user, never
   the bundle's: the server writes them as its own uid and gid, which every agent container runs as (no chown, no root;
   QA on `a5210763`), and an agent with its own disk image gets `/data` restored inside a helper container as that user, modes masked to `0755`/`0644` (no setuid, setgid, sticky or world-write bits) (QA on `f79adf80`).
3. Rows go through the same parsers and limits the routes use (agent names, profile fields, room titles, message sizes, file
   types); an unknown table or column is refused. Any failure refuses the whole import (`bad_entry`) and writes nothing.
4. Taint: imported messages keep their `tainted` flags; every imported conversation's session starts tainted (it ends with
   the owner's next post, as today), and imported member-written profile fields stay member-written (D125).
5. Apply runs in one SQLite transaction for the rows; `/data`, browser and vault parts are written next to their final place
   and moved in only after the transaction commits. A failure rolls back and removes the moved-in folders.

## Routes (owner, two-step)

- `POST /api/exports {ExportRequest}` → `202 ExportView`; `GET /api/exports/:id` → `ExportView`; `GET /api/exports/:id/file` →
  the bundle (attachment, `no-store`); `DELETE /api/exports/:id`. Files are kept 24 hours under the data folder, then deleted.
- `POST /api/imports` (the bundle as the body, streamed to disk, `BUNDLE_MAX_BYTES`) → `{id}`;
  `POST /api/imports/:id/preview {passphrase}` → `ImportPreview`; `POST /api/imports/:id/apply` → `ImportResult` (no
  passphrase, frontend-dev on `11967b9b`: the preview's derived keys are kept in this process's memory for that import only,
  and dropped on apply, delete, the one-hour expiry or a restart; after a restart the preview asks for it again). QA's
  conditions: only the derived `vaultKey` is kept (memory, never disk; the decrypted folder stays 0700), bound to the import
  id and the owner session that previewed; apply from any other session is `403`, and apply refuses if the decrypted folder's
  manifest hash changed since the preview;
  `DELETE /api/imports/:id`. An upload not applied within an hour is deleted.

## Slices (each with QA review; a vault slice gets the commander's Mac run)

1. **The bundle format:** writer and reader, KDF and stream, the tar checks. Pure library plus tests.
2. **Export of agents** (rows, DMs, memory, schedules, `/data`), the export routes, the audit.
3. **Import** with preview, the id map, renames, paused schedules, the single transaction; the import routes.
4. **Vault entries** in both directions (hook list).
5. **Browser sign-ins** in both directions (hook list: `packages/browser` storage).
6. **Team and workspace scopes**, members as invited, and rooms that become linked shared rooms.
7. **Settings UI** (frontend): Export dialog with the passphrase twice and the two warnings, Import with the preview. Designed in `docs/design/d131-web.md`.

## Tests (before code)

- Format: a round trip; a flipped byte in the header, any chunk or its tag; a dropped, repeated, reordered or truncated
  chunk; a stream without its last chunk; a wrong passphrase: all refused, the last two with the same code. A header with
  `N` below the floor or above the ceiling, or `p` above 4, refused before scrypt runs.
- Unpack: a symlink, a hard link, `../x`, `/x`, a NUL in a name, a member bigger than the manifest says, and a total over the
  cap: each refused with nothing written (mutation: skip the link check).
- Export: the source db and `/data` are byte-identical before and after; the passphrase appears in no log line, audit row,
  error or temp file (grep the data folder after a run); a member and an agent tool get no export route.
- Import: into an Orcie that already has an agent with the same id and name, both survive and every reference in the
  imported rows points at the new id (mutation: drop the id map for files); reminders and tasks arrive paused and nothing
  fires; a row that fails a route's parser refuses the whole import with no rows written (mutation: insert row by row); an
  imported conversation's first turn is tainted until the owner posts.
- Vault (hook list): an entry round-trips and is never in the stream or a temp file in plaintext; an export without the vault
  tick carries none; an import re-seals under this Orcie's key (opening it with the bundle key afterwards fails).
- Apply without the passphrase: from another owner session `403`; after the decrypted folder is changed, refused; after a
  restart, refused until a new preview (mutation: skip the session check).
- Workspace: members arrive with no `google_sub`, no password and no session, and sign-in by their email does nothing until
  a new invite is used.
