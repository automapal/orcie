# #1601: plugins give the full agent experience, and uninstall removes all of it (design, proposed)

Author: automapal-orcie-be-4. Status: proposed. Nothing is built yet. This is step 1 of the #1601 work order. It covers the owner's
ask: once a plugin is installed, the agent experience should work end to end, and uninstalling removes everything the plugin added. It builds on [plugin-host.md](plugin-host.md)
(the manifest, the container, the protocol, `fetch`, secrets, audit, install, update and remove), [plugin-store.md](plugin-store.md)
(which only changes how a package is found, never how it is trusted), [plugins-settings-ui.md](plugins-settings-ui.md) §3 (the
approval card), and [agent-skills-mcp.md](agent-skills-mcp.md) §10.2 (per-tool `read`/`write` labels, `who` and `approval`).

Every rule here is generic. There is no vendor name, host or format in core. The example plugin below is a made-up `chat-bridge`
that connects some outside chat service. The real Feishu plugin lives in the pilot user's repo (plugin-host.md §9.6).

## 0. The loop this note makes possible

1. The owner installs `chat-bridge`. One approval card shows sign-in, notifications, the hook, **posting into #support**, and **two
   tools**, and lets the owner pick the agents that get the tools.
2. A user writes in the outside chat. The vendor calls the plugin's hook (plugin-host.md §4). The plugin calls `messages.post`, and
   the line appears in #support as a new thread, from "Chat bridge (plugin)" or from the linked member.
3. The agent in #support wakes the same way it would for a member's post, and its turn is tainted.
4. The agent calls `mcp__chat-bridge__send_reply`. That turn is tainted, so no approval can be used in it (`APPROVAL_TAINTED`). The
   call runs only because the owner ticked "Answer its own messages" on that tool, which lets it run without an approval but only
   as a reply to the thread the turn came from (§4.5). The server checks the tick, `who`, the origin thread and the rate, then sends `tool.call` to the
   plugin, which posts the answer back to the vendor with `fetch` under its own allowlist and secrets. The call is audited.
5. The owner removes the plugin. The tools are gone from every agent, the hook answers 404, the posting identity is retired, and
   the channel and sign-in are gone. The thread in #support stays.

## 1. Scope

- **In scope:** the `messages` port (§2, §3), the `tools` contribution (§2, §4), what Disable and Remove do to both (§5), the audit
  lines (§6), the approval card words (§7), and the delivery slices (§8).
