# D1632: the generic sign-in plugin contract (several providers, stable links, join policy, errors)

Status: proposed. Issue #1632 (parent #1440). Design only; no code lands with this note. [automapal-orcie-be]

Builds on #1444 (the `IdentityProvider` port, Google behind it) and [plugin-host.md](plugin-host.md) §4 (the `signin` port:
`begin`, `complete`, `linked`, core-owned callback, state and replay set). The owner's rule stands: Feishu OAuth, the tenant
check, its bot and its assistant live in the pilot's own plugin. Core gets only the generic contract below, and no vendor name,
endpoint or claim shape appears in core.

## 0. Where we are today

- `adapters/google-idp.ts`: `IdentityProvider` is the OIDC shape (authorize URL, code exchange, keys, issuers) used by Google and
  the test fake. `adapters/plugin-routes.ts`: `IdentityProviderPort` (`begin`, `complete`, `linked`) is what a plugin `signin`
  entry becomes; `complete` returns `{sub, email?, name?}`. Core's half (`signedIn`) still answers `not_available`.
- `people` keeps one `google_sub` column (unique per workspace). A person is found by that sub, and there is no other link.
- A stranger who signs in with Google on the public address becomes `pending` (member-access.ts); invite links can
  `letInWithoutAsking` with `role` member or viewer. Roles are `owner | member | viewer`, plus a scoped owner (`ownerScope`) and
  D125 managers. Routes carry one `access` level (`owner`, `member`, `viewer`, `session`, `public`, ...).
- The login page (`SignedOut.tsx`) reads `GET /api/auth/methods` → `{google, lan, automapal}`: fixed booleans, no list.
- A plugin refusal is audited `plugin.signin <id> refused <code>`; the user sees one generic error.

## 1. Several identity sources on the login page, each on/off

One registry in core: **sign-in sources**. Each source has an id, a label, a kind and an owner switch.

| kind | id | where it comes from |
|---|---|---|
| `google` | `google` | built in (the OIDC `IdentityProvider`, unchanged) |
| `password` | `password` | built in (members' password sign-in) |
| `plugin` | `<pluginId>--<signinId>` | each `register {port:"signin", id, label}` of an enabled plugin (plugin-host.md §4) |

- Both kinds sit behind one internal interface, `SigninSource { id, kind, label, begin, complete }`. Google's `begin`/`complete`
  wrap today's authorize/exchange/`verifyIdToken`. A plugin's are `pluginSigninProvider`. Everything after `complete` (§2-§4) is
  the same code for every source. This is the "move Google behind the port" step of #1444 finished at the call site.
- The owner's switch is stored per source id in a new `signin_sources (workspace_id, id, enabled, join_policy, join_role,
  updated_at)` table. Defaults: Google and password keep today's state (on where configured today). A newly registered plugin
  source starts **off**, so installing a plugin never opens a new door by itself.
- `GET /api/auth/methods` gains `sources: [{id, kind, label, state: "ok" | "unavailable"}]`, listing enabled sources only. The
  old booleans stay for one release. A plugin that is stopped or "failing" (supervisor, plugin-host.md §7) is listed as
  `unavailable`: the button shows but is disabled, and `/plugins/<id>/signin/start` answers 503 without calling it.
- Labels come from the manifest (already checked: plain text, length-capped). The web renders them as text and gives plugin
  buttons one neutral style. No plugin-supplied icon, colour or HTML. A `signin` label that contains "Orcie" (case-folded,
  after NFKC) is refused at `register` (`bad_label`), so neither the button nor "‹label› said:" (§4) can pass for core.
- Settings → Sign-in (owner only, two-step like other access settings) lists every source with its switch and join policy (§3).
  Turning a source off ends no sessions (an open choice, §7), but it refuses new sign-ins and `start`.
- The owner's own sign-in is never locked out: the last enabled source that can reach the owner cannot be turned off (409
  `last_owner_source`), and the local/LAN path is never in this list.

## 2. A stable link: (source, tenant, sub), never email

New table, replacing the lookup by `people.google_sub`:

```
identity_links (workspace_id, source_id, tenant, sub, person_id, created_at, last_used_at,
                PRIMARY KEY (workspace_id, source_id, tenant, sub))
INDEX identity_links_by_person (workspace_id, person_id)
```

- `tenant` is the issuer or tenant the source vouches for. For Google it is one fixed value, `accounts.google.com`: core never
  stores the raw `iss`, because Google sends it with or without `https://`, and storing it raw would split one person into two
  links. Google's `hd` is not the tenant either (a Google sub is unique across Google, and `hd` changes when an account moves
  domain); it stays a display hint. For password the tenant is `""`. For a
  plugin, `signin.complete` may return `tenant` (same text rule as `sub`: 1-255 of `[A-Za-z0-9._:-]`). A missing one is stored as
  `""`. A **different tenant with the same sub is a different identity** and never reaches the first person.
