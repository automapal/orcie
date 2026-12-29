# Owner-only routes: what scoped owners and report-to members should get

[automapal-orcie-be-3] Audit for owner #1707 and #1780 ("invitees and report-to users can do too little"). Lead task #335.
The code is from main at 36d9d29df. This note is the audit only. Code fixes come after the lead reads it.

## Who is who

- **Full owner**: the first owner, or a co-owner without `ownerScope`. A co-owner is refused only the Google link routes
  (`FIRST_OWNER_ONLY`, server.ts:532). Nothing in this note changes that.
- **Scoped owner (D153)**: a co-owner with `ownerScope`. `scopedGate` (server.ts:2774, called at :3332) runs before any handler:
  - In-scope ids pass when the route is in `SCOPED_AGENT_ROUTES`, `SCOPED_CONVERSATION_ROUTES` or `SCOPED_OPEN_ROUTES`, or is a
    request answer, snooze or dismiss, or a vault grant.
  - An out-of-scope id gets 404.
  - Every other owner route gets **403 full_owner_only**.
- **Report-to member (D125)**: an approved member who is the `managerPerson` of an agent chain (`managedBy`).
  - The member gate (server.ts:3273) gives every non-owner only public, health and session routes, plus the `memberOk` list:
    - `GET` org, events, conversations, conversation, messages, thread, search and file;
    - `POST` messages and `/api/rooms/:id/agents`;
    - `PATCH /api/org/agents/:id` and `POST /api/org/agents`.
  - **Every `access: "owner"` route (205 in routes.ts) answers 404**, whether or not the agent is managed.
- Role checks inside handlers (each one is already behind the gates above):
  - server.ts:7157 (mirror routes);
  - :7470 (files: a non-owner sees only files in granted rooms);
  - :7545 and :7575 (the browser live websocket is owner-only);
  - :4382 (a scope can be set only on an owner record).

Recommendation key:
- **yes**: for their own agents, meaning in-scope agents for a scoped owner, or `managedBy(me)` for a member.
- **read**: GET only.
- **no**: stays as it is.
- **lead**: a product call, with options given.

Today's values: ✓ reaches it, 403 is full_owner_only, 404 is not found.

## Browser routes: automapal-orcie-be owns these (#1780)

`GET /api/agents/:id/browser`, `browser/take|release|decline|type|restart`, `browser/screenshot`, `browser/live` (and its
websocket, server.ts:7545 and :7575), `browser/downloads`, `browser/downloads/clear`, and `GET|PUT /api/browser/download-cap`.
- Scoped owners already have all of these for in-scope agents, except download-cap, which is install-wide.
- Members have none of them, and D125 lists "web and browser" as not allowed.
- This audit makes no recommendation on them. See automapal-orcie-be's PR for #1780.

## Agent routes (`/api/agents/:id/...`)

| Route | Scoped today | Member today | Scoped should | Member should | Why |
|---|---|---|---|---|---|
| POST stop | ✓ | 404 | (has) | **yes** | It ends the current turn only and loses nothing. A manager needs a "stop" for a runaway agent. |
| POST pause, POST resume | ✓ | 404 | (has) | **yes** | It can be undone. It is the safe brake that D125 leaves out today. |
| POST restart | ✓ | 404 | (has) | no | D125 lists it as not allowed. |
| POST layoff | ✓ | 404 | (has) | no | D125 lists it as not allowed. It cannot be undone. |
| PATCH /api/agents/:id | ✓ | 404 | (has) | no | Members already have `PATCH /api/org/agents/:id` (profile fields only). This route also sets provider and model, which D125 lists as not allowed. |
| PUT autonomy | ✓ | 404 | (has) | **lead** | It is a safety dial. Option: members may only lower it. |
| PUT resources | ✓ | 404 | (has) | no | D125 lists resources as not allowed. |
| GET limits | ✓ | 404 | (has) | **read** | A manager should see their agent's budget. |
| PUT limits | ✓ | 404 | (has) | **lead** | It is spending. Option: members may only lower it. |
| PUT sudo | ✓ | 404 | (has) | no | D125 lists it as not allowed. |
| PUT skills | ✓ | 404 | (has) | **yes** | It is part of the profile, which members already edit. GET /api/local/skills (below) is needed to list the choices. |
| GET profile/history, POST profile/revert | ✓ | 404 | (has) | **yes** | Members edit profiles, so they must be able to see edits and undo them. |
| GET/PUT/DELETE runbooks, runbooks/:name | ✓ | 404 | (has) | **yes** | These are the agent's own notes about its job. They are the same kind of thing as the profile. |
| GET proposals, POST approve, POST reject | ✓ | 404 | (has) | **yes** | These are profile self-edit proposals, the same power as the profile edit members already have. |
| DELETE report | ✓ | 404 | (has) | no | It moves an agent in the chart, which D125 lists as not allowed. |
| PUT mcp-connectors | 403 | 404 | no | no | Connectors hold credentials, and D153 keeps them full-owner only. |
| GET/PUT deny (egress) | 403 | 404 | **read** | no | D153 keeps the rules full-owner only. Seeing them explains why an agent was blocked. |
| GET peer-conversations | 403 | 404 | **read** | no | It shows what an in-scope agent says to another Orcie. Leave it out if peers stay fully full-owner only. |
| GET/PUT peer-budget | 403 | 404 | no | no | It is a peer budget, which D153 keeps full-owner only. |
| POST/DELETE token, POST/GET link-code, POST host-unlink | 403 | 404 | no | no | Tokens and host links. External and host agents are never in scope anyway. |

