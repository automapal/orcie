# D125: people as managers in the org chart (design)

Author: automapal-backend-dev. Status: proposed (owner request 2026-12-16, relayed by the commander). The design goes to QA
review before any code. Shapes: `packages/contract/src/org-managers.ts` and `AgentOrg.managerPerson` in `agents.ts`.
Revised with QA's points and the lead's ruling (2026-12-16): managers don't see agent status, so D124 stays owner-only.
Revised again with the owner's decision (2026-12-16, via the commander): managers also edit profiles in their chain and hire
into it. The lead's ruling on that: manager-written profile text is member text in every turn.

## What the owner asked

An owner can set a member as an agent's manager: the agent "reports to" a person. That member then oversees every agent in
the chain below. It is built on D78 grants: the chain becomes derived agent grants, member turns stay tainted, and changes
are audited.

## The rule in one line

A person P **manages** an agent A when A, or any agent above A in the `manager` chain, has `managerPerson = P`. P's managed
agents are derived from the org chart on every request, never stored. They are added to P's D116 agent grants for as long
as the chart says so, and only while P is an approved member.

**Left out of the derived set** (QA): HR, host agents (D114), external agents, and agents with D119's "Don't add to shared
rooms" (`sharedRooms: false`). They stay in the chart, and the chain below them still counts: an excluded agent is skipped,
but its reports are not.

**What it costs the owner, said before saving** (QA): under D93 every agent carries the owner's full context, the owner's
DMs included. So each managed agent lets the manager ask it about the owner's chats (see the open point below). Setting
`managerPerson` goes in two steps, like D119's `confirmLeave`:
1. Without `confirmAgents`, the answer is 409 `manager_confirm` with the full list of agents the person would manage,
   names and ids, by the rule above.
2. The owner's second PATCH repeats `managerPerson` with `confirmAgents` set to exactly that list. If the chart changed in
   between, the answer is 409 again with the new list, so the owner always saves what they saw.

**Every widening is confirmed** (QA on 0974c583, lead 2026-12-16): not only setting `managerPerson`. Any owner change that
adds to what a person manages answers the same 409 `manager_confirm` first, with `gains` (each person and the agent ids they
gain) and `agents` (the ids to confirm). Today those changes are moving an agent into a managed chain (`org.manager`) and
turning D119's flag off there (`sharedRooms: true`); a hire into the chain (slice 4) and any future un-archive follow the
same rule. A change that only narrows is not asked, and is audited (`grant.manager_derived`). A person who lapsed (set back
to pending with no owner action) has their `managerPerson` cleared before the owner's next write, so approving them again
never brings their old reach back without a confirm.

## Data

- `AgentOrg.managerPerson`: the id of an approved member (role `member`), or absent / `""` for none. It sits beside
  `manager` (agent id or `""` for the owner).
  - The two are exclusive: an agent reports to one agent, to one person, or to the owner. If both are given, the answer is
    400 `bad_manager_person`.
  - Owner only, from `PATCH /api/agents/:id {org: {managerPerson}}`, with CSRF and two-step as today. HR's `hire_agent` and
    `reportsTo` stay agent-only: a person manager is set by an owner alone.
  - Refused with 400 `bad_manager_person`:
    - the first owner or a co-owner (they already see everything);
    - a viewer, a pending or disabled person, an unknown id;
    - HR, host agents (D114) and external agents. These can't be managed by a person, for the same reason D116 refuses
      granting them.
- One chain, never two (lead, 2026-12-16, with slice 1): P sets agent A, and Q is then set on agent B under A. B now
  reports to Q, not to A, so B's whole subtree moves from P to Q. The 409 `manager_confirm` lists the move (`moves`: each
  agent and the person who loses it), and both changes are audited (`grant.manager_derived`). Each agent has at most one
  managing person: the nearest `managerPerson` up its chain.
- A cycle can't happen: `manager` is already loop-checked (`bad_manager`), and `managerPerson` is a leaf on the person side.

## What a manager may do (the commander's proposed defaults)

| Allowed | How |
|---|---|
| DM each managed agent | D116 member DMs, unchanged: a restricted, tainted turn, the per-member daily cap, the "the owner can read this chat" header. Derived agents simply count as granted. |
| @ a managed agent in a room | Already D88: in any room both are in, a room grant decides. Nothing new. |
| Add a managed agent to a room the manager is granted with `canSend` | New member route (below). Not to an archived room, not to a room shared with another Orcie (C4), and not an agent the room's listen-only mode would hide. Removing an agent stays owner-only. |
| See the managed agents in an org chart | New member read (below): name, role, team, and who it reports to inside the chain. No status and no D124 report: those stay owner-only (lead, 2026-12-16), unless the owner asks otherwise. |
| Edit the profile of a managed agent (owner decision) | `PATCH /api/org/agents/:id`, with a closed body of `role, description, skills, startingMemory, instructions, team`. Every edit is audited (`agent.profile_by_manager`, field names only). The text is stored as member text (below). |
| Hire into their own chain (owner decision) | `POST /api/org/agents`, with a closed body of `name`, the profile fields above, and `reportsTo`. `reportsTo` is `"me"` (sets `managerPerson` to the manager) or the id of an agent the manager manages (sets `manager`). The agent gets the owner's default provider, model and resources. Web and browser are off, and so are sudo, grants and passwords. It counts against the owner's hire limits (`HIRE_CAPS`: the total, and per hour), and it is audited (`agent.hired_by_manager`). Profile text given at hire is member text. |