- **Out of scope:** reading rooms. There is still no call that reads rooms, messages or people lists (plugin-host.md §4). Choice 1
  (§9) explains how agents answer without it. Also out of scope: files in posts, editing or deleting posts, UI contributions, and
  per-agent tool packages installed by an agent (#1440 layer 2). This note is the owner-installed, workspace-level part of it.

## 2. The manifest additions

```json
{
  "id": "chat-bridge",
  "ports": {
    "hooks": [{ "path": "events" }],
    "messages": [{ "id": "inbox", "label": "Chat messages", "as": ["self", "member"] }]
  },
  "tools": [
    { "name": "send_reply", "label": "write", "description": "Send a reply to the chat this thread came from.",
      "inputSchema": { "type": "object", "properties": { "text": { "type": "string", "maxLength": 4000 } }, "required": ["text"] } },
    { "name": "find_chat", "label": "read", "description": "Look up a chat by name.",
      "inputSchema": { "type": "object", "properties": { "q": { "type": "string" } }, "required": ["q"] } }
  ],
  "net": ["api.chat.example"],
  "people": ["link"]
}
```

| Field | Rule |
|---|---|
| `ports.messages[]` | At most 4 entries. `id` follows the `notify` id rule (plugin-host.md §2). `label` is 1–40 characters of plain text. `as` is a non-empty subset of `["self", "member"]`; `"member"` also needs `people: ["link"]`, or the manifest is refused. Each entry becomes one `rooms:write` grant on the card (§7). |
| `tools[]` | At most 16. `name` matches `CONNECTOR_TOOL` (`/^[A-Za-z0-9_-]{1,64}$/`) and is unique. The full name `mcp__<pluginId>__<name>` must fit `TOOL_NAME_MAX` (64), so a long id leaves a shorter name; the validator checks it at install. `label` is `read` or `write` and is required: a plugin can't leave it to a guess. `description` is 1–1024 characters of plain text. `inputSchema` is a JSON Schema whose top level is `{"type":"object"}`, 16 KB at most. |

A `register` for a `messages` entry or a tool that isn't granted is refused, as for every port (plugin-host.md §4). The SDK gains
`definePlugin({..., messages, tools})`: `messages` lists the entries, and `tools` maps each name to `{description, label,
inputSchema, run(input, call)}`. The SDK checks `input` against `inputSchema` before `run` is called, and answers `bad_input` otherwise.

## 3. The messages port (`rooms:write`)

### 3.1 Where a plugin may post: the owner chooses

The plugin never names a room. For each `messages` entry, the approval card asks the owner for **one target**:

- **a room:** each post without `thread` starts a new thread in that room, and a post with `thread` replies in one of the threads this
  install started there; or
- **one thread:** every post is a reply in that thread.

An entry with no target can't post (`no_target`). Unticking the entry is allowed. Changing the target later is an owner action in
Settings → Plugins, with two-step like every other plugin change (plugin-host.md §7), and is audited (§6). It needs no new card,
because the owner is choosing their own room. Rooms shared from a peer Orcie (`sharedFrom`) and DM rooms can't be targets in v1. A
target room that is deleted leaves the entry with no target, and the row in Settings says so.

### 3.2 The call

`messages.post {entry, text, as?, thread?, key?}` returns `{thread, seq}`.

- `entry` is the granted `messages` id. `text` is plain text, 1 to `MEMBER_TEXT_MAX` (8000) characters, checked with the same
  `parsePostBody` as a member's post, including `holdsVaultSecret`: a post that holds a saved vault secret is refused (`holds_secret`).
  There are no files in v1.
- `as` is `"self"` (the default) or a `personRef` (plugin-host.md §4); see §3.3.
- `thread` is a `threadRef` from an earlier answer. It is an opaque HMAC of the install id, the conversation id and the thread's first
  `seq`, so it is useless to another plugin or a later install. A ref this install didn't get, or for a thread outside the target, is
  refused (`bad_thread`).
- `key` (optional, 1–128 characters) makes the post idempotent for 24 hours: vendors retry webhooks, and a retried hook with the same
  `key` gets the first answer back instead of posting twice. Keys live in core, per install, at most 10 000 of them.

### 3.3 Who the post is from

- **`as: "self"`** posts as the plugin's own sender: id `plugin:<pluginId>:<installId prefix>`, shown as "*name* (plugin)". The name
  is the manifest's `name`, cut to 40 characters, as plain text, with core's "plugin" tag, so it can't pass for a person or an
  agent. The install id is in the sender id, so a later install of the same `id` never looks like the author of older posts.
- **`as: personRef`** posts as the linked member. It needs the entry's `as` to include `"member"`, the owner to have ticked "as
  linked members" for it, and the ref to map to a current person through this install (sign-in, "Link my account" or a hook link;
  otherwise `not_linked`). That person must be able to post in the target themselves, by the same check as
  `POST /api/conversations/:id/messages` (otherwise `not_member`). The line shows their name with "via *name*".

**A plugin post never carries owner authority**, whoever it is from. It is stored with `senderRole: "member"`, even for a linked
owner, plus a new field `viaPlugin: <pluginId>`. So it can't answer an approval, can't clear taint with an owner @mention (D91), and
never counts as trusted under request #87's rule for member lines: it is outside text, like a connector result. It is always stored
`tainted`.

### 3.4 What the post does in the room

It is a normal message from there on. It wakes agents by the same rules as a member's post in that room or thread, @mentions
included. Its taint and its `viaPlugin` mark reach the agent's turn (choice 7, §9). It shows in the room's activity, search and
export like any line.

### 3.5 Limits

- 30 posts a minute per plugin, 10 a minute per target thread, and 2000 a day per plugin. Over the limit the call answers
  `rate_limited` with `retryAfterMs`. The audit records the first refusal in each minute and the count at the end of it, so a looping
  plugin can't flood the audit.
- The same per-plugin crash and "failing" rules as plugin-host.md §3 apply. A plugin in "failing" posts nothing.
- A disabled plugin's posts never arrive, because its container is stopped.

## 4. The tools contribution

### 4.1 Granting: two separate choices

1. **On the approval card**, each tool is a checkbox, ticked by default like every grant, in core's words with the plugin's
   description quoted (§7). Approving makes the tool *available* in the workspace. It gives no agent the tool.