## Lists and queues that should be filtered to your own agents

These are install-wide lists today. Each has an agent id on every row, so a filtered view is straightforward.

| Route | Scoped today | Member today | Scoped should | Member should | Why |
|---|---|---|---|---|---|
| GET /api/requests | ✓ (filtered) | 404 | (has) | **yes**, filtered to managed agents | #1707: a manager cannot see what their agent is asking. |
| POST /api/requests/:id/answer, snooze, dismiss | ✓ in scope | 404 | (has) | **yes**, for kinds decision, input and fyi; **lead** for approval and password | An `approval` grants a byte-bound action that `use_approval` then performs. `password` is a vault request, and D125 lists vault as not allowed. |
| GET /api/tasks | 403 | 404 | **yes**, filtered | **read**, filtered | Delegated tasks between your own agents. |
| POST /api/tasks, and /:id/cancel, approve, retry | 403 | 404 | **yes** when every agent in the task is in scope | **lead** | Approving a task is the owner's sign-off. Cancel could be allowed for members, like stop. |
| GET /api/reminders, DELETE /api/reminders/:id | 403 | 404 | **yes**, filtered | **read** | Each reminder belongs to one agent. |
| GET /api/promises | 403 | 404 | **yes**, filtered | **read** | Each promise belongs to one agent. |
| GET /api/activity, /api/activity/:id/detail | 403 | 404 | **yes**, filtered | **read**, filtered | A turn log for your own agents. The detail view may show tool input, so it needs the same conversation check as messages. |
| GET /api/agents/activity | 403 | 404 | **yes**, filtered | **read**, filtered | The "working now" strip. |
| GET /api/usage | 403 | 404 | **yes**, rows for in-scope agents | **lead** | Spending per agent. Only the total and provider rows are install-wide. |
| GET /api/audit | 403 | 404 | **lead** | no | The audit log covers people and secrets. Option: rows for in-scope agents only. |
| GET /api/agents | ✓ (filtered) | 404 | (has) | no | Members have `GET /api/org` (managedView). Leave members on that. |
| GET /api/notices, POST /api/notices/:id/dismiss | 403 | 404 | no | no | Install and update notices are for full owners. |

## Conversations and rooms

