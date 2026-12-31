# D1672: IAM-style policies (principal + permission + resource)

Status: proposed. Issue #1672, from the owner's design change on #1633 (2026-12-28). Design only; no code lands with this note.
Author: [automapal-orcie-be-3]

Builds on [d1632-signin-plugins.md](d1632-signin-plugins.md) §5 and §5a: the fixed key list in `@orcie/contract`
`permissions.ts`, the role→key table (`role_perms_off`), the `perm` on each `RoutePolicy`, `403 forbidden_perm`,
`session.perms` and `perms.changed`. It keeps all of that working, and replaces "a key per role" with
**policies**: who (principal) may do what (permission) on which thing (resource). Roles become named bundles of policies.

## 0. The loop

1. An owner opens agent B, clicks **Who can do what here**, and adds "Dana: agent.configure".
2. Core writes one policy row `(person:dana, allow, agent.configure, agent:B)`, audits `policy.set`, and bumps the
   policy version.
3. Dana's next request to `PUT /api/agents/B/limits` answers 200. The same request for agent C answers 403
   `forbidden_perm`. Her open tab gets `policy.changed`, refetches `/api/session`, and shows B's settings tab.
4. The owner removes the row. Dana's next request for B answers 403, with no sign-out.

## 1. Scope

In: principals (person, role, custom role), per-resource verbs, resources (`room:<id>`, `agent:<id>`, `*`, and
"mine" scopes), one evaluator for every API route, the event stream and the web menus, migration from `role_perms_off`,
the policy API, audit, the owner UI, and the "who can do what here" panel.

Later (named here so the grammar fits them without a migration): `connector:<id>`, `plugin:<id>` and `vault:<entry>` resources.

Out: conditions (time, IP, device), delegation (a non-owner writing policies), and policies on owners.

## 2. Principals

| kind | id | notes |
|---|---|---|
| `person` | person id | an approved member or viewer. Never an owner or co-owner (400 `fixed_role`). |
| `role` | `member`, `viewer`, or a custom role name | `owner` is fixed and holds everything; a policy naming it is 400 `fixed_role`. |
| `group` | `<sourceId>:<group>` | a sign-in plugin's group (#1632). The plugin only reports membership; the owner writes the policies. A group row applies to a person whose sign-in groups (`Subject.groups`) list it; it unions with their role and person rows, and deny still wins. `POST /api/policies` takes it when `<sourceId>` is a known sign-in source (§8). [automapal-orcie-be-3] |

- **One role per person** (v1, §13 choice 5). Their effective policies are the role's plus their own person policies.
- **Custom roles** are a name, a label and a **base** (`member` or `viewer`). The base decides the route `access` levels
  that have no `perm` (for example `session` routes) and the default policies a new custom role starts from. A custom
  role cannot have base `owner`.
- Scoped owners (`ownerScope`, D153) and co-owners (D115) stay as they are: they are owners, policies don't apply to
  them, and the `ownerScope` check still runs after access.

## 3. Permissions: verbs per resource

Today's 11 keys stay as the stored names for workspace areas. The two keys that cover per-thing actions are split into
verbs:

| today's key | new permission(s) | resource kinds | routes (examples) |
|---|---|---|---|
| `rooms.read` | `room.read` | room | GET conversations, messages, threads, files, search, events |
| `rooms.post` | `room.post` | room | POST /api/conversations/:id/messages |
| `agents.manage` | `room.manage` | room | POST /api/rooms/:id/agents (today under `agents.manage`), room name and members |
| `agents.view` | `agent.view` | agent | GET /api/org, /api/agents/:id/{limits,runbooks,proposals,profile/history,browser*}, list routes |
| `agents.manage` | `agent.configure` | agent | PUT limits and autonomy, PATCH /api/org/agents/:id, POST /api/org/agents, proposal reject |
| `agents.manage` | `agent.run` | agent | stop, pause, resume, browser take/type/release/decline/restart/downloads clear, request answer/snooze/dismiss, task cancel |
| `people.view`, `people.manage`, `vault.use`, `settings.signin`, `settings.plugins`, `settings.billing`, `audit.view` | unchanged | `*` only | owner areas, see §5 |

#1824 [automapal-orcie-be]: `agent.configure` on an agent also covers answering, snoozing and dismissing that agent's requests (a member is told of them and GET /api/requests lists them), with no `agent.run` allow needed; an explicit `agent.run` deny still refuses it with 403 `forbidden_perm`.