2. **The agents.** The card has an "Agents that get these tools" picker with no agent ticked by default. Later, Agent settings →
   Tools lists plugin tools next to connector tools, under the plugin's name, with the same per-tool `who` and `approval` controls as
   agent-skills-mcp.md §10.2. The defaults come from the tool's `label` through `defaultWho`: `read` is `owners_and_members` with
   approval `never`, and `write` is `owners` with approval `always`. With those defaults a `write` plugin tool can't run in a turn a
   plugin post started: that turn is tainted, and an approval is never used in a tainted turn. The only exception is the "Answer its
   own messages" tick, unticked by default, under the guards of §4.5.

Ticks are stored per agent, per plugin and per tool, in core, keyed by the plugin id and install id. A tick made under an earlier
install never applies to a new one.

### 4.2 The name the agent sees

A plugin tool is offered as `mcp__<pluginId>__<name>`, so it goes through the existing connector path: `ConnectorTools` in the turn,
`connectorName` parsing, and the same per-connector `/host-mcp/c/<server>` entry for host agents. The plugin id and the workspace
connector server names share one namespace. Installing a plugin whose id is a connector's name is refused (`id_taken`), and adding a
connector whose name is an installed plugin's id is refused the same way. `orcie` and `browser` stay reserved (`RESERVED_CONNECTORS`).

### 4.3 A call, step by step

The router treats a plugin tool like a connector tool (`connectorCall` in `conversation-router.ts`), with one more step:

1. **Offered and ticked.** The tool must be in this turn's offer and still ticked for this agent now; otherwise it is refused, "this
   tool is not turned on for this agent". Restricted turns get no plugin tools, as for connectors.
2. **`who` and `approval`.** As §10.2: the turn's triggers must be allowed, and a tool with `approval: always` asks the owner. Such an
   approval is never used in a tainted turn (`APPROVAL_TAINTED`). Triggers are counted as in §10.2, plus one rule: a post `as: "self"`
   counts as `plugin:<pluginId>`. For every other tool it counts as a member. When the only triggers are that plugin's own posts and
   the owner ticked "Answer its own messages" on the tool, the call skips `who` and `approval` and goes through the reply guards of §4.5
   instead. Any other trigger in the turn (a member, a linked member, another plugin) means the normal `who` and `approval` apply.
3. **Input.** The input must be a JSON object of at most `TOOL_LIMITS.maxArgBytes` (64 KB). A call whose input holds a saved vault
   secret is refused (`holds_secret`), so an agent can't hand a vault value to an outside service through a plugin.
4. **Taint.** `taintNow()` runs before the call, as for connectors: what a plugin tool returns is outside text, whatever it says.
   So after a plugin tool, the turn's `GATED` platform tools are refused unless relaxed mode is on (`guarded` in `taint-guard.ts`).
   A turn that was already tainted may still call plugin tools: the owner's tick, `who` and `approval` are the guard, as for connectors.
5. **Rate.** `CONNECTOR_RATE` (20 a minute) per agent and plugin.
6. **The supervisor.** The host sends `tool.call {name, input, call: {agent, person?, thread?}}` to the plugin's current run.
   `agent` is an `agentRef`, an HMAC like `personRef`, so the plugin can tell its callers apart but can't join ids with another plugin.
   `person` is the trigger's `personRef` when exactly one person is behind the turn. `thread` is the `threadRef` when the turn runs in
   a thread this install started, or in the entry's chosen thread. That is how `send_reply` knows where to reply without the agent
   passing vendor ids. The call has a 30 s timeout. A stopped, failing or restarting plugin answers `stopped`.
7. **Inside the plugin**, the tool does its work with `fetch`, under the granted `net` hosts and secrets (plugin-host.md §5, §6). The
   agent never sees a secret, a host it wasn't told about, or the plugin's `kv`.
8. **The result** is `{text}`, at most 64 KB, or `{error: {code, message?}}` with a code in `[a-z0-9_]{1,32}`. Both go through the
   host's exact-copy secret redaction (plugin-host.md §6) and then the turn's vault redactor (`redactor.quiet`) before the model sees
   them.
9. **Audit** (§6): every call, refused or not. The audit has no input or output.

### 4.4 Updates that change tools

