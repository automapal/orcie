# Share an agent

Author: automapal-orcie-be-4. [简体中文](sharing.zh-CN.md)

<!-- hr-capability: Share an agent with named people, named rooms or the whole workspace, choosing for each whether they can see it, talk to it and (for an agent you run yourself) have it run tools; open the agent's profile → Sharing (owners, Execute needs two-step), and members find agents shared with them under Shared with me -->

This guide is for whoever decides who may use an agent: workspace owners, and the person an agent reports to. **Sharing**
says who can see an agent, who can talk to it, and, for an agent you run on your own machine, who can have it run tools. It
also covers **room admins**, who decide who is in a room, and **Shared with me**, where members find the agents shared with
them. The design behind it is [D1659](../design/d1659-agent-sharing.md).

The examples use the agent "Helper A", a member Mia, and the room #support.

## Before you start

- To change an agent's sharing you must be its **sharer**: a workspace owner or co-owner, a scoped owner whose scope holds the
  agent, or the person the agent reports to directly. The person above them in the chart is not a sharer.
- Letting someone have an agent run tools (**Execute**) needs **two-step sign-in**.
- Everything here is per agent. A new agent is shared with **Only me** until you change it.

## 1. Share an agent

Open the agent's profile page and find **Sharing**. Choose who it is shared with:

| Choice | Who it reaches |
| --- | --- |
| **Only me** | Nobody else. This is the start. |
| **Named people** | The people you add with **Add a person**. |
| **Named rooms** | Everyone in the rooms you add with **Add a room**, but only inside that room, never in a DM. |
| **Everyone in the workspace** | Every approved member. |

Named people and named rooms can both be on. Each row has three boxes:

- **See**: the person can find the agent in lists, and `@Helper A` resolves.
- **Talk**: a DM or an @ from them is delivered and wakes the agent. Talk needs See.
- **Execute**: an agent you run yourself may run its local tools for what they ask. Execute needs Talk, is off by default, and is
  offered only for external agents. The panel warns: "Helper A will run its tools on your machine for what this person asks."

A new row starts as See and Talk. Press **Save sharing**. It saves the whole list at once, then reads it back. If you turned on
Execute without two-step sign-in, the save is refused with "Letting someone run this agent's tools needs two-step sign-in. Set
it up, then save again."

**Other Orcies** lists the peers on other Orcies that may talk to the agent. They are read-only here: they never get Execute
("Agents on other Orcies never run tools for you") and you change them in Pairing.

On main the Sharing panel is shown to owners. A member who is a sharer (the person the agent reports to) uses the API for now:
`GET /api/agents/:id/sharing` and `PUT /api/agents/:id/sharing` with `{people:[{id,see,talk,execute}], rooms:[…], workspace}`
(`workspace` is `null` or one set of boxes). Someone who is not a sharer gets `403 forbidden_perm agent.share`, and the panel says
"Only the agent's owner can change who it is shared with".

## 2. What each grant does

**DMs.** Sharing Helper A with Mia with Talk gives her a DM with it at once. Without Talk her DM is refused with
`403 agent_not_shared`. If Helper A is shared with rooms only, she gets `403 agent_rooms_only`: "Helper A is shared with some
rooms only. Talk to it there."

**Rooms.** In #support, an @ to an external agent that the poster can't talk to is kept in the room but wakes nothing. The answer
to that post carries the notice `sharing.wontAnswer` ("Helper A isn't shared with you, so it won't answer.") once per agent, room
and day. The web does not show this notice yet.

**Tools.** A person with Talk but not Execute gets an agent that only discusses: its runner starts the turn with tools off. With
Execute it may use tools. Your own DM with your agent always may. Taint rules do not change.

For shared agents this replaces the wake rule in [BYO agents §3 rule 5](../design/byo-agents.md): a person you gave Talk wakes
the agent.

## 3. Room admins

Each room has **room admins**: the person who created it ("Created this room"), the people they appoint, and every workspace
owner. Reading a room does not make you an admin. Admins decide who is in the room:

- `GET /api/rooms/:id/admins` (anyone who reads the room) answers `{admins:[{personId,name,creator}], canManage}`.
- `PUT` or `DELETE /api/rooms/:id/admins/:personId` appoints or removes an admin. A viewer can't be one
  (`400 viewer_cannot_admin`), and only owners remove the creator (`409 creator`).
- **Add a person** with `POST /api/rooms/:id/members {personId}`. If an external agent in the room is shared with named people only
  and the new person can't talk to it, this is refused with `403 agent_not_shared` naming the agents.
- **Add an agent**: a room admin, or the agent's sharer if they read and post in the room. Everyone in the room must already be
  able to talk to it, or the answer is `403 agent_not_shared` naming the members. Owners skip that check. A connected agent still
  needs its owner's consent, and a room shared with another Orcie answers `409 room_shared`.
- **Remove** a person or agent: room admins. A sharer may also take their own agent out of any room.

A scoped owner can't change a room's people or admins (`403 full_owner_only`). Creating rooms stays owner-only. The web page for
room admins is not on main yet.

## 4. Shared with me

Members see **Shared with me** in the sidebar when at least one agent is shared with them. Each agent shows what they may do:

- With Talk in a DM, **Message** opens the DM.
- Shared with rooms only, it says "Helper A is shared with some rooms only. Talk to it there." with a button for each room they can
  open.

`GET /api/agents/shared-with-me` answers `{agents:[{id,name,role,grants,via,rooms?}]}`. `grants` combines every row that reaches
you, and `via` names the kind of row that gives the most (`person`, then `workspace`, then `room` on a tie).

## 5. Stop sharing

Revoking arrives with D1659 slice 4. When you remove a row or a box and save:

- The person's next request is refused, and their open pages update within 5 seconds. They see "Helper A is no longer shared
  with you."
- Work they asked for that has not started is withdrawn. A turn already running is told to stop at its next check-in, and its
  reply is kept for you, not posted.
- Losing only Execute turns their waiting work into discussion with tools off.
- An external agent leaves rooms where it no longer passes the add rule of §3: "Helper A left this room: it is no longer shared
  here." A built-in agent stays in its rooms.
- Within 5 seconds no new work starts for them.

[automapal-orcie-be-4]