- Sign-in finds the person by `(source_id, tenant, sub)` only. Email from a source is a display hint (shown, updated on the
  person's card) and is **never** used to find, merge or link a person. Changing email at the provider changes nothing here.
- Migration: one step copies each `people.google_sub` into `identity_links ('google', 'accounts.google.com', sub, id)`. Owner
  cloud subs (`cloud:` prefix) map to source `cloud`. The column stays read-only for one release, then goes. The step:
  - is **safe to run twice**: `INSERT ... ON CONFLICT (workspace_id, source_id, tenant, sub) DO NOTHING`, inside one transaction
    with a `schema_migrations` row, so a crash halfway leaves nothing and a rerun adds nothing;
  - **never matches by email**: it reads only `people.id` and `people.google_sub`; a person without a sub gets no link, and
    two people with the same email stay two people;
  - is **tested on a copy of a pre-upgrade database** (a fixture made by the last released server, with owner, members, a
    pending person, a `cloud:` owner and a removed person), checking row counts, that each old sub signs in as the same
    person, and that a second run changes nothing.
- A person may have several links (Google and a plugin, say). New links come only from: a first sign-in that the join policy
  lets in (§3), an invite link the person opened, or plugin-host.md's "Link my account" while signed in. Never by matching email.
- Settings → People → a person shows "Signed in with": source label, tenant (shortened), first and last use. **The sub is never
  shown**, only a short hash of it, enough to tell two links apart. The owner can **Unlink** one (two-step). That deletes the
  row, ends that person's sessions made through it, sends the plugin `person.forget`-style `signin.unlinked {id, personRef}`, and
  audits `people.unlink <personId> <sourceId>`. Unlinking the owner's last link is refused.
- Removing a person deletes their links. Removing a plugin keeps its links (the owner might reinstall) but they cannot be used
  while the source is gone; the People view marks them "source removed" with Unlink.

## 3. First sign-in: a join policy per source, and a group→role map

Per source, the owner picks one `join_policy`:

| policy | an unknown identity... |
|---|---|
| `invite` | is refused (`not_invited`) unless it arrives through an invite link; the invite's grants apply |
| `pending` | becomes a `pending` person and the owner gets the existing "asks to join" card in Needs you (today's Google behaviour) |
| `auto` | becomes an approved person with `join_role` (`member` or `viewer`, **never owner**) and no room or agent grants beyond the role's defaults |

- Defaults: Google keeps `pending` (no change), password stays invite-only, and a plugin source starts at `invite`.
- This reuses what is there: `pending` is the member-pending flow (d116 tests), and `invite` is D113 invite links, including
  `letInWithoutAsking`. Only `auto` is new, and it is an approval made by the owner's policy rather than by a click. It is audited
  `people.join <personId> auto <sourceId> <role>`, with the 14-day clock starting as for any approval.
- **Groups.** `signin.complete` may return `groups: string[]` (at most 50, each 1-128 plain-text characters; extra ones are
  dropped and the rest is still used). They are opaque labels to core. The owner keeps a per-source map in
  `signin_group_roles (workspace_id, source_id, group, role)`, where role is `member` or `viewer`. On **every** sign-in (first
  and later) core computes the role from the map: the highest mapped role among the person's groups. Otherwise it falls back to
  the join role (first sign-in) or leaves the role unchanged (later ones).
- A **pending** person's mapped role is computed at sign-in and shown on the owner's "asks to join" card as the suggested role;
  it applies only when the owner approves (the owner may pick another, which counts as set by hand). Before approval the person
  has no access whatever the map says.
- An **invite's role** wins over the map on the first sign-in through that invite (the owner chose it for this person) and counts
  as set by hand (rule 2 below).
- Precedence, so a map can never surprise the owner:
  1. An owner or scoped owner is never changed by a map.
  2. A role the owner set by hand on a person marks the person "set by hand", and the map leaves it alone until the owner clears
     it. This is the same idea as D125's `profileBy`.
  3. A group map can raise or lower between `member` and `viewer`. Losing every mapped group under `auto` keeps the person at the
     join role. Under `pending`/`invite`, losing every mapped group falls back to the role set at approval.
- A role change made by a map is audited `people.role <personId> <from>→<to> group-map <sourceId>`, never with the group names
  (they can be internal org names).
- The plugin never picks a role, a grant or a person. It reports `sub`, `tenant`, `groups` and display hints, and core decides.

## 4. Plugin errors: their own text, escaped and capped

`signin.complete` may return a refusal instead of an identity:

```
{ error: "<code>", message?: { en?: string, "zh-CN"?: string } }
```

- `code`: `^[a-z][a-z0-9_]{0,31}$`, else it becomes `bad_reply`. The audit line stays `plugin.signin <id> refused <code>`, the
  code only and **never** the message (it may name the user).
- `message`: each locale optional, plain text, at most 200 characters after trimming. Control characters are stripped and
  anything longer is cut with "…". Unknown locales are dropped. Core picks the person's locale, then `en`, then the generic
  "This sign-in was refused" text.
- Core never puts it in HTML. The callback redirects to the login page with a one-use, 2-minute `outcome` id. The page fetches
  `{source, code, message}` and renders it as a text node, under a fixed heading "‹label› said:", so it cannot pass for an Orcie
  message. It never goes in a URL, a cookie or a log.
- The same path carries core's own refusals (`not_invited`, `denied`, `source_off`, `not_available`) with core's translated text.
- Throwing, timing out or a malformed reply stay core codes (`plugin_error`, `timeout`, `bad_reply`) with the generic text.

## 5. Menu and API permissions: see #1633

Item 5 of #1632 (a role→permission table that hides menus in the web, answers 403 in the API, and that plugins cannot widen)
moved to #1633, because it covers all of core and not only plugin sign-ins. It gets its own design note. The only tie to this
note: a group map (§3) picks among existing roles, so it can never add a permission, and the plugin protocol has no call that
reads or writes roles or permissions.

## 6. Contract changes (plugin-host.md §4 and the SDK)

```
signin.complete {query} →
    { sub, tenant?, email?, name?, groups? }               // identity
  | { error, message?: { en?, "zh-CN"? } }                 // refusal
signin.linked   {id, sub, tenant, personRef}               // notification (tenant added)
signin.unlinked {id, personRef}                            // notification, new (owner unlinked)
```

- plugin-host.md §4 gets these lines and a pointer here. `@orcie/plugin-sdk` gets the types, a `refuse(code, message)` helper,
  and harness checks (tenant/group/message limits). `PLUGIN_PORT_CODES` stays core's list, and plugin codes are separate.
- The new fields are additive, so this is a **minor bump of `@orcie/plugin-sdk`** (the package's `version` and the
  `sdkVersion` a plugin reports at `register`), with a changelog line. Core accepts both: a plugin built on the old SDK returns
  `{sub, email?, name?}` only, which reads as `tenant: ""` and no groups, and an old-style thrown error stays `plugin_error`.
  A test runs the example plugin built against the previous released SDK and checks that it still signs in, links as
  `(source, "", sub)`, and gets no group-map role.
- The manifest is unchanged. `ports.signin` and the `people: ["link"]` grant still gate everything; without the grant
  `complete` is refused before any link is looked up.
- An example plugin (`plugins/example-signin`, a fake IdP in a test container, no vendor) is the acceptance fixture, and the
  template a pilot plugin copies.

## 7. Open choices, each with a recommendation

1. **Turning a source off: end its sessions?** Recommend no: refuse new sign-ins only. Unlink ends sessions, and the owner has
   "sign out everywhere" per person.
2. **Groups on later sign-ins lowering a role.** Recommend yes (the map is the owner's rule), except for "set by hand" (§3).
3. **Message length.** Recommend 200 characters per locale. Long enough for "your tenant is not on the allow list, ask IT",
   too short for a phishing page.
4. **Auto-join limits.** Recommend reusing the signup rate limit (`signups` table) per client, plus a per-source cap of
   20 auto-joins a day. Past it, the policy acts as `pending`, and the owner sees one card.

## 8. Tests the code PRs must carry (one per acceptance line of #1632)

- Login page lists Google, password and the example plugin, and each signs in. An off source is absent; a failing plugin shows
  `unavailable` and `start` answers 503 without calling it.
- Same `(source, tenant, sub)` with a new email → same person. Same sub, other tenant → not that person (a new pending person
  or refused, per policy). Email equal to an existing person's → never linked.
- `auto` as member → approved member on first sign-in. `pending` → a pending person and one owner card. `invite` without a
  link → `not_invited`.
- Group map on first and later sign-ins, incl. lowering, "set by hand" untouched, owner never changed.
- Plugin refusal: en and zh-CN text shown; `<b>x</b>` shows as text; 201 characters cut; audit has the code only.
- A plugin label containing "Orcie" (any case) is refused at `register`. Google tokens with `iss` `accounts.google.com` and
  `https://accounts.google.com` reach the same link.
- A plugin on the previous released `@orcie/plugin-sdk` (no tenant, no groups) still signs in (§6).
- Unlink: the row is gone, sessions through it end, the plugin gets `signin.unlinked`, and the audit line is written.
- Migration, on a copy of a pre-upgrade database (§2): every old `google_sub` person signs in as the same person; a second run
  changes nothing; no link is made from email.
- A grep test: no vendor names in `packages/server/src` sign-in code.

## 9. Slices

1. `identity_links` + migration + lookup by `(source, tenant, sub)`; Google moved to `SigninSource` (no visible change).
2. Source registry, `signin_sources`, `/api/auth/methods.sources`, login page list, Settings → Sign-in switches.
3. Join policy (`invite`/`pending`/`auto`) and wiring of core's `signedIn` for plugins (ends `not_available`), plus the example plugin.
4. Groups and the group→role map.
5. Plugin refusals with messages (outcome id, text rendering).
6. Settings → People linked identities with Unlink; plugin-host.md §4 and SDK docs.

Permission keys and menu gating are #1633's slices, not these.

Slices 1-3 are the pilot's critical path; 4-6 can run in parallel after slice 1.

— [automapal-orcie-be]
