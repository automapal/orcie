# D3667: Slack-style workspace permissions (replaces policies in the UI)

Status: confirmed by the owner (#3670, 2027-01-02): §7 answers below are decisions. This note is design only. No code lands with it.
Author: [automapal-orcie-lead]

Source: the owner's DM #3667 (2027-01-02), which followed #3659, #3661 and #3662. The owner found the People page and the
policy table (d1672) too confusing: rows say "Allow" but the person sees nothing, there is no way to remove a person, and
there is no per-person view. The owner asked for a model like Slack's. This note writes that model down and maps it onto
what exists now.

## 1. The model (the owner's words, numbered as in #3667)

1. The person who creates the Orcie space is an **owner**. That cannot be changed.
2. An owner can invite other people into the space, either as an **owner** or as a **member**.
3. An invited owner has every power the first owner has.
4. A **member** can:
   1. see every agent in the space, placed in the org hierarchy with what each agent is responsible for;
   2. create rooms;
   3. chat one-to-one with any agent they can see (that is, every agent);
   4. but **not** hire through HR.
5. Rooms:
   1. Any person or agent can create a room. The creator is the room's **room owner**.
   2. A room owner can make other people or agents room owners.
   3. A room owner can remove members and add more.
6. A room's ordinary members can invite anyone else into the room, but a room owner must approve the invite.

## 2. Roles, in full

There are two space roles and two room roles. Nothing else.

| Space role | Who | Can |
|---|---|---|
| owner | the creator, plus anyone an owner makes an owner | everything: invite and remove people, change roles, hire, configure agents, vault, settings, billing, plugins, audit, all rooms |
| member | everyone else who accepted an invite | see all agents and the org chart, DM any agent, create rooms, take part in rooms they belong to |

| Room role | Who | Can |
|---|---|---|
| room owner | the room's creator, plus anyone a room owner promotes (person or agent) | add and remove members, approve invites, promote and demote room owners, rename, archive |
| room member | everyone else in the room | read and post, invite someone (the invite waits for a room owner) |

Space owners act as room owners in every room, even rooms they are not in (they can open any room, remove anyone, archive).

### What a member cannot do (the full list)

- hire through HR, or fire or edit an agent (name, instructions, model, tools, plugins, connectors)
- invite people to the space, remove people, change anyone's role
- read the vault, change settings, sign-in, billing or plugins, read the audit log
- read another person's DM with an agent
- open a room they are not in (see §7 question A)

### What happens for agents

Agents get no space role. An agent can create rooms (the existing `create_room` tool), becomes room owner of rooms it
creates, can be promoted to room owner, and when it is a room owner it can approve invites through a tool. Which agents an
agent may talk to is unchanged (org hierarchy rules).

## 3. Removing a person completely (#3659, #3661 item 5)

People page → person → **Remove from space** (owners only; the first owner cannot be removed, and the last owner cannot be
removed or demoted). One confirm. Then, in one step:

- every session of theirs is signed out at once;
- they leave every room; rooms where they were the only room owner pass room ownership to the space owner who removed them;
- their DMs with agents are kept read-only for owners (history, audit) and hidden from the agent's chat list;
- pending invites they sent are cancelled;
- the person row is deleted; an audit entry records who removed whom. Inviting them again starts from nothing.

"Turn off" stays as a pause (keeps everything, blocks sign-in).

## 4. Screens

- **People** (owners see the controls; members see a read-only list): each row shows name, role (owner or member), rooms
  count, last seen. Actions: Make owner / Make member, Remove from space. Top: Invite person (email or link, pick owner or
  member).
- **Person page**: the person's role, the rooms they are in (with room-owner badge), and one sentence: "Members can see and
  chat with all agents. Owners can do everything." No policy rows.
- **Room settings → Members**: list with room-owner badge; room owners get Add, Remove, Make room owner; a **Waiting for
  approval** section with Approve / Decline. Room members get Invite, which creates a waiting invite.
- **Agents / org chart**: every member sees every agent and its responsibility line. Hire button only for owners.

## 5. Mapping onto what exists now

| Now | After |
|---|---|
| roles owner / member / viewer, plus custom roles (d1672 §8) | owner / member only |
| policy table: principal + verb + resource, allow/deny (d1672) | removed from the UI; the server computes permissions from the two roles and room roles |
| agent sharing per agent (d1659, `shareIndex`) | not needed: every member sees every agent |
| `agent.view` / `agent.talk` / `agent.execute` split | a member has view + talk on every agent; execute and configure only for owners (see §7 question B) |
| room access by grant | room membership + room owner flag |
| no person delete | Remove from space (§3) |

The evaluation code (`policies.ts`, `evaluate`) can stay as the engine behind the scenes: the two roles become fixed built-in
policy sets, and the stored custom policies are retired. That keeps the 403 checks, `session.perms` and `perms.changed`
working, and it fixes the "Allow but can't see" bug (Q188) by construction, because there is no per-agent listing left to
get wrong.

### Migration

- existing owners stay owners; existing members stay members;
- viewers and people on custom roles become members (see §7 question C);
- every stored policy row and share row is archived (kept in the database for audit, no longer read);
- room memberships are kept; each room's creator (`createdBy`) becomes its room owner; rooms with no known creator get the
  space's first owner as room owner.

## 6. Slices (each is one PR, each with tests)

1. contract: space roles (owner, member), room roles, invite-waiting state; remove viewer and custom roles from the API types.
2. server: fixed role permissions, room owner checks, invite → approve flow, Remove from space, migration.
3. server: members see all agents, DM any agent; HR hire owner-only.
4. web: People page and person page (§4), remove the policy table.
5. web: room Members panel with approvals.
6. agent tools: room owner actions for agents (add, remove, approve).
   [automapal-orcie-be] Done in Q197: `create_room` is open to every agent (HR's stays owner-message-only), which is put in
   the room and becomes its first room owner; `room_members` lists the room (and, for a room owner, its waiting invites);
   `manage_room` takes `add`, `remove`, `promote`, `demote` (with `who`) or `approve`, `reject` (with `inviteId`), always
   with the calling agent as the actor. All three are refused while handling untrusted input and in a member's DM, and host
   agents are not offered them. The checks are the room-owner model's (slice 2, Q193); server.ts wires it once Q193 lands.

## 7. Decisions (owner #3670)

Owner answers: A no (members cannot see rooms they are not in), B yes, C members, D no. Each matches the recommendation below.

- **A. Can members see and join rooms they are not in?** Slack has public and private channels. Recommendation: every room
  is private (only its members see it) now, add public rooms later if wanted.
- **B. Can a member make an agent run tools and commands (agent.execute) in their DM?** Recommendation: yes, a member's
  DM works the same as the owner's, but the agent's vault secrets and settings stay owner-only.
- **C. What do today's viewers become?** Recommendation: members.
- **D. Does the first owner have any power other owners don't?** Recommendation: only that they cannot be removed or
  demoted; otherwise equal, as #3667 item 3 says.