- `permissions.ts` gains `PERMISSIONS: Record<Permission, {label, area, resourceKinds}>` and `LEGACY_KEY:
  Record<PermissionKey, Permission[]>` (`agents.manage` → `agent.configure` + `agent.run` + `room.manage`, the others
  1:1). `room.manage` is in the list because `POST /api/rooms/:id/agents` is under `agents.manage` today: a workspace
  that turned `(member, agents.manage)` off must not get that route back on upgrade.
- `POST /api/rooms/:id/agents` needs **both** `room.manage` on `room:<id>` and `agent.configure` on
  `agent:<body.agentId>` (today: the room is visible and the member manages the agent). Its other checks stay in the
  handler, unchanged: `canSend`, `consent_required`, archived 409, `room_shared` 409, and 403 `room_members_not_granted`
  unless every reader of the room already has that agent in their grant.
- `todos/:id/complete|rework|reject` (#1669) keep perm `room.read` on the to-do's room, plus a fixed rule: only the
  to-do's recipient may call them. Policies cannot grant another person a to-do (§4 `todo:id`).
- The full route→permission list moves into `docs/design/d1633-perm-inventory.md` when d1632 slice 6 lands; this note's
  slice 1 rewrites its `perm` column to the new verbs and adds a `resource` column.

## 4. Resources

| resource | meaning |
|---|---|
| `room:<id>` | one room (a group conversation). |
| `agent:<id>` | one agent. |
| `room:granted` | the rooms in the person's grant (`grants.rooms`, member-access.ts). |
| `agent:granted` | the agents in the person's grant (`grants.agents`). |
| `agent:managed` | the agents the person manages (D125 `managedBy`). |
| `*` | everything of every kind the permission applies to (for workspace keys: the workspace). |

- The scopes are the "ones I own or manage" resources. They are resolved at check time from the existing tables, so a
  change of grant or manager applies on the next request, with no policy rewrite.
- A route's `RoutePolicy` gains `resource?: "agent:id" | "room:id" | "conv:id" | "request:id" | "task:id" | "todo:id"`,
  which tells the router which path param names the resource. `conv:id` resolves to `room:<id>` for a room. For a DM,
  the ceiling in §5 applies.
- Some member routes have a `:id` that is neither an agent nor a room. The router resolves them before the check, and an
  unknown id answers 404, as today:
  - `request:id` (`POST /api/requests/:id/answer|snooze|dismiss`) → `agent:<request.agentId>`, checked with
    `agent.run`. Requests of kind `approval` or `password` stay owner-only (403 `owner_only_request`, as today); this
    acts as a ceiling, and no policy opens it.
  - `task:id` (`POST /api/tasks/:id/cancel`) → `agent:<task.agentId>`, checked with `agent.run`.
  - `todo:id` (`POST /api/todos/:id/complete|rework|reject`) → `room:<todo.conversationId>`, checked with `room.read`,
    and then the fixed recipient rule (§3): anyone else gets 404. It is not a policy resource: `todo:<id>` cannot be
    written in a policy (400 `bad_request`).
- These ids are **route** resources only. A policy names the agent or room they resolve to, so `allow agent.run agent:B`
  covers B's requests and tasks with no extra rows.
- A route with a `perm` and no `resource` (lists, the org chart, search, events) passes when the session **holds** the
  permission: some allow policy for it applies to the session, and no deny on `*` applies. The handler then filters
  rows with `scope()` (§6), as it filters by grant today.

## 5. Ceilings (no policy can cross them)

Checked first. A policy write that would cross one answers **400 `outside_ceiling`**, and the evaluator also ignores
such a row if one is ever found (for example a hand-edited database).

1. **Other people's private DMs.** A DM is readable and postable only by its participants. `room.read` on `*` never
   reaches a DM, and `room:<dm id>` is not a valid resource.
2. **The vault.** `vault.use` and any later `vault:<entry>` stay owner-only.
3. **Platform keys.** Provider and API keys, billing and the relay link (`settings.billing` and the platform-key
   routes) stay owner-only.
4. **Today's owner-only keys** (`OWNER_ONLY_PERMISSIONS`: `people.*`, `settings.*`, `audit.view`) stay owner-only in v1
   (§13 choice 4).
5. **Owners.** The owner role and owner persons are fixed: no allow is needed, and no deny applies.
6. **Plugins** have no call that reads or writes policies, roles or the version. A sign-in plugin's group map assigns
   only existing roles (built-in or custom), so it can never widen them. A protocol-surface test lists the methods.

## 6. Evaluation

`domain/permissions.ts` has one evaluator, and nothing else decides access:

```ts
allowed(session, perm, resource?): { ok: true } | { ok: false, code: "forbidden_perm" | "not_found" }
scope(session, perm, kind): { all: true } | { ids: ReadonlySet<string> }   // for list filters and the event stream
holds(session, perm): boolean                                              // for menus and resource-less routes
```

The order for a non-owner session:

1. **Ceilings** (§5). DMs: the session must be a participant, else `not_found`.
2. **Identity.** The person is approved, and the route's `access` level is met by the role's base. This is today's
   access check, unchanged.
3. **Policies.** Collect the role's and the person's policies whose permission matches and whose resource matches
   (`*`, the exact id, or a scope that contains the id).
   - Any matching **deny** → refused. Explicit deny wins, whatever its principal.
   - Else any matching **allow** → allowed.
   - Else refused (**default deny**).
4. **canSend.** A person with `canSend` off is refused `room.post`, `agent.run` and `agent.configure` everywhere, as
   today (§13 choice 3). The UI shows this as a locked deny row.
5. **ownerScope** applies only to owners, and stays where it is.

- The answer on a miss: `403 forbidden_perm {perm, resource}` for agents (the org chart lists them anyway), and `404` for
  rooms and conversations the person cannot read, so room names don't leak (§13 choice 2).
- **Revoke on the next request.** Policies live in SQLite. The evaluator caches them by workspace under a `version`
  integer, which every policy, role or grant write bumps in the same transaction. Each request reads the version (one
  indexed row) and reloads on change.
- **The event stream** filters each event with `allowed`/`scope` at send time (stream-filter.ts). A revoke stops a
  room's events on the next event, not on the next reconnect.
- The router replaces `MEMBER_AGENT_ROUTES`, `MEMBER_BROWSER_ROUTES` and the managed check with one call:
  `allowed(session, route.perm, resolve(route.resource, params))`, where `resolve` maps `request:id`, `task:id` and
  `todo:id` to their agent or room (§4). A route with two resources (`POST /api/rooms/:id/agents`, §3) makes two calls,
  and both must pass. `memberOpenRoute` becomes "has a `perm`". `browserAllowed`'s
  extra rule (only one person at the wheel) stays in the browser handler, since it is a lock and not access.

## 7. Storage and migration

```sql
CREATE TABLE policies (
  workspace_id TEXT NOT NULL, id TEXT NOT NULL,
  principal_kind TEXT NOT NULL CHECK (principal_kind IN ('person','role','group')),
  principal_id TEXT NOT NULL, effect TEXT NOT NULL CHECK (effect IN ('allow','deny')),
  perm TEXT NOT NULL, resource TEXT NOT NULL,
  created_by TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, principal_kind, principal_id, effect, perm, resource)
);
CREATE TABLE custom_roles (workspace_id TEXT NOT NULL, name TEXT NOT NULL, label TEXT NOT NULL,
  base TEXT NOT NULL CHECK (base IN ('member','viewer')), created_at INTEGER NOT NULL, PRIMARY KEY (workspace_id, name));
CREATE TABLE policy_version (workspace_id TEXT PRIMARY KEY, version INTEGER NOT NULL);
```

**Built-in role defaults live in code**, like today's `ROLE_DEFAULTS`, and are not rows. They reproduce today's reach
exactly:

| role | allow |
|---|---|
| `member` | `room.read room:granted`, `room.post room:granted`, `agent.view agent:managed`, `agent.view agent:granted`, `agent.configure agent:managed`, `agent.run agent:managed`, `room.manage room:granted` (today's POST /api/rooms/:id/agents) |
| `viewer` | `room.read room:granted`, `agent.view agent:managed`, `agent.view agent:granted` |

The `holds` rule (§4) keeps the org chart, the events stream and search open to members and viewers, as now.

**Migration (one transaction, idempotent):** each `role_perms_off (role, key)` row becomes a role **deny** on `*` for
each permission in `LEGACY_KEY[key]`. For example, `(member, agents.manage)` becomes `deny agent.configure *` and
`deny agent.run *` and `deny room.manage *`, so `POST /api/rooms/:id/agents` stays 403 as it is today. `role_perms_off` is then left unread, and dropped one release later. An empty table means no rows,
and today's behaviour.

The owner's note says "the role table maps 1:1 to `resource:*` policies". That holds for the workspace keys and for the
migrated denies. For the defaults, `*` would widen every member to every agent, so they use the scopes above, which are
what today's grants and D125 already do (§13 choice 1).

**`PUT /api/roles/:role` stays** for one release as a shim. It writes and removes those `*` denies, and answers the same
`RolePerms` body (§13 choice 6).

## 8. API

All are owner-only, need two-step (403 `2fa_setup_required`), and are rate-limited like `/api/roles`. Types go in
`permissions.ts`.

| route | body / answer |
|---|---|
| `GET /api/policies?principal=role:member\|person:<id>&resource=agent:<id>` | `{policies: Policy[], version}`. Built-in defaults come with `builtin: true` and have no id. |
| `POST /api/policies` | `{principal, effect, perm, resource}` → 201 `Policy`. The principal is `person:<id>`, `role:<name>` or `group:<sourceId>:<group>` (400 `bad_request` when the source is not a known sign-in source). 400 `bad_request` / `outside_ceiling` / `fixed_role`; 409 `exists`. [automapal-orcie-be-3] |
| `DELETE /api/policies/:id` | 204; 404 unknown. |
| `POST /api/roles` | `{name, label, base}` → 201. The name must match `/^[a-z][a-z0-9-]{1,30}$/`, and a built-in name is 409. |
| `DELETE /api/roles/:name` | 204; 409 `role_in_use {people}` while anyone holds it; it deletes the role's policies. |
| `GET /api/access?resource=agent:<id>` | **Who can do what here.** `{rows: [{principal, name, perm, effect, via: "owner" \| "role" \| "person" \| "scope", policyId?}]}`. Open to owners, and to anyone with `agent.configure` on that agent (or `room.manage` on that room), read-only for them. |
| `GET /api/access/me?resource=agent:<id>` | `{perms: Permission[]}` for the session. The web uses it to show or hide buttons on one page. |

- `GET /api/session` keeps `perms` as the list of permissions the session **holds** (§4), using the new names, plus the
  legacy keys for one release. Menus read it.
- `perms.changed` gives way to `policy.changed {version}`. It is sent to the non-owner streams the change touches (the
  person, or everyone in the role) and to owners. The client refetches `/api/session` and any open `/api/access/me`.
  `perms.changed` is still sent alongside it for one release.

## 9. UI

- **Settings → People → Roles & policies** (owner): one tab per role (`member`, `viewer`, and custom roles, plus a "New
  role" button). Each tab has rows (permission, resource, allow or deny). Built-in rows show as locked, with a "turn off"
  that adds a `*` deny (today's switch). A row that crosses a ceiling cannot be added; it shows the reason.
- **Person page → Access**: the same rows for the person, with their role's rows shown greyed, "from role".
- **Agent page and room page → Who can do what here**: people and roles down the side, verbs across, each cell showing
  allow, deny or none, and where it comes from. Owners add and remove cells there, which writes or deletes a policy.
- Every write goes through the two-step prompt that Settings already uses.

| key | en | zh-CN |
|---|---|---|
| `access.who.title` | Who can do what here | 谁可以在这里做什么 |
| `access.add` | Add permission | 添加权限 |
| `access.deny` | Deny | 拒绝 |
| `access.allow` | Allow | 允许 |
| `access.fromRole` | From role {role} | 来自角色 {role} |
| `access.ceiling` | Only owners can have this | 仅所有者可拥有此权限 |
| `access.canSendOff` | Read only (sending is off for this person) | 只读（此人已关闭发送） |
| `roles.new` | New role | 新建角色 |
| `roles.inUse` | {n} people still have this role | 仍有 {n} 人拥有此角色 |
| `perm.agent.configure` | Configure the agent | 配置智能体 |
| `perm.agent.run` | Run and stop the agent | 运行和停止智能体 |
| `perm.agent.view` | See the agent | 查看智能体 |
| `perm.room.read` | Read the room | 阅读房间 |
| `perm.room.post` | Post in the room | 在房间发言 |
| `perm.room.manage` | Manage the room | 管理房间 |

## 10. Audit

| line | when |
|---|---|
| `policy.set +<allow\|deny> <perm> <resource> <principal>` | a policy is added |
| `policy.set -<allow\|deny> <perm> <resource> <principal>` | a policy is removed (directly, or with a role) |
| `role.create <name> base=<base>` / `role.delete <name>` | custom roles |
| `roles.set <role> -<key> +<key>` | the shim (§7), as today |
| `owner.refused <route> (no perm <perm> <resource>)` | a refused request, replacing today's "(no perm)" and "(not managed)" lines |

## 11. Tests the code PRs must carry

- **Must fail on main first:** a member with `allow agent.configure agent:B` (and no D125 link to B) gets 200 on
  `PUT /api/agents/B/limits` and 403 `forbidden_perm` on `PUT /api/agents/C/limits`. On main, B answers 404.
- With no policy rows, every existing member, viewer, D125-manager and grant test passes unchanged (the defaults in §7).
- An explicit deny wins: role `allow agent.run *` plus person `deny agent.run agent:B` → B 403, C 200.
- Revoke: delete the allow, then the next request for B answers 404, as it did before the allow (a member is not told B
  exists); an open stream stops getting B's events. [automapal-orcie-be-3, #7892 item 3]
- A ceiling: `POST /api/policies {perm: "room.read", resource: "*"}` never reaches someone else's DM (404), and
  `{perm: "vault.use"}` is 400 `outside_ceiling`. A policy naming `role:owner` or an owner person is 400 `fixed_role`.
- Migration: `role_perms_off (member, agents.manage)` → three `*` denies (`agent.configure`, `agent.run`,
  `room.manage`); the member's managed agent then answers 403 on limits, and `POST /api/rooms/:id/agents` answers 403,
  as both do today.
- `POST /api/rooms/:id/agents`: a member with `room.manage` on the room but no `agent.configure` on the agent is refused,
  and so is the reverse; with both, today's handler checks (`room_members_not_granted`, `room_shared`, archived) still apply.
- Indirect resources: a member with `allow agent.run agent:B` (no D125 link) can answer, snooze and dismiss B's input
  request and cancel B's task. The same actions on C's request or task answer 403 `forbidden_perm`; an unknown id answers
  404; B's `approval` or `password` request stays 403 `owner_only_request`.
- To-dos: the recipient completes their to-do; another member with `room.read` on that room gets 404, and a policy with
  resource `todo:<id>` is 400.
- `canSend` off beats an `agent.run` allow.
- The route-table test: every route with a `:id` and a `perm` declares `resource` (one of the six kinds in §4, so a
  request, task or to-do id is never read as an agent or room id), and every member-reachable route has a `perm`.
- Plugin surface: no plugin method writes `policies`, `custom_roles` or `policy_version`.
- Policy writes without two-step → 403 `2fa_setup_required`. Each write leaves its audit line.
- Web: "Who can do what here" lists the owner, the role defaults and a person policy. Adding a cell at 390 and 1280 px
  writes the policy. en and zh-CN have every new key (the i18n test).

## 12. Slices

1. **Contract.** The verbs, `LEGACY_KEY`, the resource grammar, the `Policy` and `CustomRole` types, `resource` on
   `RoutePolicy`, the inventory columns and the route-table test.
2. **Evaluator.** `policies`, `policy_version`, the built-in defaults, the migration, and `allowed`/`scope`/`holds`.
   The router drops `MEMBER_AGENT_ROUTES` and the managed check. It carries the must-fail test and the unchanged-suite check.
3. **Policy API.** Two-step, audit, `policy.changed`, the stream filter, `GET /api/access` and the `/api/roles` shim.
4. **Custom roles.** The table, the API, base levels, and roles in the group map (with #1632).
5. **Web.** Roles & policies, Person → Access, "who can do what here", and menus and buttons from `perms` / `access/me`.
6. **Docs.** `docs/guide/roles.md` and `roles.zh-CN.md` are rewritten for policies.

## 13. Open choices, each with a recommendation

1. **Role defaults as scopes or as `*`.** Recommend scopes (`room:granted`, `agent:managed`, `agent:granted`). A literal
   `*` would give every member every agent on upgrade, against "behaviour unchanged".
2. **403 or 404 on a miss.** Recommend 403 for agents, so the must-fail test reads cleanly and the org chart already
   shows them, and 404 for rooms and conversations, so names don't leak.
3. **`canSend`.** Recommend that it stays as a person flag that acts as an implicit deny on the write verbs, shown as a
   locked row. The alternative, migrating it into deny policies, would lose the single switch owners already use.
4. **Owner-only keys.** Recommend keeping `people.*`, `settings.*` and `audit.view` owner-only in v1. `people.view` and
   `audit.view` are the likely first to open, behind a later choice.
5. **One role or many per person.** Recommend one role plus person policies in v1. Many roles add little that person
   policies don't, and make "where does this come from" harder.
6. **The old `PUT /api/roles/:role`.** Recommend keeping it as a shim for one release, then removing it.
7. **Who sees "who can do what here".** Recommend owners, plus read-only for anyone with `agent.configure` on that agent
   or `room.manage` on that room.
8. **Delegation** (a manager granting others on their own agent). Recommend not in v1: only owners write policies.
9. **Conditions** (time, IP). Recommend not doing them; they add no case anyone has asked for.
10. **Cache.** Recommend the version row per request, not a TTL. A TTL would break "revoke applies on the next request".

[automapal-orcie-be-3]
