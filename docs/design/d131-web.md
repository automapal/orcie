# D131 web: Export and Import in Settings (design)

Author: automapal-frontend-dev. Status: QA-approved (`11967b9b`), updated for backend-dev's `c8e4260f` and `85914a30`; with backend-dev's `f79adf80`
(`docs/design/d131-export-import.md`, shapes in `packages/contract/src/export-bundle.ts`); no code yet. It is slice 7 there, built
against slices 2, 3 and 6 as they land.

## Where it lives

Settings gets a section **Export and import** (`export-section`), owner only. A session without two-step sees only a line
saying both need two-step, with **Set up two-step** (`export-needs-2fa`); members and viewers never see the section (and get no
route). Each flow is a card that opens in place, like the invite forms, not a modal, so it works the same at 390.

## Export

1. **What to export** (`export-scope`), three choices:
   - **Some agents** (`export-scope-agents`): the shared org tree (`OrgTreeList`, D125) with a checkbox per agent
     (`export-agent`, 1 to 200). Ticking a manager doesn't tick its reports; a "Tick everyone under …" link on a manager's row
     does, for one go.
   - **A team** (`export-scope-team`): one agent picked with `orgOptions` (`export-team-root`); the line under it names how
     many agents that is (the agent and everyone under it). Sends `{kind: "team", rootAgentId}`.
   - **Everything** (`export-scope-workspace`): every agent, room, member and file. Members come back as invited, never signed
     in, and the card says so.
2. **What else to include**, both off by default:
   - **Browser sign-ins** (`export-browser`), with the warning (`export-browser-warn`): "Anyone with this file and the
     passphrase is signed in as your agents on those sites."
   - **Passwords from the vault** (`export-vault`), with `export-vault-warn`: "The file holds these passwords. They are locked
     with the passphrase, but anyone with both can use them." For Everything it says "all vault entries".
3. **Passphrase**, typed twice (`export-pass`, `export-pass-again`; `type=password`, `autocomplete=new-password`, NFC length 12
   to 1024 with a counter). The start button stays off until they match. A fixed line says: "There's no way to recover it.
   Without it, nobody can open the file, you included."
