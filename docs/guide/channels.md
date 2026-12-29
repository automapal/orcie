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

The **tenant list** names the chat-app companies or workspaces this plugin may bring messages from. Add at least one entry before
you pair anything. A message from a tenant that isn't on the list is refused, even if its group would match a binding, so a plugin
bug can't bring in another company's chat.

### Add a binding

Choose **Add a binding** and fill in:

- **Room**: where the guests' lines go, for example #support-a.
- **Agent**: the one agent that answers. Only this agent wakes for the group's messages.
- **Grant**: **discuss** (ticked) or **execute**. See [What the agent may do](#what-the-agent-may-do).
- **Senders**: everyone in the group, or only senders you list.
- The binding's **secrets**, such as the bot's signing secret. Each binding keeps its own, so two employees' bots under one
  plugin never share a credential. The plugin never reads them.

Orcie then shows a **pairing code**, `orcie-` plus 8 characters, for example `orcie-7K2M-Q9XD`. It works once, for 10 minutes. For
a plugin with an address per bot, the page also shows the binding's **hook address**: paste it into the chat app's console as the
bot's event address.

### Say the code in the group

In the group, @-mention the bot with the code, usually `@bot orcie-7K2M-Q9XD` (the plugin's docs say the exact form). The binding
turns **on** and records the group. Nobody has to look up or type a group id. The code proves the bot is really in the group and
that someone there agreed.

If pairing fails, the page shows why:

- **bad code**: the code is wrong, already used, or more than 10 minutes old. Choose **Pair again** for a new one.
- **group bound**: this group is already bound under this channel. Revoke the old binding first.
- **pair locked**: five wrong codes in 10 minutes. Pairing on this plugin is locked for 10 minutes.

You can bind several groups to one room. Each guest line still shows its own group label. One group binds to one room only.

If the chat app can't take a pairing code, the plugin's docs say where to find the tenant and group, and you can enter them by
hand. Orcie treats that binding the same way.

## 2. What Orcie checks on each message

When someone in G1 @-mentions the bot, the chat app calls the plugin, and the plugin hands the message to Orcie. Orcie runs these
checks in order. The first one that fails refuses the message, nothing is posted, and the refusal is audited:

1. **The signature.** For a plugin with an address per bot, Orcie finds the binding from the address and checks the chat app's
   signature itself, with that binding's secret. An unknown or revoked address gets "not found" and the plugin never sees it. A
   message whose signature is wrong or more than 5 minutes old is refused as **unverified**, and one signed for another binding's
   bot as **wrong binding**. With one shared address, the plugin checks the signature itself, and the card says so.
2. **The tenant** must be on the tenant list (**wrong tenant**).
3. **The group** must have a binding that is on (**unbound group**, **revoked**). If the agent left the room, or the room or agent
   was deleted, the binding shows **broken** and refuses messages.
4. **The sender** must not be blocked, and must be listed if the binding takes only listed senders.
5. **Repeats.** Chat apps retry and sometimes send one message twice. A message Orcie has already posted is not posted again,
   even when two copies arrive at the same moment.
6. **Rate.** At most 30 messages a minute per binding and 6 a minute per sender.
7. **The text** must not be empty, too long, or hold a secret from the vault.

The tenant, group and sender come from the plugin. These checks make sure a message can only land where you bound that exact
group. They can't make a dishonest plugin honest: approving the plugin is that trust decision.

### The guest line

A message that passes shows in the room as, for example, **Lin (guest · Chat bridge · G1 sales)**. The guest badge is part of
Orcie's page, not of the text, so a sender who calls themselves "Ann (owner)" still shows as a guest. A message that isn't a reply
in the chat app starts a new thread. A reply there goes into the thread its first message started.

A guest is never a person in Orcie, even if their chat account is linked to one. A guest line can't answer an approval, can't
clear a turn's taint, and can't post as a member or as you. It wakes only the binding's agent: an @mention of another agent or
member inside the guest's text wakes nobody.

Room members see guest lines like any other line, in the room, in search and in exports. To stop one sender, open their line's
menu and choose **Block this sender in this group**.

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

- **discuss** (the default). The agent answers in text only. It gets no plugin or connector tools, and gated platform tools are
  refused, even in relaxed mode. Agents on your own machine run with their tools off. The agent is told "tools are off for
  questions from chat guests".
- **execute**. Only an owner sets it, with two-step, after the warning "Anyone in this group can try to make the agent use its
  tools here". The guest counts as a **member**: only tools you set to owners and members, with approval **never**, can run.
  Owner-only tools and tools that need approval stay refused. The turn stays tainted.

A member's own post in the same room, with no guest line in the turn, gets the agent's normal tools.

## 4. Revoke a binding

Choose **Revoke** on the binding (with two-step), or use the one-click kill on the room's binding badge. Within 5 seconds:

- the next message from the group is refused as **revoked**;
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
| Bindings | kept, shown "plugin disabled" | revoked | all revoked |
| Guest lines and answers in the room | kept | kept | kept, labelled "(channel removed)" |

## The audit

The Channels page shows the last 100 channel audit lines: pairings, messages delivered and refused (with the reason), repeats,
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
