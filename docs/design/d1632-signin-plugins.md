# D1632: the generic sign-in plugin contract (several providers, stable links, join policy, errors, menu permissions)

Status: proposed. Issues #1632 and #1633 (§5, §5a; parent #1440). Design only; no code lands with this note. [automapal-orcie-be]

<!-- hr-capability: Let people sign in with an outside identity source through a sign-in plugin, and choose for each sign-in method who can join (only people you invite, anyone can ask to join, or anyone gets in right away) and with which role; install a sign-in plugin in Settings → Plugins, then Settings → Sign-in methods (owners) -->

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
  buttons one neutral style. No plugin-supplied icon, colour or HTML.
- A plugin label may not pass for core. `register` is refused with `bad_label` if the label contains "Orcie" in any case,
  after NFKC folding, with spaces, punctuation and zero-width characters removed and the look-alikes `0`→`o` and `1`→`i`
  mapped. So "0rcie" and "O r c i e" are refused too.
  This keeps the "‹label› said:" heading (§4) and the login button from reading as Orcie's own. Core's built-in labels are fixed
  strings and are not checked.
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

- `tenant` is the issuer or tenant the source vouches for. For password it is `""`. For a plugin, `signin.complete` may return
  `tenant`: 1-255 printable ASCII characters with no spaces (`[\x21-\x7e]`), so an issuer URL with "/" fits. Anything else is
  refused as `bad_identity`. A missing one is stored as `""`. A **different tenant with the same sub is a different identity** and
  never reaches the first person.
- **Google's tenant** is the fixed value `accounts.google.com`. Google signs with two forms of one issuer, and both map to it, so
  `iss` carries no information. It is not `hd`. A Google `sub` is unique across all of Google, so `hd` would add nothing to the
  key, and the migration cannot know the `hd` of old rows. The verified `hd` claim (the Workspace domain, absent for consumer
  accounts) is kept as a sign-in fact for the join policy (§3), for example "`auto` only for `hd` = example.com". It is never
  part of the link.
