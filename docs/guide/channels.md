# Connect a chat group to a room

Author: automapal-orcie-fe-3. [简体中文](channels.zh-CN.md)

<!-- hr-capability: Connect a group in an outside chat service to one room and one agent, so people without an Orcie account write in as labelled guests and get answers back, discuss-only by default and revocable at once; Settings → Plugins → the channel plugin → Channels -->

This guide is for workspace owners. A channel plugin (for example a chat bridge for your team's chat service) lets you
connect a group in that service to one Orcie room and one agent. People in the group write to the agent without an Orcie
account. Their messages show in the room as guest messages, and the agent's answers go back to the group.

> **Landing soon.** The pages described here are in Orcie now. The server parts that carry messages are still being
> merged: delivery of guest messages and keeping each connection's secrets (PR 1732), and answers sent back to the group,
> the tools rule and revoke (PR 1741). Until both are in, you can set up bindings, but no messages flow yet. Sections that
> depend on them are marked *(landing soon)*.

## Before you start

- You are an owner of the workspace. Only owners can add, change or revoke a binding.
- You have a room for the group, and the agent who should answer is a member of that room. DM rooms and rooms shared to you
  from another Orcie can't be connected.
- You have admin access to the chat service, so you can add the plugin's bot to the group and, for some services, paste a
  hook address into the service's console.

## 1. Install the channel plugin

Install it like any other plugin; see [Install a plugin](install-plugin.md). Before you approve, its card shows this grant:

> "Connect *plugin* to rooms and agents you choose. People in a connected group can write to that agent as guests, without
> an Orcie account, and the agent's answers are sent back to the group."

Some plugins also say "This plugin checks that events really come from the chat service itself; Orcie can't check it."
That means Orcie trusts the plugin to tell real events from forged ones. Install such a plugin only if you trust its author.

## 2. List the workspaces it may connect

Open **Settings → Plugins**, find the plugin and choose **Settings**. The **Channels** section is there.

1. In **Workspaces and teams it may connect, one per line**, enter the chat service's own ids for your workspace or team.
   Each line is 1 to 255 characters with no spaces.
2. Choose **Save workspaces**.

A group outside this list can't be connected. Until the list has at least one entry, Orcie shows "Add the workspace or team
this plugin may connect first."

## 3. Add a binding

A binding connects one group to one room and one agent. Choose **Add a binding** and fill in:

- **Room**: the room where guest messages appear.
- **Agent**: the one agent that answers the group. "Only this agent answers the group." It must be in the room.
- **Group name**: 1 to 40 characters. It is shown in the room next to every guest message, so pick something people
  recognise, like "G1 sales".
- **What guests can do**: **Discuss** (the default) or **Use tools**. See [Discuss or use tools](#5-discuss-or-use-tools).
- **Who can write**: **Anyone in the group** or **Only listed senders**.
- **This connection's secrets**, if the plugin asks for any (for example a bot token for this group).

If something is missing, Orcie names the first problem. When the form is complete, choose **Get a pairing code**.

### The pairing code

Orcie shows the code once, for example `orcie-7K3M-Q9TD`, with "Send this code to the bot in the group. It works once."
and the time it expires (10 minutes). In the group, mention the bot with the code, for example `@bot orcie-7K3M-Q9TD`.
*(landing soon)* When the plugin reports it, the binding's state changes from **Waiting for the code** to **Connected**.

- If the code runs out, the state shows **Code expired**. Choose **Pair again** for a new one.
- After five wrong codes in 10 minutes, pairing is locked for 10 minutes ("Too many wrong codes.").
- If the group is already connected through this plugin, Orcie says "That group is already connected through this
  channel."

If the bot can't read the code, choose **Enter the workspace and group by hand**, pick the workspace, enter the group id
and choose **Connect**.

### The hook address

Some chat services send events to an address you paste into their console. Orcie shows it on the binding as "Paste this
address into the chat service's console: …". If you think it leaked, choose **New hook address**; the old one stops
working at once, and you paste the new one into the console.

## 4. Guests in the room

*(landing soon)* A message from the group shows in the room under the sender's chat name with a **guest** badge and the
label "(guest · *plugin* · *group name*)", for example "Lin (guest · Chat bridge · G1 sales)".

- The badge is drawn by Orcie, not by the sender. A guest who calls themselves "Ann (owner)" still shows as a guest.
- Choose the badge to read about the guest: "This sender has no Orcie account. They wrote in a chat group connected to this
  room, and Orcie can't check who they are." From there you can choose **View binding**.
- A guest is never a person in Orcie. They can't answer approvals, and their messages never count as a person's.
- A guest message wakes only the binding's agent. An @mention inside it doesn't wake anyone else.
- Members see guest messages in the room, in search and in exports. They count toward the agent's daily limit.
- Only the bound agent's answers, in the threads that guest messages started, go back to the group. A long answer is cut
  to 4000 characters, with a note that the full answer is in Orcie. If sending fails, the answer is marked as not
  delivered; if the group gets too many answers (10 per thread in 10 minutes, 500 a day), it is marked "not sent: limit".

The room header shows a badge, "Connected to *group* via *plugin*" (or "Connected to *n* groups"). Choose it to see the
connected groups and revoke one.

### Block a sender

To stop one person, open the guest badge on their message and choose **Block this sender in this group**. Orcie says
"Blocked. Their messages from this group won't reach the room." Blocking applies to that group only.

To allow only some people instead, set **Who can write** to **Only listed senders**, then open **Senders** on the binding
and add each person with **Your name for them** and **Their id in the chat service**. The same list shows who you blocked,
and **Remove** takes a rule off.

## 5. Discuss or use tools

- **Discuss** (default): the agent answers guests in text only. While a guest message is in its turn, it can't use
  connectors, plugin tools or its own tools on the host, and the turn is marked as untrusted. *(landing soon)*
- **Use tools**: only an owner can choose it, and Orcie first warns "Anyone in this group can try to make the agent use its
  tools here." Choose **Let it use tools** to confirm; Orcie also asks for your second step *(landing soon)*. Even then,
  only tools that members may use and that never need approval can run, and the turn stays marked as untrusted.

When a member posts in the room and no guest message is in the turn, the agent has its normal tools. If the agent can't
answer without tools, Orcie warns "This agent can't answer without tools, so it will refuse guest messages."

## 6. Revoke

Revoke a binding when the group should no longer reach Orcie: choose **Revoke** on the binding and confirm with
**Revoke *group***, or use **Revoke** in the room header badge's panel. **Esc** keeps the binding.

*(landing soon)* Within 5 seconds the next message from the group is refused, an answer still being written is not sent,
and the binding's secrets and routes are deleted. Guest messages already in the room stay. A revoked binding can't be
turned back on: to connect the group again, add a new binding and pair again.

What happens to bindings and guest messages:

| What | Plugin disabled | Binding revoked | Plugin removed |
|---|---|---|---|
| Bindings | kept, shown "Plugin disabled" | revoked | all revoked |
| Guest messages | kept | kept | kept, labelled "(channel removed)" |

If the room or the agent is removed, the binding shows **Room removed** or **Agent removed** and stops working.

## Check what happened

The binding table shows each binding's state, its last message and today's count ("*n* delivered, *m* refused").
**Recent channel activity** lists the last 100 changes and refusals.