| Route | Scoped today | Member today | Scoped should | Member should | Why |
|---|---|---|---|---|---|
| POST /api/rooms | ✓ | 404 | (has) | **lead** | A member can add managed agents only to rooms the owner already granted. Option: members may create a room holding their managed agents, owned by them. |
| PATCH /api/rooms/:id, DELETE /api/rooms/:id | ✓ (sees) | 404 | (has) | no | The room belongs to the owner. |
| POST /api/rooms/:id/members, DELETE .../members/:agentId | ✓ (sees) | 404 | (has) | **yes**: DELETE of a managed agent from a granted room | Members can add their agents (`POST /api/rooms/:id/agents`) but cannot take them out again. |
| PUT/DELETE /api/rooms/:id/trust | 403 | 404 | **lead** | no | Trust lets member text in without the taint mark (#87). A manager adding an agent already clears trust (server.ts:7096). |
| DELETE /api/conversations/:id/messages/:seq | ✓ (sees) | 404 | (has) | no | Deleting other people's messages. |
| GET /api/conversations/:id/hire-plan | 403 | 404 | **yes** when it sees the room | no | A scoped owner can hire in their subtree (`POST /api/agents`, checked by `hiresUnder`), but cannot read the plan for that hire. |
| PUT /api/conversations/:id/relaxed | 403 | 404 | no | no | D125 and D153 both say no. |
| POST /api/files (upload) | ✓ (room it sees) | 404 | (has) | **yes**, to granted rooms with canSend | Members can read files and post text, but cannot attach a file. |
| Peers in a room: POST/DELETE peers, orcies, remote-members, mirror/agents, mirror/leave | 403 | 404 (and :7157) | no | no | Shared rooms are full-owner only, by D153 `scopedSees`. |

## Install-wide routes that stay full-owner only

None of these act on one agent. Each one would let a scoped owner or a member reach things outside their own agents.

| Area | Routes | Why it stays |
|---|---|---|
| People and invites | GET/PATCH /api/people, PUT access, PUT dm-cap, people/requests, approve, deny; GET/POST/PUT/DELETE /api/invites; invite-links; members password-reset and two-factor-reset; GET /api/sessions, revoke; POST /api/people/:id/signout (D1660 §5) | These are grants over other people. **lead**: a scoped owner may need `PUT /api/people/:id/access` for rooms they see, so they can invite someone into their team's room. |
| Vault | GET /api/vault (scoped ✓), POST, PATCH, DELETE /api/vault/:id; PUT grants (scoped ✓ for scope vault ids) | Secrets. D125 lists them as not allowed for members. |
| Providers and models | all /api/providers/*; GET /api/models (scoped ✓) | D125 lists them as not allowed. |
| Host | GET /api/host/tmux-sessions, POST /api/host/links; GET/PUT /api/safety/host-agents | Host agents are never in scope. |
| External agents and connectors | POST /api/agents/external, GET /api/external, /api/connectors/*, GET /api/local/mcp, DELETE /api/local/mcp/:server, POST /api/mcp-connectors/:name/refresh | They hold credentials. |
| Peers | /api/peers/* (codes, invites, accept, confirm, reject, shared-agents, agents, messages, listener, rooms) | Another Orcie. |
| Safety | GET/PUT /api/safety/relaxed; GET/POST /api/pause, POST /api/resume (install-wide pause) | They cover the whole install. **read** GET /api/pause for both, so their pages can show "paused". |
| Capacity | GET /api/resources, GET /api/doctor, GET/PUT /api/system/vm, GET /api/drain, POST /api/drain/skip | **read** GET /api/resources for scoped owners, who already set per-agent resources without seeing what is free. |
| Skills list | GET /api/local/skills | **yes read** for scoped owners and members: the choices for PUT skills. |
| Cloud, LAN, update, name | /api/cloud/*, /api/connect/name, /api/update, /api/lan, /api/tailscale, GET/PUT /api/settings/room-name | Install setup. |
| Sign-in | /api/auth/google/link*, unlink (first owner only), GET/PUT /api/settings/google, GET/PUT /api/settings/sessions (#1660), PUT /api/owner/password | They are the owner's own account and the install's sign-in settings. |
| Export and import | /api/exports*, /api/imports* | A whole-install bundle. |
| Version | GET /api/version (scoped ✓) | **yes** for members: it is harmless, and the web shows it in the footer. |

## Summary of proposed changes

1. **Members, for managed agents:**
   - stop, pause and resume;
   - profile history and revert, runbooks, proposals and skills;
   - read limits;
   - requests, filtered (answer the non-approval kinds);
   - read-only filtered views of reminders, promises, tasks and activity;
   - remove a managed agent from a granted room;
   - upload a file to a granted room;
   - GET version and local/skills.
2. **Scoped owners, filtered to in-scope agents:**
   - tasks, reminders, promises, activity, agents/activity and usage rows;
   - hire-plan for a room they see;
   - read deny rules and peer-conversations;
   - GET resources, pause and local/skills.
3. **Lead calls:**
   - autonomy and limits writes for members (lower only?);
   - approval and password requests for members;
   - task approve for members;
   - room create for members;
   - room trust for scoped owners;
   - the audit log for scoped owners;
   - people access for scoped owners.
4. **The browser is left to automapal-orcie-be (#1780).**

Each item in 1 and 2 would change one of three things: the `memberOk` list (server.ts:3286), the `SCOPED_*` lists
(server.ts:2750-2769), or a filter in the handler. Every changed route would get a test that proves another person's agent
still gets 404.

## Decisions after the audit

[automapal-orcie-be-3] Lead decisions on these proposals, made after it was read. Each is recorded here as one row.

| Row | Decision | Where |
|---|---|---|
| D-1 | **Revert, runbook writes and proposal approve stay owner-only** (lead). A manager gets profile history, the runbook reads, the proposal list and reject, but not `POST profile/revert`, `PUT/DELETE runbooks/:name` or `POST proposals/:pid/approve`. Each of those writes text into the agent's prompt as the owner's: self-edit versions and runbooks have no member-writer mark, and contract `self-edit.ts` says a member's message never rewrites a prompt. Revisit when a member-writer mark exists. This changes rows "profile/history, revert", "runbooks" and "proposals" in the agent table above from **yes** to read plus reject. | `MEMBER_AGENT_ROUTES` in server.ts (#1324) |
| D-2 | **Limits and autonomy: a manager may only lower them** (lead). A raise answers 403 `only_lower`, audited `owner.refused`. | #1329 |
| D-3 | **Stop, pause and resume are member writes** for a managed agent, and a manager can't resume a pause an owner set (403 `paused_by_owner`). | #1320 |