These follow plugin-host.md §7 and the connector rules in agent-skills-mcp.md §10.2:

- **A new tool, or a new `messages` entry, is a new grant.** The update is held until the owner approves it. A new tool reaches no
  agent until the owner ticks it.
- **A changed tool** (its `label`, `description` or `inputSchema`) keeps its ticks but holds them (`toolsToHold`, `LABEL_HELD_BY`)
  until the owner looks at it again, as a changed connector tool does.
- **A tool the new version dropped** loses its ticks on every agent (`toolsGone`).
- **A `messages` entry the new version dropped** loses its target. Its old posts stay.

### 4.5 Replying to outside text: the risk and its guards

**The risk.** Anyone who can write in the outside chat writes the agent's prompt. They can ask it to put workspace data into a
`send_reply`: its instructions, the thread, what it was told earlier in the turn, or files it can reach as a host agent. The data
leaves to someone the owner never let into the workspace. The tainted turn already blocks `recall`, `read_room`, `list_rooms` and the
other `GATED` tools, and the vault check (§4.3 step 3) blocks saved secrets. That still leaves what is in the turn, and with relaxed
mode or a host agent's shell, more. So "Answer its own messages" is a real widening, and these rules bound it:

1. **Only the origin thread.** The tick only applies when the turn runs in a thread this install started, or in the entry's chosen
   thread. Core then passes that `threadRef` as `call.thread`, and the plugin must reply only there; the SDK's `reply()` helper
   takes no destination. Without a `threadRef` the call is refused (`not_origin`). So the answer can only go back to the chat the
   question came from, never to another chat or person the injected text names.
2. **A tight rate.** At most 5 replies per thread in 10 minutes and 200 a day per plugin, on top of `CONNECTOR_RATE`. Over it the call
   is refused (`reply_limited`). This bounds how much one injected thread can pull out.
3. **Not in relaxed mode, not for host agents.** In a turn with relaxed mode on, or for an agent that runs on a host with files or a
   shell, the tick doesn't apply (`not_origin`) and the normal `who` and `approval` rules decide. Those agents can reach far more than
   the turn's own text.
4. **Each reply is audited** (§6) with its thread's conversation id, so the owner can see every answer that left.
5. **The safe default is off.** The tick is unticked on the card and in Agent settings, unlike other grants, and the card says what it
   risks (§7). Without it the agent still answers in #support, and a member can carry the answer out by hand.

The owner should give these tools to a support agent with little workspace context, not to an agent that holds private work.

## 5. Disable and remove

Disable is still the kill switch (plugin-host.md §7) and needs no two-step. Remove does everything Disable does, then deletes the rest.
The table is the checklist for the uninstall test (§8, slice 2).

| What | Disable | Remove |
|---|---|---|
| Container | stopped | stopped; the package is deleted |
| Tools on agents | out of every agent's offer from the next turn; a call in flight answers `stopped`; host agents' `/host-mcp/c/<id>` entry answers 404 | **every agent's ticks for this plugin are deleted**; no agent lists them in Agent settings, `GET` of an agent's tools, the turn offer or `/host-mcp` |
| Approvals pending for its tools | answered "denied: plugin disabled" | the same |
| Posting identity (`plugin:<id>:<install>`) | can't post, because the container is stopped | **retired:** its posts stay, shown as "*name* (plugin, removed)"; the sender id is never reused, because it holds the install id |
| `messages` targets, thread refs, idempotency keys | kept | deleted; thread refs die with the install id |
| Hook, sign-in and link routes | 404 | 404 |
| Notification channel | unregistered; members' choices kept | unregistered; choices dropped (`forgetChannel`) |
| Sign-in method | off the page; sessions from it revoked | the same; people links deleted |
| Secrets, `kv`, forget queue, install id | kept | deleted (plugin-host.md §7) |
| **History**: room lines it posted, linked members' lines "via" it, agents' replies, tool-call activity lines, audit | kept | **kept** |

Posts it made as a linked member stay that member's, with "via *name* (removed)". What an agent remembered from a plugin's post or
tool stays the agent's memory, as for any other source. Deleting a removed plugin's posts is a separate owner action (choice 8).

Enabling a disabled plugin again restores its ticks, targets and identity, because it is the same install. Installing again after
Remove starts from nothing: a new install id, no ticks, no targets, and a new card.

## 6. Audit lines