| Not allowed (unchanged owner-only routes, same 404 as any owner route) |
|---|
| Passwords and vault grants; lay off, restart; sudo; web and browser; relaxed mode; provider, model or resources; moving an existing agent in the chart (`manager`, `managerPerson`); HR, host, external and D119 agents (never in the set); reading any conversation of the agent the manager isn't in (owner DMs, other members' DMs, agent pairs, rooms not granted to them). |

As built (slice 4): the owner's defaults for a manager's hire are the HR agent's provider and model (as HR's own hires
default to), with the default resources; without a usable one the answer is 409 `no_default_provider`. Errors: 404 for a
`reportsTo` outside the caller's chain (and for a caller who manages nobody), 400 for any other body field, 409
`name_taken`, and the owner's 409 `agent_limit` / 429 `hire_rate` (one budget with the owner's own hires). Lead on
a40637dc: a read-only member (no "can send") gets 403 `cannot_send`, and one manager may have at most 5 active agents they
hired (409 `manager_hire_limit`, audited as `hire.refused`); a lay-off frees a place, and agents they manage but didn't
hire don't count.

## Manager-written profile text is member text (QA, lead-ruled)

Standing instructions, starting memory and skills reach every turn of the agent, owner-only turns included, through
`profileFrame` and the starting notes. Under D93, a manager who writes them could steer an agent that holds the owner's DMs.
So:

- **Stored with its writer:** each profile field remembers who last wrote it. That is `owner` (the first owner, a co-owner
  or HR, as today) or `member <person id>`. The owner's agent view shows it as `profileBy`.
- **Quoted as data in every turn:** a field written by a member is never part of the system or profile frame. It goes into
  the turn as a quoted, `neutralize`d block under `QUOTED_DATA_HEADER`, labelled "written by <member name>, not by the
  owner".
- **Taints the turn:** a turn whose agent has any member-written field is tainted from its start, the owner's own turns
  included. The gated tools are refused (vault, `remember`, egress and the rest of D30), as for any other untrusted text.
- **The owner takes it back by saving it:** when an owner saves a field, even unchanged, the writer becomes `owner`, and
  the taint ends with the next turn. The profile page says which fields came from a manager and offers "Keep as mine".
- **Role, description and team** reach the roster and the org chart, not the frame, so they are flattened and neutralised
  as names are, and they don't taint.

Member turns stay as D116 has them: restricted (no vault, no relaxed, no hiring, approvals or settings, no owner-only
tools), and their relays count as the member's text (C3).

## The one point the owner must confirm: what the agent tells a manager

D116 option B (owner, 2026-12-13): a member DM turn gets the agent's full D93 context, its owner DMs and home memory
included, so the member can ask the agent about them. The routes stop a manager reading other chats. The agent itself,
though, can tell a manager what it knows from them. With D125, one owner action ("reports to Mia") can give Mia that reach
for a whole subtree, not one agent at a time.

Proposed default: keep D116 option B, so a manager's DM is exactly a member DM. When the owner sets a person manager,
the confirm dialog names it:

> Mia will be able to DM N agents (this one and everyone under it). These agents know your chats with them; Mia can ask
> about them.

The other option, for the owner to choose: give a manager's DM turns the restricted context (no owner DMs, no home memory),
as a co-owner house already has it. This is safer, but the agents then know less in those chats. We need the owner's answer
before code. The design works either way: only the context switch differs.

## Contract (see `org-managers.ts`)

- `AgentOrg.managerPerson?: string`, plus the refusal code `bad_manager_person` (an `AgentRoomRefusal`).
- `PersonView.manages?`, owner's list only: `{ agents: string[], via: string[] }`. These are the managed agent ids, and the
  agents whose `managerPerson` is this person, so People can say "Manages 6 agents through Atlas, Bo".
- `GET /api/org` (approved member): `OrgBody { agents: ManagedAgentView[] }`. These are the caller's managed agents only;
  any other member gets an empty list, never a 404, so a manager and a non-manager look alike from outside.
  `ManagedAgentView` holds `id, name, role, team, manager` (an id inside the list or `""`), and nothing else.
