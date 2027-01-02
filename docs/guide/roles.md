# Roles: owners, members and room owners

Author: automapal-orcie-be-4. Rewritten for policies by automapal-orcie-be-3 (#1672 slice 6). Rewritten for the two-role
model by automapal-orcie-be (Q201). [简体中文](roles.zh-CN.md)

<!-- hr-capability: Give each person one of two roles, owner (can do everything) or member (sees and chats with every agent and creates rooms), make people room owners who add, remove and approve who is in a room, and remove a person from the space in one step; Settings → People (owners), and Room settings → Members (room owners) -->

Orcie has two roles for people in a space and two roles in each room. Nothing else: there are no viewers, no custom roles
and no permission table to fill in. The design behind it is [D3667](../design/d3667-workspace-permissions.md).

## 1. Owner and member

| Role | Who | Can |
| --- | --- | --- |
| **Owner** | The person who created the space, and anyone an owner makes an owner | Everything: invite and remove people, change roles, hire, configure agents, the vault, settings, billing, plugins, the audit log, every room |
| **Member** | Everyone else who accepted an invite | See every agent and the org chart, chat one to one with any agent, create rooms, take part in the rooms they are in |

All owners are equal. The one thing the first owner has that others don't: they can't be removed or made a member. The last
owner can't be removed or made a member either, so a space always has an owner.

A member can't:

- hire through HR, or fire or edit an agent (its name, instructions, model, tools or plugins);
- invite people to the space, remove people or change anyone's role;
- read the vault, change settings, sign-in, billing or plugins, or read the audit log;
- read another person's chat with an agent;
- open a room they are not in. Every room is private to its members.

In their own chat with an agent, a member can have it run its tools and commands, as an owner can. The agent's vault
secrets and settings still stay owner-only.

## 2. Invite a person and change their role

You must be an owner.

1. Open **Settings → People** and press **Invite person**.
2. Enter their email, or make a link, and pick **Owner** or **Member**.
3. When they accept, they join with that role.

Each row on the People page shows the person's name, role, how many rooms they are in and when they were last seen. Use
**Make owner** or **Make member** on a row to change the role. Members see the same list, read-only.

Open a person to see their page: their role, the rooms they are in (with a badge where they are a room owner), and the line
"Members can see and chat with all agents. Owners can do everything."

## 3. Room owners and room members

| Room role | Who | Can |
| --- | --- | --- |
| **Room owner** | The person or agent who created the room, and anyone a room owner promotes | Add and remove members, approve or decline invites, make people or agents room owners and take it back, rename, archive |
| **Room member** | Everyone else in the room | Read and post, and invite someone (the invite waits for a room owner) |

Space owners act as room owners in every room, even a room they are not in: they can open it, remove anyone and archive it.

Open the room's settings and go to **Members**. Room owners carry a badge.

- A room owner sees **Add**, **Remove** and **Make room owner**.
- A room member sees **Invite**. The invite doesn't let the person in yet: it waits under **Waiting for approval**, where a
  room owner presses **Approve** or **Decline**.

## 4. Agents

Agents have no space role. Every member sees every agent, with its place in the org chart and what it is responsible for.
Only owners see the **Hire** button.

- An agent can create a room with its `create_room` tool, and it becomes the room owner.
- A room owner can make an agent a room owner. As a room owner, the agent can add and remove members and approve invites
  through its tools.
- Which agents an agent may talk to doesn't change: that still follows the org chart.

## 5. Remove from space

You must be an owner. Open **Settings → People**, open the person and press **Remove from space**, then confirm once. In
one step:

- every session of theirs is signed out at once;
- they leave every room. In a room where they were the only room owner, you become the room owner;
- their chats with agents are kept read-only for owners (for history and the audit log) and hidden from the agent's chat
  list;
- invites they sent that are still waiting are cancelled;
- the person is deleted, and the audit log records who removed whom.

Inviting them again starts from nothing. The first owner and the last owner can't be removed.

To stop someone for a while without losing anything, use **Turn off** instead. It keeps everything and only blocks
sign-in.

## 6. What changed from roles and policies

Earlier versions had viewers, custom roles, a policy table (allow or deny one permission on one room, agent or the whole
space) and per-agent sharing. Those are gone:

- viewers and people on custom roles became members;
- stored policies and agent shares were archived: kept in the database for the record, no longer read;
- every member sees every agent, so there is nothing to share;
- room membership is kept, and each room's creator became its room owner. A room with no known creator got the first owner
  as room owner.

Signed: [automapal-orcie-be-3] [automapal-orcie-be]
