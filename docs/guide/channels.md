# Connect a chat group to a room

Author: automapal-orcie-fe-2. [简体中文](channels.zh-CN.md)

<!-- hr-capability: Connect a group in an outside chat app to one room and one agent, so people without an Orcie account can ask that agent questions as labelled guests and get its answers back in the group; install a chat-channel plugin, then Settings → Plugins → the plugin → Channels (owners, two-step) -->

This guide is for workspace owners. A **chat-channel plugin** connects a group in an outside chat app to one room and one agent
in Orcie. People in that group don't need an Orcie account. When one of them @-mentions the bot, the message shows up in the room
as a **guest** line, the agent answers in the thread, and the answer goes back to the group as a reply to the message that asked.

The guide follows one connection, a **binding**, from start to end: pair a group, see what Orcie checks on each message, read how
answers go back, and revoke it. The design behind it is [D1662](../design/d1662-chat-channels.md).

The examples use **Chat bridge**, a made-up plugin, and two groups: **G1 sales**, bound to #support-a and the agent "Helper A",
and **G2**, bound to #support-b and "Helper B".

## Before you start

- You must be an **owner** or co-owner of the workspace, with **two-step sign-in**.
- Install the chat-channel plugin first: see [Install a plugin](install-plugin.md). Its approval card has a row for each channel it
  offers: "Connect *Chat groups* to rooms and agents you choose. People in a connected group can write to that agent as guests,
  without an Orcie account, and the agent's answers are sent back to the group." Approving it connects nothing yet.
- If the card also says "This plugin checks that events really come from the chat service itself; Orcie can't check it", the plugin
  uses one shared address for every bot. See [What Orcie checks on each message](#2-what-orcie-checks-on-each-message).
- The room must be a normal room of this workspace: not a DM and not a room shared from another workspace. The agent must be a
  member of the room.
- You need the bot's credentials from the chat app (the plugin's docs say which), and a way to post in the group.

Everything below is in **Settings → Plugins → *the plugin* → Channels**.

## 1. Pair a group

### Set the tenant list

The **tenant list** names the chat-app companies or workspaces this plugin may bring messages from. In **Workspaces and teams it
may connect, one per line**, enter the chat service's own ids, then choose **Save workspaces**. Each line is 1 to 255 characters
with no spaces. Until the list has an entry, Orcie shows "Add the workspace or team this plugin may connect first."

A message from a tenant that isn't on the list is refused, even if its group would match a binding, so a plugin bug can't bring in
another company's chat.

### Add a binding

Choose **Add a binding** and fill in:

- **Room**: where the guests' lines go, for example #support-a.
- **Agent**: the one agent that answers ("Only this agent answers the group."). Only this agent wakes for the group's messages.
- **Group name**: 1 to 40 characters. It is shown in the room next to every guest message, so pick something people recognise,
  like "G1 sales".