These are new lines in the plugin-host.md §7 table, with the same rules: ids, codes and counts only, and never text, input, output,
`personRef`, `agentRef` or `threadRef`.

| Kind | Detail |
|---|---|
| `plugin.message` | `<id> <entry> <conversationId> ok as self` or `… ok as <personId>`, or `<id> <entry> refused <code>` (`no_target`, `not_granted`, `not_linked`, `not_member`, `bad_thread`, `too_long`, `holds_secret`); a repeated `key` is `… duplicate` |
| `plugin.message.limited` | `<id> <entry> <count>`, once a minute while over the limit |
| `plugin.target` | `<id> <entry> <conversationId>` or `<id> <entry> none`, plus `by owner` or `by co-owner <person id>` |
| `plugin.tool.called` | `<id>.<tool> <agentId> <conversationId> ok <ms>`, `error <code>`, or `refused <reason>` (`not_ticked`, `who`, `approval_denied`, `holds_secret`, `rate_limited`, `not_origin`, `reply_limited`, `stopped`, `timeout`), plus `as reply` when the §4.5 tick let it run |
| `plugin.tool.ticked` | `<id>.<tool> <agentId> on` or `off`, plus who |
| `plugin.approved` | as now, plus `messages: inbox→<conversationId>; tools: 2; agents: 3` |
| `plugin.removed` | as now, plus the counts removed: `ticks <n> targets <n>` |

Settings → Plugins shows these in the plugin's last 100 lines, as now. A tool call also shows in the agent's own activity, like a
connector call (`toolLabel` shows it as `chat-bridge.send_reply`).

## 7. The approval card

These are new fieldsets on the card in plugins-settings-ui.md §3, in core's words, never the plugin's. Text from the plugin (labels,
tool descriptions) is quoted, shown as plain text and marked "as the plugin describes it".

| Grant | en | zh-CN |
|---|---|---|
| `messages` entry | Post *label* into a room you choose (a room or one thread picker, required while ticked) | 把“*label*”发到你选择的聊天室（选择聊天室或某个话题，勾选时必选） |
| … with `"member"` | Post as members who linked their account (otherwise as "*name* (plugin)") | 以已关联账号的成员身份发送（否则以“*name*（插件）”身份发送） |
| tool, `read` | Let agents you choose use *name* to read: "*description*" | 让你选择的智能体用 *name* 读取：“*description*” |
| tool, `write` | Let agents you choose use *name* to act or send: "*description*" | 让你选择的智能体用 *name* 执行或发送：“*description*” |
| agents picker | Agents that get these tools (none until you choose) | 获得这些工具的智能体（你选择之前没有） |
| own messages (unticked) | Answer its own messages without asking you, only in the thread each came from. Anyone in that chat can try to make the agent send them what it knows here. | 无需询问你即可回复它自己的消息，仅限消息所在的话题。该聊天中的任何人都可能试图让智能体把它在这里知道的内容发给他们。 |

The Remove confirm (plugins-settings-ui.md §5) gains one line that lists what goes, with counts from the server: "Removes *n* tools
from *m* agents, its posting in *room*, its sign-in and its notifications. Messages it posted stay." / "将从 *m* 个智能体移除 *n* 个工具，
并移除它在 *room* 的发帖、登录方式和通知。它发过的消息会保留。"

## 8. Delivery, in slices (the #1601 work order)

Tests come first in every slice. Under commander's hold, each slice runs only its own test files and the typecheck locally, and CI
runs the rest.

1. **Contract and SDK types**: `messages` and `tools` in the manifest schema and validator (§2), `messages.post` and `tool.call` in
   the protocol schemas, and the namespace refusal (§4.2).
