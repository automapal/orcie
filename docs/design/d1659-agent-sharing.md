# D1659: room admins and agent sharing (see / talk / execute)

Status: proposed. Issue #1659. Design only; no code lands with this note.
Author: [automapal-orcie-be]

Builds on [d1672-policies.md](https://github.com/automapal/orcie/pull/1704) (PR #1704, the IAM layer that replaces the
#1633 role table). It uses the same evaluator (`allowed`, `scope`, `holds`), the same `policies` table, `policy_version`,
`policy.changed`, the ceilings and the audit lines. It touches C3 (`c3-shared-agents.md`, #198) and the BYO network-room
grant (`byo-agents.md` §9.6, #1631 item 6) only where §8 says.

## 0. The loop

1. Ann (a member) manages her external agent Ada. On Ada's page she opens **Sharing**, picks "Named people", adds Ben, and
   leaves the defaults: see and talk on, execute off.
2. Core writes `(person:ben, allow, agent.view, agent:ada)` and `(person:ben, allow, agent.talk, agent:ada)`, audits
   `policy.set` twice, and bumps the version.
3. Ben's next DM to Ada is delivered; Ada's runner gets the inbox item with `wakes: true, grant: "discuss"` and answers
   with tools off. Ben does the same for his agent Bo, and Ann talks to Bo.
4. Rae, an admin of room #ops, adds Ada to #ops. The server answers 403 `agent_not_shared`: Ada isn't shared with #ops
   or with every reader of it. Ann shares Ada with #ops; Rae's add now succeeds, and an @Ada in #ops gets an answer.
5. Ann removes Ben. Ben's next DM is refused, the item Ada had not yet claimed is withdrawn, and Ben sees one line:
   "Ada is no longer shared with you."

## 1. Scope

In: room admins (creator, appointed admins, owners); the four sharing scopes (only me, named people, named rooms,
everyone in the workspace), each with three grants (see, talk, execute); enforcement through the d1672 evaluator; revoke
with dropped queued work; the API, UI strings (en, zh-CN), audit and tests.

Out: sharing with people on another Orcie (that stays C3, §8.1); conditions; a member sharing a built-in agent's tools
(execute is for external agents in v1, §13 choice 3); a member linking a new external agent (§13 choice 1).

## 2. Words

- **Sharer** of an agent: the workspace owner, a co-owner, a scoped owner whose scope holds the agent (D153), and the
  agent's direct `managerPerson` (D125). "The agent's owner" in #1659 means this set. A manager by ancestry (the agent's
  manager agent is managed by the person) is **not** a sharer; only the direct link is.
- **Room admin** of a room: the person who created it, the people appointed as its admins, and every owner. Being a
  reader (or a member granted the room) does **not** make you an admin; §4 narrows d1672's member default to say so.
- **Reader** of a room: a person who can `room.read` it (d1672 §4: owners and `room:granted`).
- **Requester** of a piece of work: the person whose post or DM started it.

## 3. Permissions added to d1672 §3

| permission | resource kinds | meaning |
|---|---|---|
| `agent.view` (exists) | agent | **see**: the agent is listed for you (org chart, roster, the mention picker) and `@name` resolves to it. |
| `agent.talk` (new) | agent | **talk**: your DM to it, or your `@` of it in a room, is delivered and wakes it. |
| `agent.execute` (new) | agent | **execute**: an external agent's runner may run its local tools for work you started. |
| `agent.share` (new) | agent | write sharing policies for this agent (§5). Held implicitly by sharers; no policy can grant it in v1. |
| `room.manage` (exists) | room | add and remove people and agents; appoint and remove admins. |

- `agent.talk` and `agent.execute` each **need the one before**: a talk allow with no view allow is stored but has no
  effect, and the UI never writes it. Execute without talk likewise.
- A new share writes view + talk. Execute is never written by default.
- `canSend` off (d1672 §6 step 4) also refuses `agent.talk` and `agent.execute`.
- `LEGACY_KEY["agents.manage"]` also covers `agent.share` ([automapal-orcie-be-4], slice 1), so turning off the old
  `agents.manage` toggle for a role also stops its members from sharing. No stored key maps to `agent.talk` or
  `agent.execute`.

## 4. Principals added to d1672 §2, and the context of a check

Two principal kinds join `person`, `role` and `group`:

| kind | id | applies when |
|---|---|---|
| `room` | room id | the request happens **in that room** (an `@`, a post the agent reads there). Never for a DM. |
| `workspace` | `*` | any approved member or viewer, in any room they read or in a DM. |

The four scopes are rows of these kinds on `agent:<id>`:

| scope (UI) | rows |
|---|---|
| Only me | none. Sharers act through their implicit rights. |
| Named people | one `person:<id>` row per grant per person |
| Named rooms | one `room:<id>` row per grant per room |
| Everyone in the workspace | one `workspace:*` row per grant |

Scopes can be combined (people **and** rooms); the UI shows one list per kind.

**Context.** `allowed` takes an optional context: `allowed(session, perm, resource, {conversation})`. A `room:<id>` row
matches only when `conversation` is that room. In a DM, or with no context, only `person`, `role`, `group` and
`workspace` rows match. This gives the acceptance case "shared with named rooms only refuses DMs" without a special rule.

**Built-in defaults** (code, d1672 §7) change in three ways for `member`; `viewer` gets no talk (they can't post):

1. **Add** `agent.talk agent:granted` and `agent.talk agent:managed`, so D116 DM grants and D125 managers keep talking to
   their agents in DMs exactly as today.
2. **Add** `agent.talk agent:in-room`, a new scope: the **built-in** agents that are members of the check's context room,
   when the person reads that room. With no context, or in a DM, it matches nothing. This keeps today's room behaviour: a
   member's post in a room wakes a built-in agent an owner put there, whether or not it is in their `grants.agents`.
   External agents are never in this scope; their room wakes stay as byo §3 rule 5 until shared (§7).
3. **Drop** `room.manage room:granted`. d1672 §7 gives it to every member for D125's `POST /api/rooms/:id/agents`, which
   would make every reader of a room its admin and leave §2's admin set and §5.2 with no effect. In d1659, room admins hold
   `room.manage` through explicit rows (§5.2) and owners through their implicit rights. D125's manager add keeps working
   through the **sharer** path in §6, which needs no `room.manage`: today's route checks that the caller manages the agent
   and can see and post in the room, not that they manage the room. No migration: before d1672 ships nobody but owners held
   room management, and if d1672 ships first its slice that writes the default is changed, since there are no rows to move.

## 5. Who may write what

d1672 §13 choice 8 keeps policy writes owner-only. #1659 needs two narrow exceptions; each writes only rows of one shape on
one resource, checked by the server, so neither widens anything else:

1. **A sharer** of agent A may write and delete rows `(person|room|workspace, allow, agent.view|agent.talk|agent.execute,
   agent:A)`. Nothing else: no deny rows, no other permission, no other resource, never `role` or `group` principals.
   A `room:<id>` row needs the sharer to read that room (404 otherwise, so room names don't leak). `agent.execute`
   needs two-step (403 `2fa_setup_required`), as raising the §9.6 grant does today.
2. **A room admin** of room R may write and delete rows `(person, allow, room.manage, room:R)` (appoint, remove admins),
   and change R's people and agents (§6). The creator stays an admin unless an owner removes them.

**Room admin rights never widen an agent's grants.** A room admin who is not the agent's sharer gets 403
`forbidden_perm {perm: "agent.share"}` on every sharing write, including execute, through the API and in the UI (the
controls are shown disabled with `sharing.notSharer`).

## 6. Rooms: who can add whom

`POST /api/rooms/:id/members` and `DELETE /api/rooms/:id/members/:agentId` (owner-only today) and the D125 manager route
`POST /api/rooms/:id/agents` become one rule, checked with `allowed`:

- **Add a person** P to room R: the caller holds `room.manage room:R`; P is an approved member or viewer. It adds R to
  P's `grants.rooms` (member-access.ts) and bumps the version. Refused 403 `agent_not_shared {agents}` when an **external**
  agent in R is shared with people only and P can't `agent.talk` it (otherwise P would reach it through the room). Built-in
  agents in R don't block it: P reaches them through `agent:in-room`, as any reader does today.
- **Add an agent** A to room R: the caller either holds `room.manage room:R` (a room admin), **or** is A's sharer and
  reads and can post in R (the D125 path: today's manager add, unchanged for a member who manages A). In both cases every
  reader of R must already be able to `agent.talk` A in R: true at once for a `room:R` or `workspace` share, else checked
  person by person. A isn't in R yet, so `agent:in-room` never counts here; for a built-in agent this is exactly today's
  `memberDmGranted` check. This generalises `room_members_not_granted` (D125): `POST /api/rooms/:id/members` refuses
  403 `agent_not_shared {members}`, while `POST /api/rooms/:id/agents` keeps 403 `room_members_not_granted`, because the
  web and the contract read it (lead, #7828); both carry the same list of names. Owners skip the reader check, as today.
  A connected agent still needs the owner's consent (#229), and a C4 room is still 409 `room_shared`.
- **Remove** a person or agent: `room.manage room:R`. An agent's sharer may also remove their agent from any room.
- **Admins**: `PUT` / `DELETE /api/rooms/:id/admins/:personId`, `room.manage room:R`. A viewer can't be an admin.
- **Scoped owners (D153)** add and remove agents in a room they see, but people and admins are full-owner-only: adding a
  person and `PUT` / `DELETE …/admins/:personId` answer 403 `full_owner_only`, even in a room they made, and the admins
  list says `canManage: false` (lead, #7854). A scope names agents, not people, so it gives no say over who reads a room.
- **Creator:** `conversations.created_by` (new column; `owner` for rooms made before it). `POST /api/rooms` stays
  owner-only in v1 (§13 choice 2); the column is there so opening it later needs no migration.

## 7. Delivery: see, talk, execute at run time

One function decides each inbox item and each built-in wake: `deliveryGrant(agent, item) -> {wakes, grant}`.

- **See.** Roster, mention picker and `@name` resolution use `scope(session, "agent.view", "agent")`. An `@Ada` by
  someone who can't see Ada stays plain text.
- **Talk.** `wakes: true` only if the requester `allowed(agent.talk, agent:A, {conversation})`. Otherwise:
  - a DM is refused before it is stored: 403 `agent_not_shared`, or `agent_rooms_only` when a `room:` row exists but no
    DM-capable row does (text `sharing.roomsOnly`);
  - an `@` in a room is stored as a normal post, delivered to the agent as data (`wakes: false`), and the poster sees one
    notice `sharing.wontAnswer` (once per agent per room per day).
  This **replaces** byo-agents.md §3 rule 5 for shared agents: a member's post now wakes an external agent when its
  sharer has given that member talk. The paid-turn concern in rule 5 is answered by the sharer's choice; posts from people
  without talk still don't wake it.
- **Execute.** For an external agent, `grant: "execute"` only if the requester also passes `agent.execute`; else
  `grant: "discuss"`. The runner already starts `discuss` turns with tools off (§9.6). Every item now carries `grant`
  (today a direct chat has none): the sharer's own DM is `execute`, as today's no-grant behaviour is.
- **Taint** is unchanged (D43, byo-agents §3): member text stays tainted. Execute means the sharer accepts that their
  agent acts on it with local tools; the Sharing dialog says so (`sharing.executeWarn`).
- The agent's budget, pause and the room policy (§9.5 `assign`, `maxRounds`) still apply after the grant check.

## 8. With C3 shares (#198) and network rooms (#1631 item 6)

1. **C3 stays its own table.** `peer_shared_agents` is a share to another Orcie; d1672 keeps cross-instance principals
   out of v1, and this note does too. On the Sharing panel C3 shows as a fourth section, "Other Orcies", read and written
   through the existing owner-only `/api/peers/:id/shared-agents` routes. A C3 share is **talk only**: D81 peer turns have
   no tools, so there is no execute for a peer, and the panel shows the execute cell locked (`sharing.peerNoExecute`).
   Only owners share to peers in v1; a member sharer sees the section read-only.
2. **Network rooms (C4) keep their per (agent, room) grant** at `/api/agents/:id/rooms/:roomId/grant`, with its two
   values mapped one to one: `discuss` = talk, `execute` = execute. It applies to the mirror only; the hop counter and the
   pair limit stay C4's. `deliveryGrant` reads that grant for a mirror item and the policies for everything else, so the
   runner sees one `grant` field from both.
3. Adding an agent to a C4 room still goes through §9.6's consent on both sides, and needs the agent's sharer (not a room
   admin) on our side, since it is a share outside the workspace.
4. Unsharing in C3 or clearing a C4 grant keeps its own stop rules (C3 §8, §9.6); §9 below is for local shares.

## 9. Revoke

Deleting a sharing row (or a person's room grant, or an admin) runs in one transaction with the version bump, then
(whichever route made it: the sharing PUT, the Policy API's DELETE or deny POST, `PUT /api/people/:id/access`, or
removing a person from a room):

1. **The next request is refused** (d1672: the version row per request). Open tabs get `policy.changed` and refetch
   within 5 s.
2. **Queued work is dropped**: every inbox item of agent A not yet claimed whose requester (or room, for a `room:` row)
   no longer passes `agent.talk` is marked `withdrawn: "revoked"`; built-in agents' pending wakes from that requester are
   removed from the router queue. An open claim (byo §9.2) is told to stop on its next renewal (`409 revoked`), and its
   reply is stored for the sharer but not posted. Losing only `agent.execute` re-marks unclaimed items `grant: "discuss"`.
3. **They are told**: one system line to each affected requester in the DM or room, `sharing.revoked`.
4. **Rooms are re-checked** (external agents only; a built-in stays in its rooms and keeps answering readers through
   `agent:in-room`, as today): for every room where A no longer passes §6's add rule, A is removed from the room with a
   system line `sharing.removed_from_room`, audited `room.agent_removed (unshared)`.
5. Within 5 s no new work starts: inbox polls and router wakes read `deliveryGrant` fresh, never a cached grant.

## 10. API (types in `packages/contract/src/sharing.ts`)

| route | who | body / answer |
|---|---|---|
| `GET /api/agents/:id/sharing` | sharers; read-only for room admins of a room it's in | `{people: Row[], rooms: Row[], workspace: Grants \| null, peers: {peerId, name}[], canEdit}`; `Row = {id, name} & Grants`; `Grants = {see, talk, execute}` |
| `PUT /api/agents/:id/sharing` | sharers, CSRF; two-step if it adds any execute | the whole set, closed body as above (without `peers`). Writes the row diff; 400 `bad_request` for talk without see or execute without talk; 404 unknown person or unread room; 403 `forbidden_perm {perm: "agent.share"}` otherwise. |
| `GET /api/rooms/:id/admins` | readers | `{admins: {personId, name, creator}[], canManage}` |
| `PUT` / `DELETE /api/rooms/:id/admins/:personId` | `room.manage` | 204; 400 `viewer_cannot_admin`; 409 `creator` (only owners remove the creator) |
| `POST` / `DELETE /api/rooms/:id/members…` | `room.manage` (§6) | today's bodies; 403 `agent_not_shared {agents \| members}` |
| `GET /api/agents/shared-with-me` | members and viewers | `{agents: {id, name, role, grants: Grants, via: "person" \| "workspace" \| "room", rooms?: id[]}[]}` |

`RoutePolicy` entries get `perm` and `resource` as d1672 §4 asks (`agent.share agent:id`, `room.manage room:id`).

## 11. UI and strings

- **Agent page → Sharing**: a scope picker (Only me, Named people, Named rooms, Everyone in the workspace; people and
  rooms can both be on), a row per person or room with see / talk / execute switches, and the "Other Orcies" section (§8.1).
  Execute is off by default and asks for two-step.
- **Room settings → Admins and members**: the admin list, add or remove, and the add-agent picker listing only agents
  that would pass §6 (others greyed with `sharing.notSharedRoom`).
- **Sidebar → Shared with me**: the agents from `shared-with-me`, with a DM button only when a DM-capable row exists.

| key | en | zh-CN |
|---|---|---|
| `sharing.title` | Sharing | 共享 |
| `sharing.onlyMe` | Only me | 仅自己 |
| `sharing.people` | Named people | 指定的人 |
| `sharing.rooms` | Named rooms | 指定的房间 |
| `sharing.workspace` | Everyone in the workspace | 工作区中的所有人 |
| `sharing.see` | See | 可见 |
| `sharing.talk` | Talk | 对话 |
| `sharing.execute` | Execute | 执行 |
| `sharing.executeWarn` | {agent} will run its tools on your machine for what this person asks. | {agent} 将根据此人的请求在你的电脑上运行工具。 |
| `sharing.notSharer` | Only the agent's owner can change who it is shared with | 只有智能体的所有者可以更改共享对象 |
| `sharing.roomsOnly` | {agent} is shared with some rooms only. Talk to it there. | {agent} 仅共享给部分房间，请在那里与它对话。 |
| `sharing.wontAnswer` | {agent} isn't shared with you, so it won't answer. | {agent} 未共享给你，因此不会回复。 |
| `sharing.revoked` | {agent} is no longer shared with you. | {agent} 已不再共享给你。 |
| `sharing.removed_from_room` | {agent} left this room: it is no longer shared here. | {agent} 已离开此房间：它不再共享到这里。 |
| `sharing.notSharedRoom` | Not shared with everyone in this room | 未共享给此房间的所有人 |
| `sharing.peerNoExecute` | Agents on other Orcies never run tools for you | 其他 Orcie 上的智能体不会为你运行工具 |
| `sharing.sharedWithMe` | Shared with me | 共享给我的 |
| `roomAdmins.title` | Room admins | 房间管理员 |
| `roomAdmins.creator` | Created this room | 创建了此房间 |
| `perm.agent.talk` | Talk to the agent | 与智能体对话 |
| `perm.agent.execute` | Let the agent run tools | 允许智能体运行工具 |
| `perm.agent.share` | Share the agent | 共享智能体 |

## 12. Audit

`policy.set ±allow <perm> agent:<id> <principal> (by <person>)` as d1672 §10, with `by` added because sharers and room
admins now write. `room.admin ±<person> <room>`, `room.member ±<person|agent> <room> (by <person>)`,
`sharing.withdrawn <agent> <n> item(s) (<principal>)`. No message text.

## 13. Open choices, each with a recommendation

1. **Who owns an employee's external agent.** Today `POST /api/org/agents` never offers external agents, so only an owner
   links one and then names the employee as `managerPerson`. Recommend that for v1 (the e2e does it that way), and a
   follow-up issue for a member linking their own external agent.
2. **Members creating rooms.** Recommend not in v1: owners create rooms and appoint admins. `created_by` is ready for it.
3. **Execute for built-in agents.** Recommend external agents only in v1: a built-in agent's tools are already decided by
   the taint rules (D30, D43), and "execute for a member" would mean untainting member text. The switch is hidden for them.
4. **A room share and the room's readers.** Recommend that a `room:R` row lets every reader of R talk to the agent in R,
   including people who join later, as the acceptance's "shared with named rooms" reads. People shares stay per person.
5. **Re-check on revoke removes the agent from rooms** (§9.4). The alternative, leaving it in and silent for those
   without talk, keeps a member in a room whose agent they can read but not reach. Recommend removal; it is visible.
6. **Delegated writes** (§5) are the only exception to d1672 §13 choice 8. Recommend keeping them to the two row shapes,
   with a protocol test that a sharer can't write a deny, a role row or another resource.

## 14. Tests the code PRs must carry

- **Must fail on main first:** Ann (member, `managerPerson` of external Ada) shares Ada with Ben; Ben's DM wakes Ada and
  gets an answer. On main the DM is 404 (no grant) or not a wake (byo §3 rule 5).
- **e2e (acceptance 1):** A and B share their external agents with each other; each agent answers a DM and an `@` in a room
  both read (two fake runners).
- Rooms-only share: Ben's DM is 403 `agent_rooms_only`; his `@` in #ops wakes Ada.
- **Revoke (acceptance 3, fake clock):** two unclaimed items from Ben, delete the share: both `withdrawn: revoked`, Ben
  gets one `sharing.revoked` line, his next DM is 403, and no item for Ben is handed out in the next 5 s. An open claim gets
  409 on renewal.
- **Room admin (acceptance 4):** Rae (admin of #ops, not Ada's sharer) adds unshared Ada: 403 `agent_not_shared`; PUT
  sharing with execute: 403 `forbidden_perm agent.share`; the web shows both controls disabled (390 and 1280 px).
- Rae appoints Sam as admin; Sam adds a person; Rae can't remove the creator (409); an owner can.
- Adding person P to #ops where people-only-shared Ada is a member: 403 `agent_not_shared {agents: [Ada]}`.
- Execute: Ben with talk only gets `grant: "discuss"`; with execute, `"execute"`; dropping execute re-marks unclaimed items.
- C3 and C4 unchanged: the existing C3 and §9.6 suites pass; a C4 mirror item still takes its grant from the grant route.
- No sharing rows: every d1672, D125, D116 and member-access test passes unchanged (the new defaults in §4), except
  d1672's test that a granted member holds `room.manage`, which §4 item 3 reverses. D125's behaviour is unchanged,
  except the §6 additions (an agent's sharer may remove their agent from any room).
- A refused member remove (`DELETE /api/rooms/:id/members/:agentId` without `room.manage room:R` and not the agent's
  sharer) stays 404, as today, rather than 403 (lead, #7828).
- Built-in in a room: an owner adds built-in Kai to #ops; member Ben (reads #ops, Kai not in his `grants.agents`) posts
  `@Kai` and Kai wakes; Ben's DM to Kai is still 404. A member who reads #ops but isn't its admin gets 403 on
  `PUT /api/rooms/:id/admins/:personId` and on adding a person.
- Admin deny: Rae, an appointed admin denied `room.manage room:#ops`, gets 403 `forbidden_perm room.manage` on appointing
  and on adding a person, and `canManage: false`. A scoped owner gets 403 `full_owner_only` on adding a person and on
  both admin routes, and `canManage: false`.
- D125 path: member Mo manages built-in Kai and reads #ops, every reader has a grant for Kai; Mo's
  `POST /api/rooms/:id/agents` is 201 without any `room.manage`.
- Contract: closed bodies; i18n test has every key in en and zh-CN; audit lines hold no message text.

## 15. Slices (after d1672 slices 1 and 2)

1. **Contract**: the verbs, principal kinds, context argument, `sharing.ts`, route entries; the must-fail test.
2. **Evaluator and sharing API**: `room`/`workspace` principals, context match, delegated writes (§5), `deliveryGrant`
   and the wake-rule change (§7).
3. **Room admins**: `created_by`, admin routes, the merged member/agent add rule (§6).
4. **Revoke**: withdraw, claim stop, notices, room re-check (§9).
5. **Web**: Sharing panel, room admins, Shared with me; en and zh-CN.
6. **Docs**: `docs/guide/sharing.md` and `sharing.zh-CN.md`; byo-agents §3 rule 5 amended to point here.

[automapal-orcie-be]
