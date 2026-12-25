# D153: scoped owners (design)

Author: [automapal-orcie-be]. Status: proposed (owner requests #1704 and #1707, relayed by the lead as #427 and #428, 2026-12-25). No code until
the lead approves. Extends D115 (co-owners) and reuses D125's derived-set pattern.

## What the owner asked

Today an invite makes someone owner of everything (D115), a member or a viewer. The owner wants a person to be owner of only
some agents (for example 3 of 10), or of one org group: an agent's subtree in the D126 chart.

## Data

- **Scope.** A co-owner gets an optional `ownerScope: { agents: string[]; orgNodes: string[]; vault: string[] }`.
  - `agents` are explicit agent ids.
  - `orgNodes` are agent ids that root a subtree, via `org.manager` as in D126. (`org.team` is free text, so it is not used.)
  - `vault` lists the vault entry ids the full owner lets this person hand out (see Rights).
  - No `ownerScope` means a full owner, so D115 is unchanged for every existing co-owner.
  - Stored on the person row as an `owner_scope` JSON column. A migration adds it as null.
- **The in-scope set is derived on every request and never stored**, like D125's `managedMap`. It is `agents` ∪ every
  active agent whose `manager` chain passes through an `orgNodes` id, the node itself included. So agents moved into or
  out of the group follow at once. HR, host agents (D114) and external agents are never in scope, even when listed or in
  the subtree, so they stay full-owner only. Archived agents drop out.
- **Invites.** `InviteGrants` (sqlite-invites.ts) gets `ownerScope?` and keeps `role: "owner"`.
  - `ownerScope` is valid only with `role: "owner"`. With any other role the answer is 400 `bad_grants`.
  - Ids must exist (400 `bad_scope`), and at least one of `agents` / `orgNodes` must be non-empty.
  - D115's rules still hold: only the first owner creates owner invites, an owner link is single-use, and 2FA enrolment comes
    before any owner route.
  - The People invite form, invite links (D113) and People edit all take the same picker. The D126 tree is used with a
    per-row checkbox for an agent and a "whole group" checkbox for a subtree.
- **People edit.** `PATCH /api/people/:id` takes `ownerScope`, first owner only (like making an owner). Setting it to null
  makes the person a full owner. Making a full owner scoped (or scoped from full) is the same first-owner action.

## What a scoped owner can do (in-scope agents only)

The rule: a scoped owner acts as owner on an agent route only when the route's agent is in scope. Everything else is
refused.

- **Owner DMs** with in-scope agents. D115's DM separation is unchanged: the scoped owner's DMs are hidden from other
  co-owners, and they never see other owners' DMs.
- **Agent settings:** profile, org (within the scope; see below), model and provider, pause and archive, and the D71/D152
  sudo switch.
- **Approvals** raised by in-scope agents: tool and permission approvals and agent access requests. Join requests from
  people stay with full owners.
- **Vault, in a limited way.** The scoped owner can grant and revoke, for in-scope agents only, the entries listed in
  `ownerScope.vault`. They never read a value, create, edit or delete an entry, or see entries outside the list. D73's
  `token_scope` check still applies to each grant.
- **Rooms whose agents are all in scope.** They can see, post in, create and archive them, and add or remove in-scope
  agents. Adding people to a room is people management, so it stays full-owner only. A room that also holds an
  out-of-scope agent can't be seen. Moving an agent out of scope hides that agent's rooms again on the next request.
- **Org within the scope.** A scoped owner may set `manager` only to an in-scope agent or to "" (reports to the owner). The
  agent stays in scope only if it is still covered. Moving the agent out of the group is refused 403 `out_of_scope`, so a
  scoped owner never shrinks their own reach by accident or grows it at all. Hiring into the scope is allowed only under a group: the
  new agent's `manager` must be in an `orgNodes` subtree, so the hire is in scope by derivation. A person whose scope is
  only explicit `agents` can't hire. See open point 2.

## The report-to person: what a member can do today vs. what they need (owner #1707, lead #428)

Agents can already report to a person (D125 `managerPerson`). After signing in, though, that person is a member and can
do very little. The member gate in server.ts (`memberOk`) lets them reach only these routes: the org chart, the event
stream, conversations and their messages and threads, search, file reads, posting, room agent adds, and the D125 manager
routes.

| What the report-to person needs | A member/manager today (D116, D125) | A scoped owner, for in-scope agents (D153) |
|---|---|---|
| DM the agent | Yes. A restricted, tainted member turn with a daily cap and the "the owner can read this chat" header. | Yes, as an owner. The turn is untainted and unrestricted, with no cap. The DM is hidden from other owners (D115). |
| See its work: its rooms and its DMs with other agents | Only rooms they are granted. No agent-pair chats and no owner DMs. | Every room whose agents are all in scope, and their agent-pair chats wherever an owner can see those today. Other owners' DMs stay hidden. |
| See its status and reports (D124) | No. That stays owner-only by the lead's ruling on D125. | Yes. |
| See its requests (access requests, asks for help) | No. Requests go to owners only. | Yes, for requests raised by in-scope agents. Owner notices for those agents go to the scoped owner too. |
| Approve its asks (tool and permission approvals, browser help, password requests) | No. | Yes. Password requests are approved only for the entries in `ownerScope.vault`. |
| Change its settings | Profile text only (`role`, `description`, `skills`, `startingMemory`, `instructions`, `team`), stored as tainted member text. | All agent settings: profile (owner text), provider and model, resources, web and browser, pause, restart and lay-off, and moves within the scope. |
| Sudo | No. | Yes, through the D152 switch. |
| Passwords and vault grants | No. | Only the listed entries (`ownerScope.vault`), granted to in-scope agents. |
| Hire | Into their own chain, at most 5, with web, sudo and grants off. | Into their group, as an owner hire. See open point 2. |
| Add agents to rooms | Only a managed agent, only to a granted room with `canSend`. Removal stays owner-only. | Add and remove in-scope agents in rooms whose agents are all in scope. Adding people stays with full owners. |

**Proposal:** a scoped owner gets everything in the right-hand column for in-scope agents, as set out in the next section.
D125's manager role stays as it is, as the lighter option for a member the owner trusts less: a tainted member turn, with
no approvals and no settings.

**Question for the lead (open point 5):** should being an agent's report-to person grant this scope automatically? I see
two options:
- **(a) Automatic.** Setting `managerPerson = P` on an agent makes P a scoped owner of that subtree. `orgNodes` would then be
  derived from the chart, with no separate scope to keep in line. The owner's "reports to" action would confer owner
  rights, owner-written text and untainted turns, so the D125 409 confirm must say that plainly, and P must enrol 2FA
  first.
- **(b) Separate.** The two stay apart. People edit offers "make them owner of the agents they manage", which copies the
  `managerPerson` subtrees into `orgNodes` once, through `scope_confirm`.

I lean to (b). Under D125, manager text is tainted on purpose. Under (a), one chart edit would silently turn a member into
an owner of the agents' full D93 context.

## What stays full-owner only

- People, invites and invite links, member grants, and D125's `managerPerson`.
- Server settings: Settings → general, providers sign-in and sign-out, relaxed mode (D102/D108), cloud, LAN, Tailscale,
  drain, updates and self-update, exports, listeners and fleet.
- Vault create, edit, delete and read, and granting any entry not listed in `ownerScope.vault`.
- HR, host agents, external agents and every out-of-scope agent: their DMs, settings, approvals and rooms.
- Usage across the whole install. The scoped owner sees usage for in-scope agents only.

## How it is enforced

- **One gate before the handlers**, next to D115's `FIRST_OWNER_ONLY` in server.ts. For a scoped owner a route is either:
  - an allowlisted scoped route (agent routes `:id`, conversation routes, approvals, the vault grant route), checked
    against the derived set, or
  - refused.
- **Out-of-scope or refused answers are 404 `not_found`** for agent and conversation ids, so a scoped owner can't probe what
  exists. A route that is full-owner only by kind answers 403 `full_owner_only`. Both are audited as `owner.refused`.
- **Lists filter rather than refuse.** The agent list, the org chart, conversations, search, the event stream and files show
  only in-scope agents and rooms. This is the same filter members get today (stream-filter.ts, `canSee`).
- **`role` stays "owner".** Every `role === "owner"` check (47 in server.ts, plus turns.ts, stream-filter.ts, lan-routes.ts)
  is reviewed. Each check either becomes `fullOwner(p)` or `ownsAgent(p, id)` / `ownsRoom(p, id)`. Tests cover every
  allowlisted route both in and out of scope, plus a sweep that asserts every other owner route refuses a scoped owner.
- **Turns.** A scoped owner's text counts as owner text (untainted) in in-scope agents' turns, the same as a co-owner's
  today. Owner notices go only to owners whose scope covers the agent, and full owners get all of them.

## Changes in reach

- **Confirm before widening, as D125 does.** Under D93 every agent carries the owner's full context, so each in-scope agent
  lets the scoped owner ask about what that agent knows. Setting or widening `ownerScope`, and any full-owner org change that
  moves an agent into someone's group, answers 409 `scope_confirm` first. That answer carries `gains` (person → agent ids)
  and `agents`. The second request repeats the change with `confirmAgents` set to exactly that list. Narrowing is not asked.
- **Audit.** Every change in a scoped owner's derived set is audited as `grant.scope_derived` with
  `+[gained] -[lost]`, from the same before/after diff `reconcileManagers` does.

## Open points for the lead

1. **Vault meaning.** I read "vault entries already granted to them" as a per-person list the full owner hands the scoped
   owner (`ownerScope.vault`). The alternative is "any entry already granted to at least one in-scope agent", which needs no
   new field but lets a scoped owner spread an entry across their agents without asking.
2. **Hires and moves.** May a scoped owner hire at all (proposed: yes, into their group only)? And is a move out of scope
   refused (proposed) rather than allowed with a confirm?
3. **2FA.** Scoped owners enrol an authenticator as D115 requires (proposed: yes, the same rule).
4. **Who sets scopes.** First owner only (proposed, matching D115's making of owners), or full co-owners too?
5. **Does report-to grant the scope automatically?** (owner #1707) Option (a) is automatic and option (b) is a separate,
   confirmed step. See the report-to section above. I lean to (b).

## Slices after approval

1. Data and enforcement: the column and migration, `InviteGrants.ownerScope`, the derived set, the gate, list filters and
   the route sweep test.
2. Confirm and audit (`scope_confirm`, `grant.scope_derived`).
3. Web: the scope picker in Invites, invite links and People edit (frontend agents, contract first).