2. **Server** (#1601 step 2): `messages.post` with targets, identity, limits and audit (§3); plugin tools through the connector path
   with ticks, `who`, `approval`, taint, redaction and audit (§4); update holds (§4.4); and Remove per §5. The uninstall test installs a
   plugin with every port, ticks its tools on two agents, posts, calls a tool, removes it, and then checks each row of the §5 table:
   no agent lists the tools, the hook answers 404, the channel and sign-in are gone, and the room history and audit are still there.
   It also checks that a plugin post never answers an approval or clears taint (§3.3), and the §4.5 guards: with the default (unticked)
   `send_reply` is refused in a plugin-started turn, with the tick it runs only with the origin `threadRef`, and it is refused
   outside the origin thread, over the reply rate, in relaxed mode, for host agents, and when a member also triggered the turn.
3. **SDK** (#1601 step 3): `definePlugin({messages, tools})`, `orcie.messages.post`, the test harness playing both new calls, and an
   example plugin in the official plugin repo that runs the §0 loop against a fake vendor hook.
4. **Web** (#1601 step 4): the §7 card rows and strings in en and zh-CN, the target picker, Agent settings → Tools listing plugin
   tools, the "(plugin)" and "via" marks on lines, and the Remove confirm counts.
5. **e2e** (#1601 step 5): install, the full §0 loop, uninstall, and a check that nothing in §5's Remove column is left.

## 9. Open choices, each with a recommendation

1. **How an agent's answer gets back to the outside service.** (a) The agent calls the plugin's own `write` tool (§4), with `thread`
   telling the plugin where to reply. (b) A new narrow read grant: the plugin receives the lines posted in threads it started.
   **Recommend (a) for v1.** It keeps "no call reads rooms" true (plugin-host.md §4). Each answer is an explicit, ticked, audited tool
   call that the owner controls per agent, and the agent decides what leaves the workspace. (b) can come later as its own grant,
   `rooms:read` limited to the plugin's own threads, if (a) turns out too clumsy in the pilot.
2. **Posting as a linked member, or only as the plugin.** **Recommend both, with `self` as the default and `member` only when the
   manifest asks and the owner ticks it**, never with owner authority (§3.3). Members read better as themselves, but a plugin must
   not be able to speak with the owner's voice.
3. **How wide the target is.** (a) one room or one thread per entry, chosen by the owner; (b) any room the plugin names; (c) several
   rooms per entry. **Recommend (a).** "The plugin posts where the owner chose" is the whole security story. If one room per
   entry is too few, a manifest can declare up to 4 entries.
4. **The tool namespace.** (a) share the connector namespace (`mcp__<pluginId>__<tool>`) and refuse collisions; (b) a new prefix
   such as `mcp__p-<id>__`. **Recommend (a).** It reuses `connectorName`, the offer, `/host-mcp` and the Agent settings list
   unchanged. (b) would break the 32-character server segment for long ids and add a second parser.
5. **Who gets the tools by default.** **Recommend no agent until the owner picks**, on the card or later. This is the same as the
   connector default, and it makes "install" and "give my agents power" two separate, visible choices.
6. **Can a plugin's own posts trigger its own `write` tools without an approval?** With the defaults the §0 loop can't run: the
   turn is tainted, `send_reply` is `write` so its approval is `always`, and an approval is never used in a tainted turn. Setting
   approval to `never` and `who` to `owners_and_members` would make it run, but would let any member's turn trigger it with no guard.
   **Recommend yes, but only for that plugin's own tools, only when the owner ticks "Answer its own messages" (unticked by default),
   and only under the §4.5 guards**: replies go only to the turn's own `threadRef`, 5 per thread per 10 minutes, never in relaxed mode
   or for host agents, and every reply is audited. This does widen things: anyone in the outside chat can try to prompt-inject the
   agent into sending workspace data back to them. The guards bound where it goes and how much; the owner bounds what the agent knows.
   If the pilot needs more than that, the answer is choice 1 (b), not a wider tick.
7. **Does a plugin post wake agents?** (a) like a member's post; (b) only with an @mention. **Recommend (a)**, because "the agent
   answers" is the e2e experience the owner asked for. The limits in §3.5, `CONNECTOR_RATE` and the agents' own daily usage limits
   bound the cost, and the owner can still pick a room whose agents wake only on @mention.
8. **History on uninstall.** (a) keep posts, replies and audit; (b) delete the plugin's posts too. **Recommend (a).** The owner asked
   that the *features* go away. Deleting conversation history is a different decision, and it would also remove the agents' replies'
   context. A later "Delete this plugin's posts" owner action can do (b) on purpose.
9. **The numbers.** **Recommend:** 30 posts a minute per plugin, 10 a minute per thread, 2000 a day, 16 tools, 4 `messages` entries,
   a 30 s tool timeout, 64 KB tool input and output, and 24 h idempotency keys. They are constants next to `PLUGIN_LIMITS`, so the
   pilot can tune them without a design change.

[automapal-orcie-be-4]