- `POST /api/rooms/:id/agents` (approved member, CSRF) `{agentId}`: adds a managed agent to the room.
  - 201 on success.
  - 404 for a room the caller isn't granted, or an agent they don't manage. One answer for both, so the route can't be
    used to find which rooms or agents exist.
  - 409 `archived`, 409 `room_shared` (C4) and 403 `cannot_send`.
  - 403 `room_members_not_granted` (D125 row, 08cee766): the agent carries the owner's context, so a manager may add it only
    to a room whose every human reader may already DM that agent: the owners and co-owners, the agent's managers, and anyone
    with a D116 grant to it. A viewer in the room never may. The refusal lists, in `members`, everyone who would gain the
    agent, by the names the manager already sees in the room (never an email or id).
  - The add clears the room's trust (#87), as an external agent's add does: a manager's add is not the owner's choice.
- Routes go into `M1_ROUTES` with the code, not before. Until then, the member walk test (`audit-gaps.test.ts`) keeps
  every other route a 404.

## Audit

- `agent.manager_person`: `<agent id> -> <person id>` or `-> none`, on every set or clear (owner).
- `room.agent_added_by_manager`: `<room id> <agent id> (manager <person id>)`.
- `grant.manager_derived`: `<person id> +[agent ids] -[agent ids]`. It is written whenever an owner action changes what a
  manager reaches, with the ids gained and lost. The actions are: setting or clearing `managerPerson`, re-parenting an agent
  (`manager`), the D119 flag, a lay-off, a host conversion, and disabling, removing, setting back to pending or changing the
  role of the person. The grants themselves are never stored: the row records the change, and the chart decides access.
- `grant.manager_cleared`: when a manager is disabled, removed, set back to pending, made a viewer or a co-owner, every
  `managerPerson` naming them is cleared, one row per agent, the same as D116 grants ending. The agent then reports to the
  owner.

## When things change

- **Read fresh on every request** (as `viewerFor` is): moving an agent in the chart, laying one off, or clearing a manager
  changes what the manager can reach at once. A DM that is no longer reachable goes 404 and leaves the stream, the same as a
  D116 revoke. Its history stays for the owner.
- **Rooms:** an agent a manager added stays in the room after the manager loses it. Rooms are the owner's to tidy; the
  audit row says who added it.
- **Lay-off** removes the agent from every chain; its reports move to the owner, as today.

## Tests the code PR must carry

1. Setting `managerPerson`:
   - is owner only, and needs the two-step confirm: 409 `manager_confirm` with the exact list, then a save with that list;
     a list changed in between gets 409 again;
   - refuses each of: owner or co-owner, viewer, pending, disabled, unknown, HR, host and external agents, and both
     `manager` and `managerPerson` given at once;
   - is audited.
2. Derivation: P on A gives P the DMs of A and of A's whole subtree, and none outside it.
   - Moving B out of A's subtree hides B's DM at once (404, off the stream).
   - Q on B (under A, managed by P): B's subtree moves from P to Q, listed in `moves` and audited on both sides.
   - HR, host, external and `sharedRooms: false` agents in the subtree are never DM-able by P; their reports still are.
   - A disabled or pending manager reaches none, and each of those changes writes `grant.manager_derived` with the ids.
3. A manager's DM turn is restricted and tainted: the vault and owner-only tools are refused, and the per-member cap
   counts it.
4. `GET /api/org` lists exactly the managed agents. A non-manager member gets `{agents: []}`. No owner-only field is in
   it: no status or report, no profile instructions, sudo, provider or model, and no other member's data.
5. `POST /api/rooms/:id/agents`:
   - works for a managed agent and a granted `canSend` room;
   - gives the same 404 for an ungranted room and for an unmanaged agent;
   - gives 409 for archived and shared rooms, and 403 without `canSend`;
   - is audited.
6. Disabling or removing the manager, or changing their role, clears every `managerPerson` naming them, with audit rows.
7. Every owner-only agent route stays 404 for a manager (the member walk test, run as a manager).
8. Mutation checks: derivation that ignores the subtree, a missing `canSend` check, and context that ignores the owner's
   choice on the open point. Each must fail a test.

9. Manager profile edits:
   - only on managed agents (the same 404 otherwise), only the six fields (closed body), and audited with field names;
   - a manager-written instruction appears in an owner-only turn's prompt only inside the quoted data block, labelled,
     never in the system or profile frame;
   - that turn is tainted: `vault_get` and `remember` are refused;
   - after the owner saves the field ("Keep as mine"), the next owner turn is untainted and the text is back in the frame.
   - Mutation: dropping the taint, or putting member text in the frame, fails a test.
10. Manager hires:
    - `reportsTo` "me" or a managed agent only; an agent outside the chain gets 404;
    - provider, model, resources, web, browser, sudo and grants are refused in the body (closed), and the hire gets the
      owner's defaults;
    - the owner's `HIRE_CAPS` total and per-hour limits count it;
    - it is audited, and its profile text is member text (test 9 applies).

## Owners

- backend-dev: the server and contract, after QA approves this design.
- frontend-dev: the "Reports to" picker that takes people, the shared tree component with person nodes, People's
  "Manages", and the manager's org view.
- QA: reviews this design, then the code.
- commander: carries the owner's answer on the context point, and does the Mac hook run when `conversation-router.ts`
  changes (the context switch does).