- Sign-in finds the person by `(source_id, tenant, sub)` only. Email from a source is a display hint (shown, updated on the
  person's card) and is **never** used to find, merge or link a person. Changing email at the provider changes nothing here.
- Migration: one step copies each `people.google_sub` into `identity_links ('google', 'accounts.google.com', sub, id)`. Owner cloud subs
  (`cloud:` prefix) map to source `cloud`. The column stays read-only for one release, then goes.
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
- Precedence, so a map can never surprise the owner:
  1. An owner or scoped owner is never changed by a map.
  2. A role the owner set by hand on a person marks the person "set by hand", and the map leaves it alone until the owner clears
     it. This is the same idea as D125's `profileBy`.
  3. A group map can raise or lower between `member` and `viewer`. Losing every mapped group under `auto` keeps the person at the
     join role. Under `pending`/`invite`, losing every mapped group falls back to the role set at approval.
  4. **A pending person.** The map grants nothing before approval, because a pending person has no access at any role. Core
     still computes the mapped role on each sign-in and shows it on the "asks to join" card as the suggested role. The owner's
     approval sets the role: the suggestion if accepted as is, or the role the owner picks, which counts as "set by hand" (rule 2).
  5. **An invite's role wins.** The owner chose it when making the invite, so it counts as "set by hand" (rule 2), and the map
     does not change it on that or later sign-ins. If the owner clears "set by hand" on the person, the map applies from the next
     sign-in.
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

## 5. A role→permission table plugins cannot widen

- Core keeps a fixed list of **permission keys**, one per menu or settings area. Examples: `rooms.read`, `rooms.post`,
  `agents.view`, `agents.manage`, `people.view`, `people.manage`, `vault.use`, `settings.signin`, `settings.plugins`,
  `settings.billing`, `audit.view`. The list lives in `@orcie/contract` (`permissions.ts`), so web and server share it.
- **Roles → keys** is a table in core. `owner` holds every key and cannot be edited. `member` and `viewer` have defaults equal
  to what their `access` levels allow today, so nothing changes on upgrade. The owner may **remove** keys from `member` or
  `viewer` in Settings → People → Roles, and may add back only keys from that role's ceiling. The ceiling is the defaults;
  owner-only keys like `settings.*` are never grantable to a non-owner in v1.
- Enforcement in both places from the same table:
  - **API:** each `RoutePolicy` gains an optional `perm` key. The router checks `access` as today, then `perm` against the
    session's role and answers **403 `{code: "forbidden_perm"}`**. A route-table test fails if a member-reachable route has no `perm`.
  - **Web:** `GET /api/session` gains `perms: string[]`, and the shell hides menus, tabs and settings without them. Hiding is
    for comfort only; the API check is the rule.
- **Plugins cannot widen it.** The plugin protocol has no call that reads or writes roles, perms or the map. A group map only
  chooses among existing roles, so it cannot add a key. A plugin's own settings page (plugins-settings-ui.md) is gated by
  `settings.plugins` like any other. D125 managers and scoped owners keep their own rules on top. A key only ever narrows what
  a role reaches, never widens D125's scope.
- Custom roles (an owner-named role with its own keys) are left for later (§7). The table is keyed by role name, so they fit
  without a migration.

### 5a. #1633 details: the core table beyond sign-in

#1633 splits item 5 out because it covers all of core, not only plugin sign-ins. These are the extra rules it needs.

- **Storage.** `role_perms_off (workspace_id, role, perm, updated_at, PRIMARY KEY (workspace_id, role, perm))` stores only the
  keys the owner turned off. The defaults live in code (`permissions.ts`: each key has a label, a menu or settings area, and
  defaults per role). An empty table means today's behaviour. A key added in a later release takes its default and needs no
  migration. A row for an unknown key or role is ignored.
- **One key check.** The `access` level check stays first, as in §5, and keeps its own answers (404 or 403 as today). A single
  function, `allowed(session, perm)` in `domain/permissions.ts`, then checks the key. It is the only place keys are checked, but
  it does not replace `access`. The router, the web shell (through `session.perms`) and stream/event
  filters all call it. D125 manager checks and a scoped owner's `ownerScope` stay as they are, and run **after** `allowed`. So a
  key can take something away from a manager, but never adds anything to one.
- **Inventory first.** Slice 6 starts with a generated list of every route and menu that is reachable by a non-owner, each with
  its key, in `docs/design/d1633-perm-inventory.md`. The route-table test then pins it: a new member-reachable route without a
  `perm` fails CI.
- **Settings → People → Roles** (owner only, two-step; `GET /api/roles`, `PUT /api/roles/:role` with the full key set, types in `permissions.ts`). It shows one column per role (`member`, `viewer`) and one row per key,
  grouped by menu. Each row has a switch, and a key above the role's ceiling shows as locked. A save audits
  `roles.set <role> -<key> +<key>` and sends `perms.changed` on the owner's stream. Open member sessions pick up the change on
  their next request; their `session.perms` refreshes on the event, with no sign-out.
- **A sign-in plugin's group map** (§3) assigns only `member` or `viewer` and never touches this table. That is acceptance line
  4 of #1633.
- **Docs.** The code slice ships `docs/guide/roles.md` and `docs/guide/roles.zh-CN.md`: what each key hides and why the API also
  refuses. The keys' labels go in `apps/web/src/i18n/en.json` and `zh-CN.json`, and the existing i18n test checks both have every key.
- **Tests (#1633's acceptance):**
  - With an empty table, every existing member and viewer test passes unchanged.
  - Turning off `agents.view` for `member` hides the Agents menu at 390 and 1280 px, and `GET /api/agents` answers 403 `forbidden_perm`.
  - Turning it back on restores both.
  - A ceiling-locked key cannot be set through the API (400 `outside_ceiling`).
  - A plugin has no method that changes `role_perms_off`; a protocol-surface test lists the methods.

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
- The manifest is unchanged. `ports.signin` and the `people: ["link"]` grant still gate everything; without the grant
  `complete` is refused before any link is looked up.
- An example plugin (`plugins/example-signin`, a fake IdP in a test container, no vendor) is the acceptance fixture, and the
  template a pilot plugin copies.

## 7. Open choices, each with a recommendation

1. **Turning a source off: end its sessions?** Recommend no: refuse new sign-ins only. Unlink ends sessions, and the owner has
   "sign out everywhere" per person.
2. **Groups on later sign-ins lowering a role.** Recommend yes (the map is the owner's rule), except for "set by hand" (§3).
3. **Custom roles in v1.** Recommend not yet. Fixed `member`/`viewer`, with keys the owner may narrow.
4. **Message length.** Recommend 200 characters per locale. Long enough for "your tenant is not on the allow list, ask IT",
   too short for a phishing page.
5. **Auto-join limits.** Recommend reusing the signup rate limit (`signups` table) per client, plus a per-source cap of
   20 auto-joins a day. Past it, the policy acts as `pending`, and the owner sees one card.

## 8. Tests the code PRs must carry (one per acceptance line of #1632)

- Login page lists Google, password and the example plugin, and each signs in. An off source is absent; a failing plugin shows
  `unavailable` and `start` answers 503 without calling it.
- Same `(source, tenant, sub)` with a new email → same person. Same sub, other tenant → not that person (a new pending person
  or refused, per policy). Email equal to an existing person's → never linked.
- `auto` as member → approved member on first sign-in. `pending` → a pending person and one owner card. `invite` without a
  link → `not_invited`.
- Group map on first and later sign-ins, incl. lowering, "set by hand" untouched, owner never changed.
- Group map and a pending person: no access before approval; the card shows the mapped role; the approved role is kept.
  Group map and an invite: the invite's role holds on later sign-ins until the owner clears "set by hand".
- Google tokens with either issuer form give one link with tenant `accounts.google.com`; `hd` is never in the key.
- A plugin label "Orcie", "orcie sign-in" or "0rcie" is refused with `bad_label` at `register`.
- Plugin refusal: en and zh-CN text shown; `<b>x</b>` shows as text; 201 characters cut; audit has the code only.
- A member without `agents.manage`: the menu is hidden and the API answers 403 `forbidden_perm`; the route-table test covers
  every member route.
- Unlink: the row is gone, sessions through it end, the plugin gets `signin.unlinked`, and the audit line is written.
- Migration: existing `google_sub` people sign in unchanged.
- A grep test: no vendor names in `packages/server/src` sign-in code.

## 9. Slices

1. `identity_links` + migration + lookup by `(source, tenant, sub)`; Google moved to `SigninSource` (no visible change).
2. Source registry, `signin_sources`, `/api/auth/methods.sources`, login page list, Settings → Sign-in switches.
3. Join policy (`invite`/`pending`/`auto`) and wiring of core's `signedIn` for plugins (ends `not_available`), plus the example plugin.
4. Groups and the group→role map.
5. Plugin refusals with messages (outcome id, text rendering).
6. (#1633) Permission inventory, `role_perms_off`, `allowed()`, `RoutePolicy.perm`, `session.perms`, web menu gating, Settings → Roles, en/zh-CN guide.
7. Settings → People linked identities with Unlink; plugin-host.md §4 and SDK docs.

Slices 1-3 are the pilot's critical path; 4-7 can run in parallel after slice 1.

— [automapal-orcie-be]