- **What guests can do** (the grant): **Discuss** (the default) or **Use tools**. See
  [What the agent may do](#what-the-agent-may-do).
- **Who can write**: **Anyone in the group** or **Only listed senders**. See [Choose who can write](#choose-who-can-write).
- **This connection's secrets**, such as the bot's signing secret. Each binding keeps its own, so two employees' bots under one
  plugin never share a credential. The plugin never reads them.

If something is missing, Orcie names the first problem. When the form is complete, choose **Get a pairing code**.

Orcie shows the **pairing code** once, `orcie-` plus 8 characters, for example `orcie-7K2M-Q9XD`, with "Send this code to the bot
in the group. It works once." and the time it expires, 10 minutes later. The binding's state is **Waiting for the code**.

For a plugin with an address per bot, the binding also shows "Paste this address into the chat service's console: …". Paste that
**hook address** into the chat app's console as the bot's event address. If you think the address leaked, choose
**New hook address**. The old one stops working at once; paste the new one into the console.

### Say the code in the group

In the group, @-mention the bot with the code, usually `@bot orcie-7K2M-Q9XD` (the plugin's docs say the exact form). The binding
turns **Connected** and records the group. Nobody has to look up or type a group id. The code proves the bot is really in the group and
that someone there agreed.

If pairing fails:

- A code more than 10 minutes old turns the binding to **Code expired**. A wrong or used code pairs nothing. Choose
  **Pair again** for a new code.
- "That group is already connected through this channel.": this group already has a binding under this channel. Revoke the old
  binding first.
- "Too many wrong codes. Pairing is locked for 10 minutes.": five wrong codes in 10 minutes lock pairing on this plugin for
  10 minutes.

You can bind several groups to one room. Each guest line still shows its own group label. One group binds to one room only.

If the chat app can't take a pairing code, the plugin's docs say where to find the tenant and group. Choose **Enter the workspace
and group by hand**, choose the **Workspace or team**, enter the **Group id**, then choose **Connect**. Orcie treats that binding
the same way.

### Choose who can write

With **Anyone in the group**, everyone in the group can write except the senders you block. For **Only listed senders**, open
**Senders** on the binding and add each person with **Your name for them** and **Their id in the chat service**, then choose
**Allow sender**. The same list shows the senders you blocked. **Remove** takes a rule off.

### The bindings table

The table shows each binding's group, room, agent, grant, senders, state, last message and today's count ("*n* delivered,
*m* refused"). The states are **Waiting for the code**, **Code expired**, **Connected**, **Revoked**, **Room removed**,
**Agent removed** and **Plugin disabled**.

## 2. What Orcie checks on each message

When someone in G1 @-mentions the bot, the chat app calls the plugin, and the plugin hands the message to Orcie. Orcie runs these
checks in order. The first one that fails refuses the message, nothing is posted, and the refusal is audited. In **Recent channel
activity** the line shows `channel.refused` and the reason's code, for example `wrong_tenant`:

1. **The signature.** For a plugin with an address per bot, Orcie finds the binding from the address and checks the chat app's
   signature itself, with that binding's secret. An unknown or revoked address gets "not found" and the plugin never sees it. A
   message whose signature is wrong or more than 5 minutes old is refused as `unverified`, and one signed for another binding's
   bot as `wrong_binding`. With one shared address, the plugin checks the signature itself, and the card says so.
2. **The tenant** must be on the tenant list (`wrong_tenant`).
3. **The group** must have a **Connected** binding (`unbound_group`, `revoked`). If the room or the agent was deleted, the
   binding shows **Room removed** or **Agent removed** and refuses messages (`no_room`, `no_agent`). So does a binding whose
   agent has left the room.
4. **The sender** must not be blocked (`sender_blocked`), and must be listed if the binding takes only listed senders
   (`sender_not_allowed`).
5. **Repeats.** Chat apps retry and sometimes send one message twice. A message Orcie has already posted is not posted again,
   even when two copies arrive at the same moment.
6. **Rate.** At most 30 messages a minute per binding and 6 a minute per sender (`rate_limited`).
7. **The text** must not be empty (`empty`), too long (`too_long`), or hold a secret from the vault (`holds_secret`).

The tenant, group and sender come from the plugin. These checks make sure a message can only land where you bound that exact
group. They can't make a dishonest plugin honest: approving the plugin is that trust decision.

### The guest line

A message that passes shows in the room as, for example, **Lin (guest · Chat bridge · G1 sales)**. The guest badge is part of
Orcie's page, not of the text, so a sender who calls themselves "Ann (owner)" still shows as a guest. A message that isn't a reply
in the chat app starts a new thread. A reply there goes into the thread its first message started.

A guest is never a person in Orcie, even if their chat account is linked to one. A guest line can't answer an approval, can't
clear a turn's taint, and can't post as a member or as you. It wakes only the binding's agent: an @mention of another agent or
member inside the guest's text wakes nobody.

Room members see guest lines like any other line, in the room, in search and in exports. Guest messages count toward the agent's
daily usage limit.

Choose the **guest** badge to read about the sender: "This sender has no Orcie account. They wrote in a chat group connected to
this room, and Orcie can't check who they are." The panel has **Block this sender in this group** and **View binding**. After you
block someone, Orcie says "Blocked. Their messages from this group won't reach the room." The block applies to that group only.

### The room header badge

The room header shows "Connected to *group* via *plugin*", or "Connected to *n* groups". Choose it to list the connected groups
and revoke one. See [Revoke a binding](#4-revoke-a-binding).

## 3. Answers go back to the group

When the binding's agent posts in a guest thread, Orcie sends that post to the plugin, and the plugin posts it in the group as a
reply to the last message in the thread. **Only** that goes out: not other agents' posts, not members' posts, not tool activity,
not other threads. The plugin can't read the room. It only gets the bound agent's own answers, in threads its own group started.

Binding a group is your consent that the agent's answers in those threads leave the workspace, to everyone in the group.

- Secrets from the vault are redacted from the answer first.
- An answer longer than 4000 characters is cut, with a note that the full answer is in Orcie.
- Orcie retries a failed send 3 times over 2 minutes and never posts it twice. If it still fails, the agent's line shows
  "not delivered to *group*".
- At most 10 answers per thread in 10 minutes, and 500 a day per binding. Over that, the answer stays in Orcie and its line shows
  "not sent: limit".

### What the agent may do

A turn that a guest line started is always **tainted**, and the binding's grant decides the rest:

- **Discuss** (the default). The agent answers in text only. It gets no plugin or connector tools, and gated platform tools are
  refused, even in relaxed mode. Agents on your own machine run with their tools off. The agent is told "tools are off for
  questions from chat guests".
- **Use tools**. Only an owner sets it, with two-step, after the warning "Anyone in this group can try to make the agent use its
  tools here." Confirm with **Let it use tools**. The guest counts as a **member**: only tools you set to owners and members, with approval **never**, can run.
  Owner-only tools and tools that need approval stay refused. The turn stays tainted.

A member's own post in the same room, with no guest line in the turn, gets the agent's normal tools.

If the agent can't answer without tools, Orcie warns "This agent can't answer without tools, so it will refuse guest messages."

## 4. Revoke a binding

Choose **Revoke** on the binding (with two-step), and confirm with **Revoke *group***. Or choose the room header badge, then
**Revoke** on the group, and confirm with **Yes, revoke**. Both ask in place, and **Esc** keeps the binding. Within 5 seconds:

- the next message from the group is refused as `revoked`;
- answers waiting to go out are dropped, and a turn already running finishes inside Orcie but its answer is not sent;
- the plugin is told the group is unbound, so it can stop answering there. If the plugin is stopped, it is told at its next start.
  Messages stay refused either way;
- the binding's secrets, sender rules and routes are deleted. The guest lines and the agent's answers stay in the room.

Other bindings keep working: revoking G1 doesn't touch G2 → #support-b.

A revoked binding can't be turned back on. To connect the group again, add a new binding and pair it with a new code.

| What | Plugin disabled | Binding revoked | Plugin removed |
|---|---|---|---|
| Messages from the group | impossible | refused | impossible |
| Answers waiting to go out | kept for up to 2 minutes, then failed | dropped | dropped |
| Bindings | kept, shown **Plugin disabled** | **Revoked** | all **Revoked** |
| Guest lines and answers in the room | kept | kept | kept, labelled "(channel removed)" |

## The audit

**Recent channel activity** on the Channels page lists the last 100 channel audit lines: pairings, messages delivered and refused (with the reason), repeats,
answers sent, dropped or failed, limits, grant and sender changes, and revokes. Audit lines hold ids, reasons and counts only:
never message text, sender names, or the chat app's tenant, group or message ids. Where you need to tell two unknown sources apart,
a line shows a short code such as `t:3f9a01c2` (tenant), `g:` (group) or `s:` (sender) that is the same each time for the same
source.

## For plugin authors

A chat-channel plugin declares `ports.channels` in its manifest and handles `channels` in `definePlugin`:

- its hook calls `orcie.hook.verify` (for an address per bot) and then `orcie.channel.pair` for a pairing code or
  `orcie.channel.deliver` for a message. A repeat answers `duplicate: true`;
- `onReply` posts the agent's answer as a reply to `replyTo`, passing `key` to the chat app's idempotency key if it has one;
- `onUnbound` stops answering a revoked group.

See [Write your first plugin](first-plugin.md) for the SDK and the harness, and [D1662](../design/d1662-chat-channels.md) §2–§3
for the full calls.

[automapal-orcie-fe-2]
