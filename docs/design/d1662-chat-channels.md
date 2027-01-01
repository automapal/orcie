# D1662: chat-channel plugins (bindings, channel guests, checks, dedupe, replies back, revoke) (design, proposed)

Author: automapal-orcie-be-3. Status: proposed. Amended by #2035 (automapal-orcie-be, proposed). Design only; no code lands with this note. Issue #1662 (owner approved 2026-12-28:
"people without Orcie accounts may post into Orcie rooms as labelled channel guests, blocked from execute by default"). Parent #1440.

**Amended by §15 (#2035, owner #3512):** new bindings make a new room (kind `room`, with the chat marker) with any agents in it, and the text after the
app mention picks the agent. §3.1, §3.2, §6.3, §7.1 and choices 2 and 7 carry the change inline; §15 has the full rules.

**Shared app (#2038, proposed):** [d2038-google-chat-shared-app.md](d2038-google-chat-shared-app.md) adds a mode where one shared Chat app's
events reach a binding through the cloud (a cloud-signed push, `hook.verify` scheme `cloud`, `cloud.call` for replies). Every rule here still applies.

Builds on [plugin-agent-ports.md](plugin-agent-ports.md) (#1601: the `messages` port, `threadRef`, idempotency keys, plugin tools,
the §4.5 reply guards, Disable/Remove), [plugin-host.md](plugin-host.md) (manifest, container, protocol, `fetch`, secrets, `kv`,
hooks, audit, two-step), [d1632-signin-plugins.md](d1632-signin-plugins.md) §2 (tenant strings) and
[byo-agents.md](byo-agents.md) §9.6 (the `discuss` / `execute` grant).

Every rule here is generic. Core holds no vendor name, host, event shape or id format. The example is a made-up `chat-bridge`. The
Feishu adapter, its OAuth, its tenant checks, its bots and the mobile assistant live in the pilot user's own plugin repo.

## 0. The loop this note makes possible

1. The owner installs `chat-bridge`. Its card shows a **channel** grant, "Connect chat groups to rooms and agents you choose".
2. In Settings → Plugins → Chat bridge → Channels, the owner adds a **binding**: room #support-a, receiving agent "Helper A", grant
   `discuss`. Core shows a one-use pairing code. Employee A's bot is @-mentioned in group G1 with the code, and the binding records
   G1's tenant and group (§3.2). A second binding does the same for employee B: G2 → #support-b → "Helper B".
3. Someone in G1 with no Orcie account @-mentions the bot. The vendor calls the plugin's hook. The plugin checks the vendor's
   signature and calls `channel.deliver`. Core checks the tenant, group and sender against the binding (§4), drops a repeat (§5),
   and posts the line into #support-a as a **channel guest**: "Lin (guest · Chat bridge · G1 sales)". Only Helper A wakes (§6).
4. Helper A answers in the thread. The turn is tainted, and with `discuss` it has no tools that act (§8). Core sends the answer to
   the plugin with `channel.reply`. The plugin posts it into G1 as a reply to Lin's message (§7).
5. The owner clicks Revoke on G1's binding. The next G1 event is refused within 5 s, and an answer still in flight is not sent (§9).
   G2 → #support-b is untouched and never saw G1's traffic.

## 1. Scope

- **In scope:** the `channels` manifest entry (§2), bindings and pairing (§3), the delivery checks (§4), dedupe (§5), the guest
  identity and what a guest line does in the room (§6), replies back (§7), the execute boundary (§8), revoke and removal (§9), audit
  (§10), the card and management page (§11), slices (§12) and open choices (§13).
- **Out of scope:** files, images and cards in either direction (text only in v1), edits and recalls of vendor messages, reading
  room history from the plugin (plugin-host.md §4 still has no read call), DMs with the bot (only groups in v1, choice 9),
  and member-made bindings (choice 3).

## 2. The manifest addition

```json
{
  "id": "chat-bridge",
  "ports": {
    "hooks": [{ "path": "events" }],
    "channels": [{ "id": "groups", "label": "Chat groups", "hook": "events",
                   "secrets": [{ "name": "BOT_SECRET", "label": "Bot secret", "hosts": ["api.chat.example"] }] }]
  },
  "net": ["api.chat.example"]
}
```

| Field | Rule |
|---|---|
| `ports.channels[]` | At most 2 entries. `id` follows the `notify` id rule. `label` is 1–40 characters of plain text, checked by `PLUGIN_UNSAFE_TEXT`. Each entry is one grant on the card (§11). |
| `ports.channels[].hook` | Optional. The `path` of a `ports.hooks` entry. That hook is then mounted **per binding**, and core resolves the binding and checks the vendor's signature before the plugin acts on it (§3.4). A hook named here can't also be used install-wide. |
| `ports.channels[].secrets[]` | Optional, at most 4. The same shape and rules as top-level `secrets` (name, label, hosts in `net`), but the owner fills them **per binding**, so two employees' bots under one install keep two credentials (choice 4). |

The contract already uses "channel" for `notify` ids (`PLUGIN_CHANNEL_ID`, `pluginChannelId`). The code calls this port's types
`PluginChatChannel*` so the two can't be mixed up. The manifest key stays `channels`.

A `channels` entry counts as a port for `no_ports`. A `register {port: "channels", id}` that isn't in the manifest is refused,
as for every port. The SDK gains `definePlugin({..., channels})` with `onPair`, `onReply` and `onUnbound` handlers (§3, §7, §9).

## 3. Bindings

### 3.1 What a binding is

A binding is one core row that says: **events from this tenant and group, through this channel entry of this install, go into this
room, to this agent, under this grant.**

```
channel_bindings (workspace_id, binding_id, plugin_id, install_id, channel_id,
                  tenant, group_id, group_label, conversation_id, agent_id,
                  grant 'discuss'|'execute', senders 'all'|'listed', state 'pairing'|'on'|'revoked'|'broken',
                  created_by, created_at, revoked_at, revoked_by,
                  UNIQUE (workspace_id, install_id, channel_id, tenant, group_id) WHERE state IN ('pairing','on'))
channel_senders  (binding_id, sender_hash, rule 'allow'|'block', label, created_by, created_at)
```

- `binding_id` is 16 random bytes, hex, never reused. The plugin sees only a `bindingRef`, an HMAC of the install id and binding id
  (like `threadRef`), so a ref from one install or binding is useless anywhere else.
- `tenant` and `group_id` are opaque vendor strings, 1–255 printable ASCII (`[\x21-\x7e]`), as d1632 §2's tenant rule. Core
  compares them byte for byte and never parses them. They live only in this table: not in messages, not in the audit (§10).
- `group_label` is the owner's name for the group, 1–40 characters, shown in the source label. The plugin can suggest one at pairing
  (§3.2), but it is quoted plain text the owner can change.
- `conversation_id` is a normal room of the workspace. DM rooms and rooms shared from a peer (`sharedFrom`) can't be bound, as for
  #1601 targets. One group binds to one room. A room may hold several bindings (choice 2's note).
  **Amended (§15.1):** a binding made after #2035 has `mode 'room'`: `conversation_id` is NULL while `pairing` and is set to a room
  core **creates** at pairing, a room with the chat marker (kind `room`, choice 13); that room holds only this binding (`UNIQUE (conversation_id) WHERE mode = 'room'`).
  Bindings made before keep `mode 'agent'` and the text above.
- `agent_id` must be a member of that room. If the agent leaves the room or is deleted, or the room is deleted, the binding becomes
  `broken`: deliveries are refused (`no_agent` / `no_room`) and the page says so.
  **Amended (§15.2):** in `mode 'room'` it is the room's **default agent**, NULL while the room has no agent; an agent leaving never
  breaks the binding, only a deleted room does.
- Per-binding secrets (§2) are stored in the vault under the binding id. When the plugin handles an event or reply for a binding, the
  call carries its `bindingRef`, and `fetch` only expands that binding's `{{secret:NAME}}` slots during that call (§7.3). The
  plugin never reads them; a binding's signing secret is used by core through `hook.verify` (§3.4).

### 3.2 Making a binding: a pairing code (choice 2)

1. An owner (or co-owner) picks the plugin's channel entry, the room, the agent and the grant, and fills the binding's secrets.
   Core creates the row in `pairing` and shows a code: `orcie-` plus 8 characters of Crockford base32, one use, valid 10 minutes.
   **Amended (§15.1):** for a new binding the owner picks no room; they may tick agents to add, and the first ticked is the default.
2. Someone sends the code to the bot in the group (the plugin's docs say how; usually "@bot orcie-XXXX-XXXX").
3. The plugin calls `channel.pair {channel, code, tenant, group, groupLabel?}`. Core finds the `pairing` row by the code's hash,
   checks it is open, unexpired and for this install and channel, checks `tenant` against the install's tenant list (§4.1), spends
   the code, and turns the row `on` with that tenant and group. The plugin gets `{bindingRef}` and stores it in its `kv`.
   **Amended (§15.1):** in the same transaction core creates the `chat` room, named from `groupLabel`, and adds the ticked agents.
4. A wrong, spent or expired code answers `bad_code`. A group already bound under this channel answers `group_bound`. Both are
   audited. Five bad codes in 10 minutes on one install lock pairing for 10 minutes (`pair_locked`).

The code proves the bot is really in the group and that someone there agreed. Nobody types a vendor id. An owner can still enter
the tenant and group by hand as a fallback (the plugin's docs say where to find them), and core treats that exactly the same.

### 3.3 Who sends what

| Call | Direction | Shape |
|---|---|---|
| `channel.pair` | plugin → core | `{channel, code, tenant, group, groupLabel?}` → `{bindingRef}` |
| `channel.deliver` | plugin → core | `{channel, tenant, group, event, message, thread?, sender: {id, name}, text, mention, requestId?}` → `{seq, thread, duplicate?}` |
| `channel.reply` | core → plugin | `{bindingRef, group, replyTo, threadRef, text, key}` → `{ok}` or `{error: {code}}` |
| `channel.unbound` | core → plugin | `{bindingRef}` → `{ok}` |
| `hook.verify` | plugin → core | `{requestId, scheme, slot}` → `{ok: true}` or `{ok: false, code}` (§3.4) |
| `hook.request` | core → plugin | `{path, bindingRef, requestId, headers, body}` → `{status, body?}` (§3.4) |
| `oauth.token` | plugin → core | `{slot, scope}` → `{accessToken, expiresAt}` or `{error: {code}}` (§14.3) |

`channel.deliver` also takes `requestId` for a hook-backed binding (§3.4).

`event`, `message`, `thread` and `sender.id` are opaque vendor strings with the same character rule as `group`, at most 128
characters. `sender.name` is 1–40 characters of plain text (`PLUGIN_UNSAFE_TEXT`). `text` follows #1601 §3.2: 1–`MEMBER_TEXT_MAX`,
`parsePostBody`, and `holdsVaultSecret` refuses with `holds_secret`. `mention` says whether the bot was @-mentioned (choice 6).

### 3.4 Incoming hooks: which binding, and the signature

plugin-host.md §4 leaves the vendor's signature to the plugin, and §6 keeps raw secrets out of the plugin. A per-binding signing
secret needs both, so for a channel entry with a `hook` (§2) core finds the binding first and checks the signature itself.

- **A hook address per binding.** The hook is mounted as `POST /plugins/<id>/hook/<path>/<hookKey>`. `hookKey` is 22 characters of
  base64url (128 random bits), made with the `pairing` row (§3.2), so the pairing message itself can arrive on it; a hand-made
  binding gets it when it is created. A `pairing` binding's hook verifies and calls `channel.pair` like an `on` one, but
  `channel.deliver` on it answers `unbound_group` until it turns `on` [automapal-orcie-lead]. The binding page shows the full address for the owner to paste
  into the vendor's console, and "New hook address" replaces the key (the old one answers 404 at once). Core looks the key up before
  it wakes the plugin: an unknown key, or one for a `revoked` or `broken` binding, answers 404 and the plugin never sees the request.
  The host sends `hook.request {path, bindingRef, requestId, headers, body}`, so the plugin knows the binding before `deliver`.
  The key is stored as a hash, like the pairing code, and is never in the audit.
- **Core checks the signature.** The plugin calls `hook.verify {requestId, scheme, slot}`. The host runs the scheme on the raw body
  and headers it still holds for that request, with the value of `slot` from **that binding's** secrets, and answers `{ok: true}` or
  `{ok: false, code}` (`bad_signature`, `stale`, `no_header`, `no_secret`). The value never leaves the host. The schemes are a fixed
  list in core, so the host can't be used to compute an arbitrary HMAC over a secret:
  - `hmac-sha256` with `{header, encoding: "hex"|"base64", prefix?, timestampHeader?, signed: "body"|"timestamp.body"|"timestamp:body"}`;
    with a timestamp, it must be within 5 minutes of the host's clock (`stale`). The compare is constant-time.
  - `token`: a header, or a top-level JSON body field, equals the secret (constant-time).
  - `jwt-rs256` with `{header, prefix?}`: a token signed by the chat service, checked against keys and an issuer named in the
    manifest and an audience set on the binding (§14.2, #1795) [automapal-orcie-be-2].

  A new scheme ships with a core release and an SDK helper. `hook.verify` works only while its own `hook.request` is open or within
  the 60 s below, at most 4 times per request; otherwise it answers `no_request`. A failed check writes
  `plugin.hook <pluginId> <path> <bindingId> 401 <code>`.
- **Core holds the plugin to it.** A `channel.deliver` for a hook-backed binding must carry the `requestId`. Core refuses it with
  `unverified` unless that request's `hook.verify` returned `ok`, and with `wrong_binding` when its tenant and group don't match the
  hook's binding. A `requestId` stays usable for 60 seconds after the hook call, so the plugin can answer the vendor at once and
  deliver after, and it can carry at most one event (a second `deliver` with it is `unverified`). A `channel.deliver` without
  `requestId` for such a binding is `unverified`.
- **One address for all bots.** Some vendors post every bot's events to a single URL. A channel entry without `hook` keeps the
  install-wide hook of plugin-host.md §4: the plugin checks the signature itself, `hook.verify` there accepts only install-level
  slots (top-level `secrets`), and deliveries need no `requestId`. Then the §4 checks are the only lock, and the card says so (§11).
  **Recommend:** `hook` for every vendor that allows an address per bot.

## 4. Checks on every delivery

`channel.deliver` runs these in order. The first one that fails decides the code. Nothing is posted, and the refusal is audited (§10).

1. **The plugin and entry.** The install is enabled and running, and the channel entry was granted (`not_granted`).
   For a hook-backed binding, a verified `requestId` for this binding (`unverified`, `wrong_binding`; §3.4). This runs after step 3
   has found the binding.
2. **Tenant.** The install has an owner-set **tenant list** (Settings → Plugins → Channels, at least one entry before any binding can
   be paired). A `tenant` not on it answers `wrong_tenant`. This list is a second lock: a plugin bug that forwards another company's
   event can't reach a room, even if that company's group id happens to match.
3. **Group.** There must be an `on` binding for `(install, channel, tenant, group)`. None answers `unbound_group`, a `revoked`
   one `revoked`, a `broken` one `no_agent` or `no_room`.
4. **Sender.** `sender_hash = HMAC(serverKey, "channel-sender", binding_id, tenant, sender.id)`. A `block` row answers
   `sender_blocked`. With `senders: 'listed'`, a sender with no `allow` row answers `sender_not_allowed`. The owner blocks from a
   guest line's menu ("Block this sender in this group") or adds allows on the binding page. Core never stores `sender.id` itself.
5. **Dedupe** (§5). A repeat is not a refusal: it answers the first `{seq, thread}` with `duplicate: true`.
6. **Rate.** 30 deliveries a minute per binding, 6 a minute per sender, 120 a minute per install, 3000 a day per install, over the
   #1601 post limits (which don't apply to channel lines). Over a limit: `rate_limited` with `retryAfterMs`, audited once a minute
   with a count, as `channel.limited` (§10).
7. **Text.** `too_long`, `holds_secret`, `empty`.

For a hook-backed binding (§3.4), core itself checked the vendor's signature with that binding's secret, so a delivery can only come
from a request the vendor signed for that group's bot. For an install-wide hook, core trusts the plugin to have checked the signature
(plugin-host.md §4). In both cases the tenant, group and sender values inside the event are the plugin's claim. These checks make sure that a claim, true or false, can only land where the owner bound that exact claim. They
can't make a dishonest plugin honest; the install approval is that trust decision.

## 5. Event dedupe

Vendors retry webhooks and sometimes send the same message under two event ids. Core dedupes on both:

```
channel_events (binding_id, kind 'event'|'message', key_hash, seq, thread_seq, created_at,
                PRIMARY KEY (binding_id, kind, key_hash))
```

- `key_hash` is a SHA-256 of the vendor string, so the table holds no vendor id.
- `event` keys are kept 24 hours, `message` keys 30 days (they also route follow-ups, §6.2). At most 100 000 rows per install. At
  the cap core **refuses** new deliveries with `events_full` (and `retryAfterMs` until the next sweep) instead of dropping old
  keys, because a dropped key would let a vendor retry through as a new line. Under the §4 limits (3000 a day per install) the
  table holds at most about 3000 event keys + 90 000 message keys, so the cap only trips if those limits are raised; raising them
  must raise the cap too. Rows leave only by age, in the sweep that runs with the #1601 key sweep.
- The insert and the post are **one SQLite transaction**: `INSERT OR IGNORE` both keys, and post only if both were new. If either
  existed, the transaction rolls back and the call answers the stored `{seq, thread, duplicate: true}`. Two deliveries racing in
  parallel produce one line (a test runs them with `Promise.all`).
- Duplicates are audited as `… duplicate`, at most one line per binding per minute plus a count.

## 6. Channel guests

### 6.1 Who a guest line is from

- The sender id is `guest:<binding_id>:<s>`, with no people row: the full 32 hex characters of `binding_id` and the first 32 hex
  characters (128 bits) of `sender_hash`. Ids are compared as whole strings; two bindings never share the first part, and two
  senders in one binding share the second only by a 128-bit collision. It is stable per binding and sender, so the
  owner can block one sender and the agent can tell two guests apart, but it means nothing in another binding or workspace.
- It is stored with `senderRole: "guest"`, `viaPlugin: <pluginId>` and `channel: {bindingId}`. It is always `tainted`.
- **The label is core's, never the plugin's:** "*sender name* (guest · *plugin name* · *group label*)". The guest badge is a fixed UI
  element, not text, so a sender named "Ann (owner)" still shows as a guest. The tooltip shows the channel entry label and the room's
  binding, with Block and "View binding".
- **A guest is never a person, even when the vendor account is linked to one** through sign-in or "Link my account". `channel.deliver`
  has no `as` field. So a channel can't impersonate a linked member or the owner (issue rule), and a guest line can't answer an
  approval, clear taint with an @mention (D91), or count as a member under request #87. A linked member who wants to speak as
  themselves does it in Orcie.

### 6.2 Where the line goes

- A message that isn't in a vendor thread starts a new Orcie thread in the bound room, with the binding's label on the root.
- A message with `thread` set goes into the Orcie thread whose root came from that vendor message (found by the `message` key of
  §5). If that root is gone or older than 30 days, it starts a new thread.
- The core keeps `channel_routes (binding_id, thread_seq, group_id, root_message_id, last_message_id)` so a reply can find its way
  back (§7). The vendor ids here are the only ones core keeps, and they go with the binding (§9).

### 6.3 What the line does in the room

- It wakes **only the binding's agent**, as if it @-mentioned that agent, and never any other agent in the room, whatever their
  wake rule (choice 7). An @mention inside the guest's text of another agent or a member doesn't wake or notify them. The issue's
  rule: guest messages only reach the bound room and agent.
- **Amended (§15.3), `mode 'room'`:** the name at the **start** of the text picks which one agent of the room wakes (`@Ann hi`,
  `Ann, hi`); no name wakes the default agent; an `@name` that isn't a wakeable agent of the room wakes nobody and core answers the
  group with the room's agent list. Still at most one agent per line, and every other @mention in the text wakes or notifies nobody.
- Members of the room see it like any line: in the room, in search and in export, with the guest label.
- It counts for the agent's daily usage limit. A guest line never starts a turn for a restricted agent or one without the room.

## 7. Replies back to the same group and message

### 7.1 What goes out (choice 1)

When the **binding's agent** posts in a thread that `channel_routes` maps to a binding, core sends that post to the plugin with
`channel.reply`. Nothing else goes out: not other agents' posts, not members' posts, not tool activity lines, not lines in other
threads. A member who wants to answer the group does it through the agent or outside Orcie (choice 1 has the later option).
**Amended (§15.4), `mode 'room'`:** any agent of the room, prefixed with its name (`Ann: …`).

The owner's binding is the consent for this. The card and the binding form say plainly that the agent's answers leave the
workspace to everyone in the group (§11).

### 7.2 The call

`channel.reply {bindingRef, group, replyTo, threadRef, text, key}`:

- `replyTo` is the thread's `last_message_id`, so the answer lands as a reply to the message that asked. The plugin may reply to
  the root instead if the vendor has no reply-to-reply. `threadRef` is the #1601 ref for the thread, for the plugin's own bookkeeping.
- `text` is the agent's post after the turn's vault redactor (`redactor.quiet`), cut to 4000 characters with "…" and a note that the
  full answer is in Orcie (no link: the guest has no account).
- `key` is `<seq>` of the agent's post, so a retried send can't post twice. Core retries on `stopped` or `timeout` 3 times over 2
  minutes with the same key, then marks it failed and puts a "not delivered to *group*" mark on the agent's line.

### 7.3 Guards

- **Revoke wins.** The binding must be `on` at the moment of the send (§9). A queued or retried reply for a revoked binding is
  dropped and audited `dropped revoked`.
- **Rate.** 10 replies per thread in 10 minutes and 500 a day per binding. Over it, the reply stays in Orcie and the line is marked
  "not sent: limit".
- **Secrets.** During `channel.reply` and during a binding's hook call (§3.4), `fetch` only expands the secrets of that binding, and
  `hook.verify` only reads that binding's slots. A call that names another binding's slot gets `secret_scope` and is audited. A plugin can still mix up
  its own state; core's promise is that it never hands binding A's lines or secrets to a call for binding B.
- **No new read.** The plugin still can't read rooms. It only gets the bound agent's own answers in threads that its own events
  started, which is narrower than #1601 choice 1 (b).

## 8. Execute is off by default

Each binding has a grant, the same two words as byo-agents.md §9.6:

- **`discuss` (the default).** A turn with a guest line among its triggers:
  - is tainted, so `GATED` platform tools are refused, and relaxed mode doesn't lift that for guest turns;
  - gets **no connector or plugin tools** in its offer, read or write, and no `use_approval` (an approval is never used in a tainted
    turn anyway);
  - for a host agent, runs with its tools off (`--allowedTools ""` for Claude Code, a read-only sandbox for Codex). An adapter with
    no no-tools form refuses guest turns, and the binding form says so when such an agent is picked;
  - can still answer in text, which §7 carries back.
- **`execute`.** Only an owner sets it, on the binding, with two-step and a warning. Then the turn's tools follow the normal
  agent-skills-mcp.md §10.2 rules, with the guest counted as a **member** trigger: `who: owners` tools stay refused, `approval:
  always` tools stay refused (tainted turn), and only tools the owner set to `owners_and_members` with approval `never` can run.
  The host agent runs with its tools on. Still tainted.

The router decides from the turn's triggers, not from the room: a member's own post in the same room, with no guest line in the turn,
gets the agent's normal tools. A turn with both a member and a guest trigger is a guest turn.

Refusals are audited as `plugin.tool.called … refused guest_discuss` or the connector equivalent, and the agent is told "tools are
off for questions from chat guests".

## 9. Revoke, disable and remove

**Revoke a binding** (owner, two-step, or the one-click kill on the room's binding badge for owners):

1. One transaction sets `state = 'revoked'`, `revoked_at`, `revoked_by`, and deletes that binding's undelivered reply queue.
2. `channel.deliver` reads the row on every call. There is **no cache** of bindings in v1; if one is added later, revoke must
   invalidate it in the same call. So the next delivery after the transaction commits is refused (`revoked`), well inside 5 s.
3. A turn already running finishes inside Orcie, but its answer is not sent (§7.3).
4. Core sends `channel.unbound {bindingRef}` so the plugin can stop acknowledging the group. If the plugin is stopped, it is queued
   like `person.forget` and sent at its next start. Delivery stays refused whether the plugin answers or not.
5. The per-binding secrets are deleted. `channel_events` and `channel_routes` for the binding are deleted. The guest lines stay.
6. Audited `channel.revoked <pluginId> <bindingId> by …`.

A revoked binding can't be turned back on. Binding the group again makes a new binding with a new id and a new pairing.

| What | Plugin disabled | Binding revoked | Plugin removed |
|---|---|---|---|
| Deliveries | impossible (container stopped) | refused `revoked` | impossible; hook 404 |
| Replies | queued up to 2 minutes, then failed | dropped | dropped |
| Bindings | kept, shown "plugin disabled" | `revoked` | **all revoked**, then deleted with the install |
| Tenant list, sender rules | kept | sender rules deleted | deleted |
| Per-binding secrets, `channel_events`, `channel_routes` | kept | deleted | deleted |
| Guest lines and agents' answers in the rooms | kept | kept | **kept**, labelled "(channel removed)" |

## 10. Audit lines

Same rules as plugin-host.md §7: ids, codes and counts only. **Never** text, sender names, vendor tenant, group, message, event or
sender ids, `bindingRef` or `threadRef`. Where the owner needs to tell two unknown sources apart, the line carries an 8-hex-character
prefix of an HMAC of the value (`t:` tenant, `g:` group, `s:` sender), keyed per workspace.

| Kind | Detail |
|---|---|
| `channel.delivered` | `<pluginId> <bindingId> <conversationId> <seq>` |
| `channel.refused` | `<pluginId> <bindingId or -> <code> [t:… g:… s:…]`; codes `not_granted`, `wrong_tenant`, `unbound_group`, `revoked`, `no_agent`, `no_room`, `sender_blocked`, `sender_not_allowed`, `unverified`, `wrong_binding`, `events_full`, `too_long`, `holds_secret`, `empty` |
| `channel.duplicate` | `<pluginId> <bindingId> <count>`, at most once a minute |
| `channel.limited` | `<pluginId> <bindingId or -> <count>`, once a minute while over |
| `channel.reply` | `<pluginId> <bindingId> <conversationId> <seq> ok`, `error <code>`, `limited`, `dropped revoked` or `failed` |
| `channel.paired` | `<pluginId> <bindingId> <conversationId> <agentId> <grant> t:… g:…`, or `refused bad_code` / `group_bound` / `pair_locked` |
| `channel.binding` | `<pluginId> <bindingId>` plus what changed (`grant execute`, `senders listed`, `agent <id>`, `broken no_agent`), plus who |
| `channel.sender` | `<pluginId> <bindingId> s:… block` or `allow` or `cleared`, plus who |
| `channel.revoked` | `<pluginId> <bindingId>` plus who, or `by plugin remove` |
| `channel.tenants` | `<pluginId> <count>` plus who |
| `plugin.oauth` | `<pluginId> <bindingId or -> <slot> <scope> ok` or `<code>` (§14.3), at most once a minute per (slot, scope) for `ok` |
| `plugin.keys` | `<pluginId> <jwks host> ok <count>` or `failed <code>`, when core fetches a key set (§14.2) |

## 11. The card and the management page

**Approval card** (plugins-settings-ui.md §3), in core's words:

| Grant | en | zh-CN |
|---|---|---|
| `channels` entry | Connect *label* to rooms and agents you choose. People in a connected group can write to that agent as guests, without an Orcie account, and the agent's answers are sent back to the group. | 把“*label*”连接到你选择的聊天室和智能体。已连接群里的人无需 Orcie 账号即可作为访客给该智能体发消息，智能体的回答会发回该群。 |

A channel entry without `hook` (§3.4) adds one line under the row: "This plugin checks that events really come from the chat
service itself; Orcie can't check it." / "此插件自行检查事件是否真的来自聊天服务，Orcie 无法检查。"
A channel entry with `jwt` and a plugin with `oauth` add the §14.4 lines.

Approving makes no binding. **Settings → Plugins → *plugin* → Channels** (owners and co-owners):

- the tenant list (§4.1);
- the bindings: group label, room, agent, grant, senders, state, last delivery, deliveries and refusals today, with Edit, Pair again
  (for a `pairing` row whose code expired) and Revoke;
- "Add a binding": room, agent, grant (`discuss` ticked; `execute` behind a warning: "Anyone in this group can try to make the agent
  use its tools here"), senders (all, or only listed), the binding's secrets, then the pairing code;
- the last 100 `channel.*` audit lines.

In the room, a badge in the header lists its bindings ("Connected to G1 sales via Chat bridge"), and guest lines carry the §6.1
label. Strings come in en and zh-CN.

## 12. Slices

Tests come first in every slice. Under a release hold each slice runs only its own tests and the typecheck locally.

1. **Contract and SDK types.** `ports.channels` in the manifest schema and validator (§2), the calls of §3.3 (with `hook.verify` and the
   `hook.request` fields of §3.4) in the protocol schemas, codes and limits next to `PLUGIN_AGENT_LIMITS`.
2. **Server: bindings and delivery.** The tables, pairing (§3.2), the §4 checks, dedupe in one transaction (§5), the guest post on the
   #1601 post path with `senderRole: "guest"` (§6), wake only the bound agent, audit (§10), the owner routes for bindings, tenants
   and senders. Tests: two bindings in one workspace never cross (acceptance 1); wrong tenant, unbound group and blocked sender are
   refused and audited (3); the same event twice, and the same message under two events, in parallel, make one line (4); a guest
   line never answers an approval, never clears taint, and never posts as a linked member; `hook.verify` (§3.4): a good signature
   delivers, a bad or stale one and a missing or reused `requestId` are `unverified`, binding A's request can't deliver to B
   (`wrong_binding`), an unknown or revoked hook key is 404 without waking the plugin, and no secret value reaches the plugin
   (canary); at the `channel_events` cap a new delivery is `events_full` and a retried event is still a duplicate.
3. **Server: replies, grant and revoke.** `channel.reply` with routes, retries, keys, limits and the secret scope (§7); the
   `discuss` / `execute` gate in the router and tool gate, host agents' tools off (§8; acceptance 6); revoke, disable and remove per
   the §9 table, with a test that a delivery right after revoke is refused and a reply in flight is dropped (5).
4. **SDK and example.** `definePlugin({channels})` with `onPair`, `onReply`, `onUnbound`; `orcie.channel.deliver`; the harness
   playing every §3.3 call and the §3.4 hook path; a generic example channel plugin in the official plugin repo against a fake vendor. No vendor code in main.
5. **Web.** The card row, the Channels page, the binding form and pairing code, the guest label and badge, Block sender, the room
   badge and revoke, the "not delivered" marks; en and zh-CN.
6. **e2e.** The §0 loop with the fake vendor: two bindings, a guest question answered in the same group thread, a refused wrong
   tenant, a duplicate event, revoke measured under 5 s, and `discuss` refusing a write tool while `execute` allows an
   `owners_and_members` one.

## 13. Open choices, each with a recommendation

1. **How answers get back.** (a) core sends the bound agent's posts in the guest thread (§7); (b) the agent calls the plugin's
   `send_reply` tool under #1601 §4.5. **Recommend (a).** The binding is already the owner's explicit, visible consent, the guest
   flow needs no tools at all (so `discuss` can be tools-off), and it is narrower than (b): only the bound agent, only its own
   threads. A later "Send to group" action could let a member answer through the channel too.
2. **How a group is bound.** (a) a one-use pairing code said in the group (§3.2), with hand entry as a fallback; (b) the owner types
   the vendor ids; (c) the plugin lists the bot's groups. **Recommend (a).** It proves the bot is in the group without anyone
   looking up ids, and (c) would give the plugin a say in what is offered. Several groups may bind to one room; each line still shows
   its own group label.
   **Amended (#2035):** still (a), but pairing now creates the group's own `chat` room (one group, one room) instead of binding an
   existing one (§15.1).
3. **Who makes bindings.** (a) owners and co-owners only in v1; (b) a member (the employee who built the bot) proposes, the owner
   approves. **Recommend (a) now, (b) as a follow-up** once #1672 policies give a `channels:bind` permission on a room, which fits
   the policy model better than a new role rule.
4. **Several bots, one plugin.** (a) one install, per-binding secrets (§2, §3.1); (b) one install per bot, which needs several
   installs of one plugin id. **Recommend (a).** Installs are workspace-level and one per id today, and (a) keeps two employees'
   credentials apart in core's vault.
5. **Linked senders.** (a) always a guest (§6.1); (b) post as the linked member when the vendor account is linked. **Recommend (a)**,
   as the issue requires. (b) would let a channel speak as a person on the plugin's word alone.
6. **Which group messages arrive.** (a) the plugin delivers only bot @mentions and follow-ups in threads those started;
   (b) every group message. **Recommend (a)** as the SDK default and the documented contract: it is what the pilot asked for, and it
   keeps a busy group's chatter out of the room. Core can't check it, so `mention` is recorded and the per-binding rate is the bound.
7. **Who wakes.** (a) only the bound agent; (b) the room's normal wake rules. **Recommend (a)**, per "only reach the bound room
   and agent".
   **Amended (#2035, owner #3512):** (c) the name after the app mention picks one agent of the group's `chat` room, else the default
   agent; an unknown name wakes nobody (§15.3). (a) stays for `mode 'agent'` bindings; (b) is still refused.
8. **What `execute` unlocks.** **Recommend:** the agent's normal tools with the guest counted as a member trigger, host tools on,
   still tainted (§8). Never owner-only tools, never approvals.
9. **DMs with the bot.** **Recommend out of v1.** A DM has no group to bind and the sender would need a per-person binding; it can
   come later as a binding whose group is the sender's DM.
10. **Retention and erasure.** **Recommend:** vendor ids only in `channel_routes` and `channel_events` (30 days at most), sender ids
    never stored, guest names kept in the lines like any message, and a later owner action "Forget this guest" that renames their
    lines to "guest" and deletes their sender rules.
11. **The numbers.** **Recommend:** 2 channel entries, 4 secrets per entry, 30 deliveries a minute per binding, 6 per sender, 120 per
    install, 3000 a day; 10 replies per thread per 10 minutes, 500 a day per binding; a 4000-character outbound cap; a 10-minute
    pairing code; 24 h event keys and 30-day message keys. They are constants next to `PLUGIN_AGENT_LIMITS`.

[automapal-orcie-be-3]

## 14. Addendum for #1795: `jwt-rs256` and `oauth.token`

[automapal-orcie-be-2] Some chat services sign each event with a short-lived token from their own key set instead of a shared
secret, and accept bot replies only with an access token got by signing in with a service key. A plugin can't do either safely
today: checking the token in the plugin means the plugin picks the keys (§3.4's install-wide hook), and signing in means the plugin
holds a long-lived private key, against plugin-host.md §6. #1795 adds two generic pieces to core. Nothing here names a vendor;
the example stays `chat-bridge`.

### 14.1 The manifest addition

```json
{
  "id": "chat-bridge",
  "ports": {
    "hooks": [{ "path": "events" }],
    "channels": [{ "id": "groups", "label": "Chat groups", "hook": "events",
                   "jwt": { "issuer": "https://issuer.chat.example", "jwksUrl": "https://keys.chat.example/jwks" },
                   "secrets": [{ "name": "BOT_AUD", "label": "Bot id", "audience": true },
                               { "name": "BOT_KEY", "label": "Bot service key", "key": "rs256" }] }]
  },
  "oauth": { "tokenUrl": "https://auth.chat.example/token", "scopes": ["chat.bot"] },
  "net": ["api.chat.example"]
}
```

| Field | Rule (SDK `validateManifest`, contract types in `plugins.ts`) |
|---|---|
| `ports.channels[].jwt` (`PluginChannelJwt`) | Optional; needs `hook` on the same entry (`jwt_without_hook`), must be an object with only `issuer` and `jwksUrl` (`not_object`, `unknown_field`). `issuer`: 1–255 printable ASCII `\x20-\x7e` (`issuerChars`), compared byte for byte; when it parses as a URL it must be `https:` (`issuer_invalid`). `jwksUrl`: at most 2048 printable characters, `https:`, no port, no userinfo, a non-empty host, no `{{` (`jwks_url_invalid`). Both are approved with the card (§14.4); the call can't change either. |
| `secrets[]` with `audience: true` (`PluginAudienceSlot`, `isPluginAudienceSlot`) | Allowed only in `ports.channels[].secrets` (a top-level slot with `audience` is `unknown_field`); `audience` must be exactly `true` (`audience_invalid`); no `hosts` (`hosts_with_audience`) and no `url` (`url_not_allowed`). The value is filled per binding: 1–255 printable ASCII `\x20-\x7e`, else `bad_params` (400); `""` clears it. It is not secret, but it lives with the binding's slots so it is scoped the same way. `bindingSecret` never returns it, and `fetch` refuses it as a placeholder (`secret_scope`). |
| `secrets[]` with `key: "rs256"` (`PluginKeySecretSlot`) | Allowed at the top level (install) or in a channel entry (binding); `key` must be exactly `"rs256"` (`key_invalid`); no `hosts` (`hosts_with_key`), no `url` (`url_with_key`); needs top-level `oauth` (`key_needs_oauth`). The value is a JSON object with only `clientId`, `privateKey` and `keyId?`: `clientId` 1–255 `\x20-\x7e`, `keyId` 1–255 `\x21-\x7e`, `privateKey` a `BEGIN PRIVATE KEY` (PKCS#8) PEM RSA key of 2048–4096 bits. Core parses it on save (`parseKey`) and refuses anything else with `bad_key` (400), on install slots and binding slots alike; `""` clears it. It is used only by `oauth.token`: `fetch` never fills it and `hook.verify` refuses it (`secret_scope`). Install key slots must be granted; channel key slots come with the granted channel. The `channelSecrets` limit counts audience and key slots. |
| `oauth` (`PluginOAuthDecl`) | Optional, one per plugin, an object with only `tokenUrl` and `scopes`. `tokenUrl`: stricter than `jwksUrl`: `https:`, no port, no userinfo, no fragment, no whitespace or unsafe text, no `{{secret:` or `%7B%7Bsecret:`, and the host must be a lowercase DNS name (no IP literal) written as parsed (`token_url_invalid`). `scopes`: 1–8 (`PLUGIN_OAUTH_LIMITS.scopes`) strings matching `PLUGIN_OAUTH_SCOPE` = `^[\x21-\x7e]{1,200}$` (printable ASCII, no spaces), no duplicates (`required` when empty, `too_many`, `scope_invalid`, `duplicate`). |

The `jwksUrl` and `tokenUrl` hosts don't go in `net`: core makes those requests, not the plugin. If the plugin also wants to `fetch`
them it must list them in `net` like any host. In an update (`isHeld`, plugin-host.md §7), an added or changed `jwt` counts as a new
grant (`chanJwtKey`), a channel slot's kind is part of its grant key (`key:rs256`, its hosts, or `audience`, `chanSecretKeys`), and
an added, changed or dropped `oauth` holds the update (JSON compare). A held update writes `held` in its `plugin.updated` audit.

### 14.2 `jwt-rs256`

`hook.verify {requestId, scheme: {type: "jwt-rs256", header, prefix?}, slot}`. The scheme is parsed first: `header` matches
`^[A-Za-z0-9-]{1,64}$`, `prefix` is at most 32 characters with no unsafe text, and no other key is present; otherwise the call fails
with the RPC error `bad_params`. On a per-binding hook the slot must be an audience slot exactly when the scheme is `jwt-rs256`, the
channel entry must have `jwt`, and a key slot is refused; on the install-wide hook `jwt-rs256` is always refused. Each refusal is
`secret_scope`. An empty audience value is `no_secret`. Every other §3.4 rule holds (an open request or the 60 s after it, at most 4
calls, the `requestId` gates `channel.deliver`). A failed verify is audited as `plugin.hook <id> <path> <binding|-> 401 <code>`.

Core checks, in order (`server/src/domain/plugin-jwks.ts`), and the first failure decides the code:

1. The header is present (`no_header`), starts with `prefix` when one is given, and the rest is at most 8192 bytes
   (`jwtTokenBytes`, counted after the prefix) and three base64url parts, the last possibly empty (otherwise `bad_signature`).
2. The token header is JSON, `alg` is exactly `RS256`, and `kid` is a string (otherwise `bad_signature`). `jku`, `x5u`, `jwk` and
   `x5c` are never read: keys come only from the manifest's `jwksUrl`.
3. The key set (below) is fetched when there is none or it has expired; an unknown `kid` triggers one more refetch. With no good set
   within 24 h of its fetch the answer is `no_keys`. A `kid` that is not in the set, or whose key is not usable (`kty: "RSA"`, `use`
   absent or `sig`, `alg` absent or `RS256`, a 2048–4096-bit modulus), is `bad_signature`; an unusable key does not refetch.
4. The RSA-SHA256 signature over the first two parts verifies, and is not empty (`bad_signature`). Claims that aren't a JSON
   object are `bad_signature`.
5. `exp` is a finite number, and `nbf` and `iat`, when present, are finite numbers; with 5 minutes of skew (`jwtSkewMs`), `exp`
   is not past, and `nbf` and `iat` are not in the future (`stale`).
6. `iss` equals the manifest's `issuer` exactly, and `aud` equals the binding's audience value or is an array containing it
   (`bad_signature`). So a token minted for one bot can't verify for another binding, even under the same install.

**The key set.** Core fetches `jwksUrl` itself (`server/src/adapters/plugin-jwks-fetch.ts`) with the plugin-host.md §5 guard: https,
no port (443), no userinfo, no IP-literal host, every resolved address public (the server's own refused too), `pinnedRequest`, no
redirect followed, `jwksTimeoutMs` (10 s) for the whole call, a 64 KB body cap (`jwksBytes`), `accept: application/json`, and no
plugin secret or header. Its failure reasons are `bad_url`, `not_https`, `userinfo`, `bad_port`, `unreachable`, `timeout`,
`private_address`, `redirect` (any 3xx) and `too_large`; any answer but exactly 200 is `status_<n>`, and a body without a `keys`
array is `bad_body`. It does not count toward the plugin's 60 fetches a minute. The set is cached per (install, `jwksUrl`) for its
`Cache-Control: max-age` (`/(?:^|[\s,])max-age\s*=\s*"?(\d{1,10})"?/i`), clamped to 5 minutes – 24 hours (`jwksMinMs`,
`jwksMaxMs`; `jwksDefaultMs` 1 hour when absent). Every refetch, for expiry or an unknown `kid`, good or failed, is at most once a
minute per set (`jwksRefetchMs`), and racing callers share one request, so a flood of made-up `kid`s costs one request a minute. If a
refetch fails, the last good set stays in use until 24 hours after it was fetched (`jwksStaleMs`). With no fetcher wired the answer
is `no_keys` (audit reason `unavailable`). Each fetch writes `plugin.keys <id> <host> ok <count>` or `plugin.keys <id> <host> failed
<reason>` (§10). Cached sets are dropped on plugin remove only.

Contract: `"jwt-rs256"` joins `PLUGIN_HOOK_VERIFY_SCHEMES`, `"no_keys"` joins `PLUGIN_HOOK_VERIFY_CODES`, the scheme union gains
`{type: "jwt-rs256"; header: string; prefix?: string}`, and `PLUGIN_CHAT_CHANNEL_LIMITS` gains `issuerChars` 255, `audienceChars`
255, `jwtTokenBytes` 8192, `jwksBytes` 65536, `jwtSkewMs` 5 min, `jwksMinMs` 5 min, `jwksMaxMs` 24 h, `jwksDefaultMs` 1 h,
`jwksRefetchMs` 60 s, `jwksStaleMs` 24 h and `jwksTimeoutMs` 10000.

### 14.3 `oauth.token`

`oauth.token {slot, scope}` → `{accessToken, expiresAt}` or `{error: {code}}` (`server/src/adapters/plugin-oauth.ts`). `slot` names
a `key` slot: the install's at any time, or a binding's only while the plugin is working for that binding (`bindingScope`, the same
scope `fetch` uses). Without the oauth adapter wired the call fails with `not_implemented`. In order:

1. Rate: 30 calls a minute per install (`perMinute`), counted before any other check, so cached answers and errors count too
   (`rate_limited`).
2. No `oauth` in the manifest, or a `scope` not in `oauth.scopes` byte for byte, is `bad_scope`. A `slot` that isn't a string, isn't
   a granted install key slot, and isn't a key slot of the in-scope binding's channel is `secret_scope` (install slots are checked
   first).
3. A cached token for (binding or `-`, slot, scope) is returned while it has more than 60 s (`marginMs`) left. Otherwise:
4. An empty slot, or a stored value `parseKey` no longer accepts, is `no_secret`.
5. Core builds an RFC 7523 assertion: header `{alg: "RS256", typ: "JWT", kid?: keyId}`, claims `{iss: clientId, sub: clientId,
   aud: tokenUrl, scope, iat: now, exp: now + 300 s (assertionSeconds), jti: 16 random bytes, base64url}`, and signs it.
6. Core POSTs `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=…` form-urlencoded with `accept: application/json`
   to `tokenUrl`, with the §14.2 guard (no IP-literal host, every resolved address public, pinned, no redirects, 10 s) and a 64 KB
   cap (`responseMaxBytes`). A refused URL or address, no answer, a timeout or a read error is `token_unreachable`; a non-2xx answer
   is `token_refused` (its status is in the audit, its body is not); an oversized or non-JSON body is `bad_response`, and so is a
   2xx without `access_token` of 1–4096 `\x21-\x7e` (`tokenChars`), `token_type` equal to `bearer` in any case, and a finite
   `expires_in` of 60–86400 s (`expiresInMin`, `expiresInMax`). Any other exception is `token_unreachable`.
7. Core caches the token and returns it with `expiresAt = now + expires_in × 1000` (ms since epoch).

Two calls racing for one key share one request. The cache is dropped for the whole plugin when an install slot is set or cleared,
and when the plugin is disabled or removed; for one binding when one of its slots is set or the binding is revoked (§9). An answer
still in flight at a drop goes to its callers but is not cached. Audit: `plugin.oauth <id> <binding|-> <slot> <scope> ok|<code>[
<status>]` (§10); a slot or scope the plugin made up is shown as `?` unless it is 1–200 `\x21-\x7e`. The `ok` line is written at
most once a minute per (binding, slot, scope), and `rate_limited` at most once a minute per install, with binding `-`. The
assertion, the token and the token endpoint's body are never logged. Every token handed out stays on the plugin's `fetch` redaction
list until it expires, even after a drop, so a granted host that echoes it gets `[secret]` back.

**What the plugin holds.** The private key never leaves the host. The access token does reach the plugin: it is short-lived,
limited to the approved scopes, and only sent where the plugin's `net` allows. That is the issue's shape; choice 12 below is a
stricter one. Plugins use it through the SDK helper, so the plugin code is the same either way.

Contract: `"oauth.token": [{slot, scope}, {accessToken, expiresAt} | {error: {code}}]` in the call table; `PLUGIN_OAUTH_CODES`
`bad_scope`, `secret_scope`, `no_secret`, `rate_limited`, `token_refused`, `token_unreachable`, `bad_response`; `PLUGIN_OAUTH_SCOPE`;
`PLUGIN_OAUTH_LIMITS` `{perMinute: 30, marginMs: 60000, responseMaxBytes: 65536, scopes: 8, scopeChars: 200, tokenChars: 4096,
assertionSeconds: 300, expiresInMin: 60, expiresInMax: 86400}`.

### 14.4 The card

| Grant | en | zh-CN |
|---|---|---|
| `jwt` on a channel entry | Orcie checks that events for *label* are signed by *issuer*, with keys from *jwks host*. | Orcie 会检查“*label*”的事件是否由 *issuer* 签名，密钥来自 *jwks host*。 |
| `oauth` | Orcie signs in to *token host* for this plugin with a service key you add, for: *scopes*. The plugin gets short-lived access, never the key. | Orcie 会用你添加的服务密钥替此插件登录 *token host*，范围：*scopes*。插件只获得短期访问权限，永远拿不到密钥。 |

The install card shows these two lines, the `oauth` line under its network grants; an audience slot shows its value in clear on the binding page. A `key` slot's form field says "Paste the service key file. Orcie keeps it and never gives it to the plugin." / "粘贴服务密钥文件。
Orcie 保管它，绝不交给插件。" An `audience` slot shows its value in clear on the binding page.

### 14.5 What this guards against

- **The plugin picking the keys or issuer.** Both come from the approved manifest; the call carries only a header name and prefix.
  Header-named keys (`jku`, `x5u`, `jwk`, `x5c`) are ignored.
- **Algorithm confusion.** Only `RS256`, and only RSA keys from the set; an RSA public key can't be used as an HMAC secret because
  no HMAC path reads the set.
- **One bot's token for another binding.** `aud` must hold that binding's own audience value.
- **A `kid` flood.** One refetch a minute per set, shared by racing callers, and cached sets serve every other request. A `kid`
  whose key is unusable answers `bad_signature` without a refetch.
- **SSRF through `jwksUrl` or `tokenUrl`.** The §5 guard, no IP-literal hosts, pinned addresses, no redirects, small caps; the
  manifest refuses a `tokenUrl` that isn't a lowercase DNS name.
- **Key or token leaks.** The key is only read by the signer; the token isn't logged, is redacted from `fetch` answers, and the
  canary test covers both.

### 14.6 Slices

Tests come first; each slice runs its own tests and the typecheck.

Both slices are on main: (b) in #1811, (c) in #1804, with the key-slot and `isHeld` tests and the per-binding `ok` throttle in
#1807.

- **(b) `jwt-rs256`.** Contract (scheme, `no_keys`, `jwt` and `audience` in the manifest schema and validator, the update hold);
  server verify and key-set cache; SDK helper `orcie.hook.verifyJwt({requestId, header, prefix?, slot})`; harness fake key set
  (`harness.jwks.sign(claims?, {kid?, alg?, header?})`, `rotate()`, `fail(on?)`, and the current `kid`). Tests: a good token delivers; `none`, `HS256` signed with the
  public key, a wrong `kid`, `iss` or `aud`, binding A's token on binding B, and an expired or future token are refused with the
  codes above; a `jku` pointing elsewhere is ignored; an unknown `kid` refetches once and then answers from cache; 100 made-up
  `kid`s in a minute make one refetch; an unreachable set is `no_keys`, and a stale good set is used until its 24 hours end; a
  private-address `jwksUrl` is refused.
- **(c) `oauth.token`.** Contract (call, codes, `key` slot, `oauth`, limits); server signer, cache, rate and audit; the binding page
  and card fields (en and zh-CN); SDK helpers `orcie.oauth.token({slot, scope})` and `orcie.oauth.bearer({slot, scope})`, which returns `Bearer <token>` and
  throws `PluginError(code)` on an error answer; harness `oauth` answer (default: a fixed test token for an hour) and `oauthCalls`; harness
  fake token endpoint that checks the assertion's signature, `aud`, `exp` and `scope`. Tests: an undeclared scope is `bad_scope`;
  a binding slot outside its scope is `secret_scope`; a second call within the lifetime hits the cache, and one 60 s before expiry
  mints again; two racing calls make one request; the 31st call in a minute is `rate_limited`; non-2xx, timeout and a bad body
  map to their codes; a bad key is refused at save; the key (canary) never reaches the plugin, the audit, `/api/*` or SSE; the
  token is absent from the audit and is redacted from an echoing `fetch`; revoking the binding drops its cached tokens.

### 14.7 Open choice

12. **What `oauth.token` hands the plugin.** (a) the access token itself, as #1795 has it (§14.3); (b) a placeholder
    `{{oauth:SLOT:scope}}` that `fetch` fills only for `net` hosts, like `{{secret:…}}`, so the plugin never holds the token either.
    **Recommend (a) for slice (c), (b) as a follow-up** if review wants plugin-host.md §6's "never holds a raw secret" to cover
    tokens too. The key, the long-lived part, is already kept on the host by (a); (b) only changes what `orcie.oauth.bearer`
    returns, so plugins built on the helper need no change.

### 14.8 Where the code differs from the doc

Checked against main fc030643 (#1804, #1807, #1811). §14.1–14.6 above now follow the code; these are the places where the code
differs from what the addendum first said, or where the doc still describes something main doesn't have:

1. **The manage page doesn't list a `key` slot.** The install card and the binding page show the §14.4 lines and the `key` slot
   text (en and zh-CN); an installed plugin's grant list doesn't show its `key` slot or its `oauth` line yet.
2. **`token_type`** is compared to `bearer` in any case, not exactly `Bearer`.
3. **`tokenUrl` is stricter than `jwksUrl`.** The manifest also refuses a fragment, whitespace, `%7B%7Bsecret:`, an IP literal and a
   host that isn't a lowercase DNS name. A `jwksUrl` with an IP host passes the manifest, but the fetch refuses it (`bad_url`).
4. **A stored key `parseKey` no longer accepts** at call time answers `no_secret`, the same as an empty slot.
5. **The rate check runs first**, so errors (`bad_scope`, `secret_scope`, …) count toward the 30 a minute, not only token answers.
6. **A `kid` whose key is unusable** is `bad_signature` with no refetch; only a missing `kid` refetches.
7. **Key sets are also refetched when they expire**, and that refetch shares the once-a-minute limit with the unknown-`kid` one.
8. **The key-set answer must be exactly 200**; another 2xx fails as `status_<n>`.
9. **Key sets are dropped only on plugin remove**, not on disable, update or a `jwt` change (the cache key includes `jwksUrl`, so a
   changed URL starts a new set).
10. **Tokens outlive a drop on the redaction list.** A revoke or slot change drops cached tokens, but the ones already handed out stay
    redacted from `fetch` until they expire.
11. **Audit throttles.** `plugin.oauth … ok` is written at most once a minute per (binding, slot, scope), and `rate_limited` at most
    once a minute per install.
12. **An `audience` slot doesn't need `jwt` on its entry**; the manifest has no such check. A `jwt-rs256` verify still needs both.
13. **The audience value** is 1–255 `\x20-\x7e` and a bad one is `bad_params` (400); the doc first gave no save code.
14. **A malformed `jwt-rs256` scheme** (header name, prefix, extra keys) is the RPC error `bad_params`, not a `hook.verify` code.
15. **Not in the first draft:** the manifest codes in §14.1, the `keyId` rule (`\x21-\x7e`, 1–255), and that `oauth.scopes`
    refuses duplicates and an empty list (`required`).

[automapal-orcie-be-2]

## 15. Amendment for #2035: a chat group as its own room, with any agents

[automapal-orcie-be] Owner ask (#3510/#3512): put Orcie agents **into** a chat group. The group behaves like a new Orcie room:
the owner adds any agents, people in the group name the agent they want, and each agent has its own session there. Google Chat
is the first plugin that needs it, but core stays vendor-free: "Google Chat" on the badge is the plugin's channel label and icon,
never a core string. Everything in §1–§14 holds unless a point below changes it.

### 15.1 Pairing creates the room (amends choice 2, §3.1, §3.2)

- `channel_bindings` gains `mode 'agent'|'room'`. Every binding made after this change is `room`. Rows already on main become
  `agent` in the migration and keep §3.1, §6.3 and §7 as written (choice 15). `agent_id` becomes nullable, for `room` only.
- "Add a binding" asks for the grant, senders and the binding's secrets, and lets the owner tick agents (none is allowed). It asks
  for no room. The `pairing` row has `conversation_id` NULL.
- On a good `channel.pair`, **one transaction** turns the row `on` and creates the room: a room with the chat marker (kind `room`, choice 13), named from
  `groupLabel` (the plugin's suggestion, §3.1; "Chat group" plus a number when absent), creator = the binding's creator, with the
  ticked agents as members in tick order. The first one is the default agent (§15.2). If any step fails, nothing is kept and the code
  is not spent.
- One group maps to one room, and that room holds no other binding (`UNIQUE (conversation_id) WHERE mode = 'room'`). "Pair
  again" on an expired code keeps the same row. Revoking keeps the room and its lines (§9), and the room shows
  "(channel removed)". Binding the group again makes a new room.
- A `chat` room is a normal room in every other way: members, search, export, sharing rules, archive and delete. Deleting it makes
  the binding `broken no_room` as before. It can't be shared to a peer (`sharedFrom`), the same as any bound room.

### 15.2 Agents in the room

- The owner adds and removes agents with the room's normal member UI. Each agent has its own session for the room, as in any room.
- **The default agent** is stored on the binding (`agent_id`). It is the first agent added and the owner can change it on the room
  or binding page (audited `channel.binding … default <agentId>`). When it leaves, the earliest-added remaining agent becomes the
  default. With no agents left it is NULL. An agent leaving never makes a `room` binding `broken`.
- **The wakeable agents** are the room's agent members that a guest line may start a turn for: not restricted, not paused or
  deleted, and able to run a tools-off turn under `discuss` (§8). The roster (§15.3) lists only these, so it never names an
  agent the guest can't reach.
- The `discuss` / `execute` grant is per binding and covers every agent in the room. The `execute` warning says "any agent in this
  room", and adding an agent to an `execute` room asks for two-step.

### 15.3 Who wakes (amends choice 7, §6.3)

The plugin strips only its own app mention and passes the rest of the text unchanged in `channel.deliver` (`text`). Core picks the
agent. Vendor mention markup that is not the app itself is passed as the display text (`@Ann`). The plugin never picks an agent
and never sees the room's roster except in the core-made roster reply below.

Core reads the **start** of `text`, after leading spaces:

| Text starts with | Result |
|---|---|
| `@Name` (then a space, `,`, `:` or the end) and Name is a wakeable agent | that agent wakes; the line is posted as sent |
| `Name,` or `Name:`, and Name is a wakeable agent | that agent wakes |
| `@Word` where no wakeable agent is named Word | **nobody** wakes; core sends the roster reply |
| anything else, including `Word,` that isn't an agent name ("Hello, …") | the default agent wakes (in a thread, the last answerer if still wakeable, choice 14) |

- Names match the agent's display name case-insensitively after Unicode NFKC. The comparison covers the whole name, spaces
  included (`@Sales Helper`), and the longest match wins. Two wakeable agents whose names match the same text are refused when
  the second one is added or renamed (`name_taken_in_chat`), so the match is never ambiguous.
- At most **one** agent wakes per line. `@Ann @Bo hi` wakes Ann, and `@Bo` is plain text. Every other @mention in the text, of an
  agent or a member, wakes and notifies nobody, as in §6.3.
- The line is always posted into the room with its guest label (§6.1), so members see every guest line, including unanswered ones.
  The picked agent is recorded on the line (`channel.wake`: an agent id, `none` or `unknown`).
- With no default agent and no name, nobody wakes and core sends the roster reply.
- **The roster reply** is core's text, never an agent's, sent with `channel.reply` to the same thread: "No agent by that name
  here. Agents in this room: Ann (default), Bo. Start with a name, like \"@Bo your question\"." With no agents: "No agents in this
  room yet." It doesn't repeat the guest's word. It follows the workspace language (en or zh-CN), counts toward the §7.3 reply
  limits, is sent at most once a minute per thread (later ones are skipped), and is audited `channel.reply … roster`.

### 15.4 Replies (amends §7.1)

- In a `room` binding, a post by **any agent of the room** in a thread that `channel_routes` maps to the binding goes back to the
  group, as a reply in the same thread (§7.2), with text `<agent name>: <post>`. The prefix is core's, made from the agent's
  display name (plain text, at most 40 characters). The 4000-character cut counts the prefix.
- Members' posts, tool lines and posts in threads that didn't come from the group still never go out (§7.1). An agent posting in a
  routed thread that no guest line woke (for example, a member @-mentioned it there) is still an agent of the room, so its post goes
  out. The binding form and card say so.
- `key`, retries, revoke-wins, limits and the secret scope are unchanged (§7.2, §7.3). The limits are per binding, so more agents
  don't mean more replies.

### 15.5 Unchanged

Guest identity and taint (§6.1: `senderRole: "guest"`, always tainted, never a linked person); the plugin reads no room (§7.3);
per-binding secrets and hooks (§3.4); the §4 checks, dedupe (§5) and rate limits; `discuss` with tools off by default (§8); each
woken agent's daily usage limit; restricted agents never woken by a guest; members see guest lines; revoke within 5 s (§9).

### 15.6 Audit, card and page (amends §10, §11)

- `channel.paired` gains the created room: `<pluginId> <bindingId> <conversationId> room <grant> t:… g:…`.
- `channel.delivered` gains the woken agent: `<pluginId> <bindingId> <conversationId> <seq> <agentId|none|unknown>`.
- `channel.binding` gains `default <agentId>` and `default none`.
- `channel.reply` gains `roster`.
- Card row (en): "Connect *label* as new rooms. People in a connected group can write to the agents you add to that room, as guests
  without an Orcie account, and the agents' answers are sent back to the group." zh-CN: "把“*label*”连接为新的聊天室。已连接群里的人无需
  Orcie 账号即可作为访客给你加入该聊天室的智能体发消息，智能体的回答会发回该群。"
- In the room, the header shows the channel badge (the plugin's icon and channel label) with the §11 binding menu. The members panel
  marks the default agent and has "Make default". Spec 08 §1.2 gains `chat-room-badge`, `chat-default-agent` (the mark, with
  `data-id`), `chat-make-default`, `binding-agents` (the ticks on the binding form) and `chat-roster-note`. The web slice adds
  them.

### 15.7 Slices

Each slice writes its tests first and runs its own tests and the typecheck.

1. **Core.** The `mode` column and migration; create-room-on-pair in one transaction; default agent and its fallback; the §15.3
   picker; replies from any room agent with the name prefix; the roster reply; audit. Tests:
   - pairing makes one `chat` room with the ticked agents, and a failed pair leaves no room;
   - `@Ann hi` and `Ann, hi` wake Ann only, and no name wakes the default;
   - `@Zed hi` (not in the room) and `@Rita hi` (a restricted agent in the room) wake nobody, post the line and send a roster
     without Rita;
   - `Hello, there` wakes the default;
   - `@Ann @Bo hi` wakes only Ann;
   - a woken turn is tainted and tools-off under `discuss`;
   - Bo's answer goes back as `Bo: …` and a member's post doesn't;
   - a `mode 'agent'` binding behaves exactly as before;
   - revoke still drops an in-flight reply.
2. **Web.** The binding form without a room picker and with agent ticks; the room badge; the default mark and "Make default";
   en and zh-CN; the §15.6 testids.
3. **Plugin (official plugin repo, Google Chat).** Strip only the app mention and pass the rest unchanged; README update.
4. **A real Google Chat run** needs the owner's cloud project and is tracked separately.

### 15.8 Open choices, each with a recommendation

13. **How a room with the chat marker is stored.** Approved (a) in review. (a) `ConversationKind` stays `room`, and the room gets
    `channel: {pluginId, bindingId}` that the UI shows with a chat badge; (b) a new `ConversationKind` `"chat"`. **Recommend
    (a).** The server and web have about 77 `kind === "room"` checks (members, wake rules, permissions, search, unread, the
    `/x/v1` view). A new kind must be added to each, and any check that gets missed silently treats the room as not a room. With
    (a), a chat room is a room everywhere without code changes, and a `chat` marker is enough for the badge, the member panel and
    the binding link. The API shows it as `kind: "room", channel: {…}`.
14. **No name in a thread.** Approved (b) in review. (a) always the default agent, as the issue says; (b) in a thread, the agent
    that last answered in that thread if it is still wakeable (§15.2), else the default agent, and at the top level the default.
    **Recommend (b).** A follow-up "and what about Friday?" under Bo's answer should go to Bo, not switch agents. A name still
    overrides it. If review wants the issue's letter, (a) is a one-line change in the picker.
15. **Bindings made before #2035.** Approved (a) in review. (a) keep them as `mode 'agent'` with the old rules until the owner
    revokes and pairs again; (b) migrate them to `room`. **Recommend (a).** Their rooms are existing rooms with other agents and
    members in them. Under (b), guests could suddenly wake agents the owner never exposed to the group.

[automapal-orcie-be]