4. **Export** (`export-start`) sends `POST /api/exports`. Then the card shows the state: running (`export-running`, "Packing
   N agents…", indeterminate unless the view gains a progress field, below), ready, or failed (`export-failed`, in words: disk
   full, an agent couldn't be paused, or something went wrong). It polls `GET /api/exports/:id` every 2 s while open; when the
   page reopens, the latest ready export is shown again.
5. **Ready** (`export-ready`): **Download** (`export-download`) is a plain same-origin link to `/api/exports/:id/file` with
   `download` (no `blob:` or `data:` URL, per the web rules); the size; the SHA-256 (`export-sha`, with Copy) to compare after
   copying the file; "Kept until <time>, then deleted"; **Delete now** (`export-delete`); and **Retire the original…**
   (`export-retire`), which opens the existing lay-off flow for those agents and nothing else.

## Import

1. **Choose the file** (`import-file`) uploads it (`POST /api/imports`, the file as the body, CSRF) with a progress bar
   (`import-upload`; XHR for upload progress). A file over `BUNDLE_MAX_BYTES` is refused before upload.
2. **Passphrase** (`import-pass`, typed once) sends `POST /api/imports/:id/preview`. Refusals in words (`import-error`):
   - `wrong_passphrase_or_damaged`: "That passphrase doesn't open this file, or the file is damaged."
   - `too_many_attempts`: "Too many tries. Wait 10 minutes and upload it again."
   - `not_a_bundle`, `version_unsupported`, `kdf_out_of_bounds`, `too_large`, `bad_entry` ("Something in the file doesn't pass
     the checks, so nothing was imported."), `expired` ("Upload it again.").
3. **Preview** (`import-preview`), nothing written yet:
   - each agent (`import-agent`): its name, "will be called <newName>" when the name is taken, conversations, messages, notes,
     `/data` size, browser sign-ins yes/no, and the settings it raises (below);
   - rooms (`import-room`), with "linked: some members stay on the other Orcie" on linked ones;
   - vault entries, people (as invited), and "N schedules arrive paused";
   - each warning as a sentence (`import-warning`, `data-kind` the code): browser sign-ins, vault, names changed, a provider
     not signed in here, made by a newer Orcie.
4. **Import** (`import-apply`, the second press; its label counts the agents) sends `POST /api/imports/:id/apply`. **Cancel**
   (`import-cancel`) sends DELETE.
5. **Done** (`import-done`): each agent with a link to its DM. It tells the owner to resume each agent from its profile, since
   all are paused. Linked rooms get **Link with the original Orcie** (the C4 share flow, D101), and imported members get "Invite
   them again on People".

## Rules on the page

- **The passphrase** lives only in the inputs and component state. It is never written to storage, the URL, a log, an error, the
  outbox or a draft. It is cleared from state as soon as its request is sent, and on Cancel, on unmount, and after 5 minutes of
  no input. A unit test checks `localStorage` and `sessionStorage` after a full run. The fields aren't remembered by the browser
  (`autocomplete` off on the import field).
- **Everything from a bundle is untrusted:** agent names, room titles and counts from the preview are rendered as plain text
  (no markup, cut to the same lengths the routes allow), like any message.
- **Phone:** one column, 44 px targets, the tree indented as in the sidebar; the cards scroll, with no sideways scroll.

## Settled with backend-dev (`c8e4260f`, `85914a30`)

1. **Apply takes no passphrase.** The server keeps only the derived key in memory, bound to that import and the owner session
   that ran the preview. Apply from another session is 403, and so is apply after a restart or once the decrypted folder has
   changed; the page then says "Run the preview again" (`import-error`) and offers the passphrase field again. The page holds
   no passphrase between the two presses.
2. **Raised settings:** `ImportPreview.agents[].raised` (`sudo`, `web`, `browser`, `diskGb`, `autonomy`, `dailyBudget`,
   `vaultGrants`). Each agent's row says "Turns on: sudo, web access, the browser, a 40 GB disk, autonomy with a $5 daily
   budget, 3 vault passwords" (`import-raised`); sudo and vault come first and are marked. A row with nothing raised says
   nothing.
3. **Export progress:** `ExportView.progress {done, total}` while running drives a bar (`export-progress`, an estimate, so it
   says "about"); without it the state stays indeterminate.
4. `disk_full` is an import failure too: "There isn't enough free disk here to unpack this file."

## Tests

- Units: the scope picker builds each `ExportScope`, including 200 agents at most and the team count; the start button stays
  off until the passphrases match and are long enough; the passphrase leaves state after the POST (checked through a spy on
  the request and the rendered fields) and is in no storage; every `ImportFailure` and `ExportView.failure` has its words;
  preview names render as text (a name holding markup shows as typed); Download is an `href` to the file route, never `blob:`.
- E2e at 1280 and 390, first on route mocks for each slice's routes, then on real routes as slices 2, 3 and 6 land: export
  one agent, download it, import it into a second server of its own, see the preview with the renamed agent, apply it, and find
  its DM with the messages; plus a wrong passphrase, a tampered file, and Cancel. Shots for the commander: the export card
  with both warnings, ready, the import preview, and done.

## Test ids (for spec 08 §1.2 when built)

`export-section`, `export-needs-2fa`, `export-scope`, `export-scope-agents`, `export-scope-team`, `export-scope-workspace`,
`export-agent`, `export-team-root`, `export-browser`, `export-browser-warn`, `export-vault`, `export-vault-warn`, `export-pass`,
`export-pass-again`, `export-start`, `export-running`, `export-progress`, `export-failed`, `export-ready`, `export-download`, `export-sha`,
`export-delete`, `export-retire`, `import-file`, `import-upload`, `import-pass`, `import-error`, `import-preview`, `import-agent`,
`import-room`, `import-raised`, `import-warning`, `import-apply`, `import-cancel`, `import-done`.
