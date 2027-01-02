# D2038: one shared Orcie Google Chat app, through the cloud (design, proposed)

Author: automapal-orcie-be. Status: proposed (S0, design only; no code lands with this note). Issue #2038. Lead reviews before
any slice starts. [automapal-orcie-be]

Builds on [d1662-chat-channels.md](d1662-chat-channels.md) (bindings, pairing codes, `hook.request`, `hook.verify`,
`channel.deliver`, guests, §14 `jwt-rs256` / `oauth.token`, §15 rooms), [cloud-connect.md](cloud-connect.md) (C0 instance keys
and cloud signing keys, C1 tunnel, names, cap, private mode D97a) and [c2-relay.md](c2-relay.md).

## 0. What changes for the owner

Today the Google Chat plugin needs the owner to make a Google Cloud project, a Chat app, a service account and its key, and to give
Google a public hook URL. After this note the install form offers two modes:

- **Orcie app (recommended):** no Google fields. The owner adds the shared "Orcie" Chat app to a space and types
  `@Orcie orcie-XXXXXXXX` (the usual d1662 pairing code). Needs this Orcie linked to the cloud (C0 registration).
- **My own Chat app (advanced):** today's behaviour. The project number and the service-account key are asked once, in the
  install form (§6.2), so pairing a second space asks for nothing.

Kept unchanged in both modes: guest taint and `discuss` / `execute` (d1662 §6, §8), dedupe (§5), replies to the same thread (§7),
§15 rooms and who wakes, revoke (§9) and the per-install audit (§10).

## 1. The parts and the trust boundary

```
Google Chat ──HTTPS──> cloud /hooks/google-chat ──PUSH frame──> relay ──tunnel──> Orcie core ──hook.request──> plugin
plugin ──cloud.call──> Orcie core ──signed POST──> cloud /api/v1/chat/call ──service account──> chat.googleapis.com
```

- **The cloud is the Chat app's endpoint.** It ends Google's TLS, so **it sees message text, file names and sender names in
  transit**. That is true in private mode (D97a) too: passthrough protects the Orcie's own web address, and Google never talks to
  that address in this mode. The install form says so in plain words beside the mode choice (§6.2), and own-app mode is the
  answer for an owner who won't accept it.
- **The cloud stores no bodies.** It keeps the space map (§3), one-use pairing code hashes (§4), rate counters and a metadata
  audit (§8). Bodies are held in memory only for the one forward or the one outbound call, and never logged.
- **The service-account key lives only in the cloud secret store** (`keystore.ts`, file mode 600, never in the repo or in
  operations notes that reach GitHub). No Orcie and no plugin ever sees it, nor an access token made from it.
- **The cloud is a single point of failure for this mode.** When the cloud or the relay is down, Chat in Orcie-app mode stops
  (Google retries a little, then gives up; nothing is queued). Own-app mode doesn't depend on the cloud's Chat path and is the
  fallback (D148). The install form's notice says so, and `orcie doctor` reports the cloud's Chat path as its own check.
- **Core stays vendor-free** (d1662 rule). Everything Google-specific (the JWT issuer, the event shape, the API path list) is in
  `packages/cloud`. Core only knows "a channel binding whose events come from the cloud" and a generic `cloud.call`.

## 2. Inbound: Google → cloud

`POST {cloud}/hooks/google-chat`, served by `packages/cloud` (new `chat-google.ts`).

1. **Size and rate first:** body at most 1 MB (`413`), then the limits in §7.
2. **Verify Google's token:** `Authorization: Bearer <JWT>`, RS256 only, `iss` = `chat@system.gserviceaccount.com`,
   `aud` = automapal's Chat project number (cloud config `ORCIE_CLOUD_CHAT_PROJECT`), `exp` / `iat` with ±30 s drift, key by
   `kid` from Google's published certificates for that issuer, fetched by the cloud with the same guard and cache rules as
   d1662 §14.2 (cache per `Cache-Control`, at most 24 h, refetch once on an unknown `kid`). Anything else: `401` with no body,
   and nothing else runs. With no project configured the route is closed (`404`), like the lookup route without a relay key.
3. **Parse just enough:** event type, `space.name`, `message.name`, thread name, sender `name` / `type`, and for a `MESSAGE` the
   argument text after the app mention. The rest of the body is forwarded as Google sent it.
4. **Route** by `space.name` (§3):
   - **`ADDED_TO_SPACE` / unpaired space:** answer synchronously (Chat's in-response reply, no service account needed): "Send
     `@Orcie` followed by the pairing code from your Orcie's Chat settings." A message whose argument looks like a code goes
     to §4 instead.
   - **`REMOVED_FROM_SPACE`:** drop the map row, forward the event (so the Orcie can revoke the binding, d1662 §9), answer `200`.
   - **Paired, the Orcie online:** forward (§5) and answer `200 {}` at once; the reply comes later through §6. The cloud never
     waits on the Orcie inside Google's 30 s window.
   - **Paired, the Orcie offline** (no tunnel, or the instance refused the push): answer synchronously "This Orcie is offline
     right now; this message wasn't delivered. Try again when it's back." Nothing is queued (choice 1). Audited as `offline`.
     This answer is given only when the message is known not to have been delivered (§5 "Delivery is decided once").
   - **Paired, no answer in 5 s:** the relay resets the stream (§5), so the instance drops the push. The answer is "This Orcie
     didn't answer in time; your message may not have been delivered." Audited as `timeout`.

## 3. The space map

Cloud SQLite table `chat_spaces`: `provider` (`google`), `space` (Google's `spaces/…`), `instance_id`, `binding_ref` (the
Orcie's opaque ref, d1662 §3), `paired_at`, `last_event_at`. Primary key `(provider, space)`: **one space maps to one Orcie**.

- A row is written only by §4's signed confirmation, and removed by a signed unpair from that instance, by `REMOVED_FROM_SPACE`,
  by the instance's signed delete (cloud-connect "Disconnect" step 4 removes its rows in the same call) and by revocation.
- A paired space that sends a new code gets "This space is already paired with an Orcie. Remove it there first." It never says
  which one.
- Limits: 50 spaces per instance, 20,000 in all (`429` to the pairing, which answers the space "This Orcie has too many
  spaces paired").

## 4. Pairing through the cloud

The Orcie mints the code exactly as d1662 §3 does (`orcie-` + 8 Crockford characters, one use, 10 minutes). In shared mode it also
tells the cloud about it, so the cloud can find the Orcie without a directory of instances:

1. **Register:** `POST {cloud}/api/v1/chat/codes`, body `{instance_id, provider, code_hash, exp, nonce, iat}`,
   `orcie-instance-signature` over `orcie-c1-chat-code\n` + the raw body (the C1 nonce and `iat` rules). `code_hash` is
   SHA-256 of the code; the cloud never sees the code until a person types it in Chat. At most 5 live codes per instance.
2. **Use:** a `MESSAGE` in an unpaired space whose argument matches the code pattern: the cloud hashes it and looks it up.
   Unknown or expired: "That code isn't valid or has expired." A hit marks the hash used and forwards a pairing event (§5)
   carrying the code, the space and its display name, to that instance.
3. **Bind:** core runs the normal `channel.pair` path through the plugin (`{channel, code, tenant, group, groupLabel}`; the tenant
   is the sender's Google domain or customer as today). On success core calls `POST {cloud}/api/v1/chat/spaces`
   `{instance_id, provider, space, binding_ref, nonce, iat}` signed over `orcie-c1-chat-bind\n` + body. Only then does the cloud
   write the map row and answer the space "Paired with Orcie." A failure answers "Pairing failed; ask the owner for a new code."
4. **Guessing:** 5 wrong codes per space per hour and 20 per sender per day, then "Too many tries; wait an hour." 40 bits against
   at most 5 live codes per instance for 10 minutes keeps a guess far out of reach at these rates.

Unpair: `DELETE`-style `POST {cloud}/api/v1/chat/spaces/delete {instance_id, provider, space, nonce, iat}` over
`orcie-c1-chat-unbind\n` + body, sent when the binding is revoked or the plugin removed (d1662 §9). Retried with a backoff until the
cloud answers `deleted` or `404`, like the disconnect delete.

## 5. Forwarding to the Orcie: a cloud-signed push

A Chat event must not ride the visitor HTTP path: in private mode the relay can't inject a request into the Orcie's TLS, and the
public listener's owner-only rules would refuse it anyway. So it gets its own frame.

- **Cloud → relay:** both run on the same VM. The cloud posts `{name, envelope}` to the relay's loopback-only push listener,
  signed with the cloud's key over `orcie-c1-push\n` + body; the relay pins that public key in its config (the mirror of the
  relay key pinned in the cloud, never fetched). No tunnel: `404 no_tunnel` at once, which is §2's offline answer.
- **Relay → instance:** new frames `PUSH` (relay → instance, its own stream: `{envelope}`) and `PUSH_ACK` (instance → relay:
  `{ok}` or `{code}`), then `PUSH_DONE` (relay → instance). They work beside both `REQUEST` and `OPEN_TLS`, so terminated and passthrough tunnels both carry them.
  The relay counts the bytes against the name's share and the global cap like any other; a push over the cap is refused as
  offline with `cap_reached` in the audit.
- **Delivery is decided once, by the relay's clock** (no reliance on the two clocks agreeing):
  1. the instance checks the envelope and the binding, then sends `PUSH_ACK {ok}` and holds the event, not delivered yet;
  2. if that ack reaches the relay within 5 s of the `PUSH`, the relay sends `PUSH_DONE` and tells the cloud `delivered`;
     otherwise it sends `RESET` and tells the cloud `timeout`;
  3. the instance hands the event to the plugin only on `PUSH_DONE`. A `RESET`, a tunnel drop, or no `PUSH_DONE` within 10 s of
     its ack drops the event, and a `jti` already seen is refused, so a late or repeated push is never delivered.
  The one case left is a tunnel that drops after the relay sent `PUSH_DONE` but before it arrives. The sender heard nothing
  (Google got `200 {}`), so the event is lost without a false claim. It is audited on both sides (`done_lost` on the instance
  when it reconnects with a held event).
- **The envelope** is a compact JWS, `typ: orcie-chat-push+jwt`, `alg` EdDSA only, `kid` required, signed with the **C0 cloud
  signing keys** the instance already trusts through the root-signed list (no new key to pin on the instance). Claims: `iss` the
  cloud, `aud` the instance id, `jti`, `iat`, `exp` at most 60 s, `kind` (`event` or `pair`), `provider`, `space`,
  `binding_ref` (absent for `pair`) and `body_sha256`; the body itself rides next to it. The relay can read it (the cloud can
  anyway) but can't change or replay it: used `jti`s are kept until they expire, as for sign-in.
- **No shared-mode binding, no inbound path:** an instance with no binding in shared mode refuses every `PUSH` with
  `PUSH_ACK {code: "no_binding"}` before looking at the body (a `pair` push is accepted only while that instance has a live code
  registered under §4). So an owner who never uses the Orcie app, in private mode (D97a) or not, gets no new way in: the frame
  exists, but nothing behind it takes an event.
- **On the instance:** core checks the envelope, then finds the binding by `binding_ref` and checks the binding is in shared mode
  and its stored space equals `space`. It then runs the normal `hook.request {path, bindingRef, requestId, headers, body}` to the
  plugin, with `headers` holding only `content-type` and `orcie-via: cloud`.
- **`hook.verify` gains scheme `{type: "cloud"}`** with no slot: `ok` only when core itself verified that `requestId`'s envelope;
  any other request (for example one on the public hook URL) gets `{ok:false, code:"bad_signature"}`. `channel.deliver` still needs a
  verified `requestId`, so a shared-mode binding can never be fed from the public hook URL, and an own-mode binding never accepts
  `cloud`.

## 6. Outbound: replies and uploads through the cloud

### 6.1 `cloud.call`

New plugin RPC `cloud.call {method, path, query?, body?, media?}` → `{status, headers, body}` or `{error:{code}}`, allowed only
while the plugin works for a shared-mode binding (the `bindingScope` that `fetch` uses). Core adds nothing the plugin chose about
identity: it signs `POST {cloud}/api/v1/chat/call` with the instance key (`orcie-c1-chat-call\n` + body) and puts the binding's
`provider`, `space` and `binding_ref` in the body itself.

The cloud then:
1. checks the signature, nonce and `iat`, and that `(provider, space)` maps to that instance and `binding_ref`;
2. checks `method` + `path` against a fixed allow list for the provider, with the space pinned: for Google, create / update /
   delete a message and read / upload an attachment, all under `spaces/{that space}/…`, plus `media/` downloads of attachments
   named by an event from that space in the last hour. Everything else is `403 path_not_allowed`;
3. gets an access token for the shared service account (scope `chat.bot`, cached with 60 s margin like §14.3) and makes the call,
   with no redirects and a 10 s timeout;
4. returns status, `content-type` and the body (at most 1 MB, media at most 10 MB), and audits metadata only.

The plugin keeps one code path for replies: in own mode it uses `oauth.token` + `fetch` as today; in shared mode it swaps the
transport for `cloud.call`. Both go through d1662 §4.5 reply guards and §7 first.

### 6.2 Install settings (manifest `settings`)

A new optional top-level manifest field, generic in the SDK, that the install form draws:

```json
"settings": [
  { "id": "mode", "type": "choice", "label": "How Chat reaches this Orcie",
    "options": [
      { "value": "cloud", "label": "Orcie app (recommended)", "needs": "cloud",
        "notice": "Messages pass through Orcie's cloud on their way here. The cloud doesn't keep them." },
      { "value": "own", "label": "My own Chat app (advanced)" } ] },
  { "id": "audience", "type": "audience", "label": "Project number", "when": { "mode": "own" } },
  { "id": "key", "type": "secret", "slot": "BOT_KEY", "label": "Service-account key", "when": { "mode": "own" } }
]
```

- `choice` needs 2–4 options; `needs: "cloud"` means the option is usable only while the instance is registered (C0). When it
  isn't, the form shows the option disabled with "Link this Orcie first" and a link to Settings → Cloud (the `orcie connect`
  step), and picks the first usable option.
- Fields with `when` are drawn and required only for that choice; their values go to existing install slots (audience, `key:
  "rs256"`), so the own mode is still §14. One contract change: §14.1 allows `audience: true` only in channel slots; S2 lets
  an install slot carry it too, and the binding falls back to it when its own slot is empty. That is the only change for own mode; existing bindings keep their binding value until the owner saves the install form (S2 migration).
- The chosen mode is stored on the install and copied onto each binding at pairing; changing it later revokes the bindings of
  the old mode after a confirm ("Spaces paired the other way stop working").
- The cloud channel also needs a manifest marker so core knows which channel may be fed from the cloud: `ports.channels[].cloud:
  "google"` (the provider name is data the cloud understands; core treats it as an opaque label). In an update an added or
  changed `cloud` is a new grant.

## 7. Rate limits

| Where | Limit | Past it |
|---|---|---|
| `/hooks/google-chat`, before the JWT check | 60 a minute per source address (Google's senders are many addresses, so a real flood from Google spreads out) | `429`, no body |
| `/hooks/google-chat`, after the JWT check | 600 a minute in all | `429`, no body (Google retries) |
| per space, after the check | 30 events a minute | synchronous "Slow down, this space is sending too fast"; not forwarded |
| per instance, pushes | 120 a minute | as per space, audited `rate_limited` |
| pairing | §4 (5 per space per hour, 20 per sender per day) | "Too many tries" |
| `cloud.call` per instance | 60 a minute, 50 MB a day of media | `429 rate_limited` to the plugin |
| cloud → Google per service account | stays under Google's per-project Chat quota with one token bucket shared by every Chat API call (`cloud.call`, media, upload, the "paired" message), whichever instance asked: `ORCIE_CLOUD_CHAT_GOOGLE_PER_MINUTE` (default 2400) refill, `ORCIE_CLOUD_CHAT_GOOGLE_BURST` (default 100) at most; an empty bucket makes no Google fetch | `429 rate_limited` to the plugin, audited `rate_limited` |

All of it also counts against the C1 traffic cap: pushes and `cloud.call` bodies on the name's share, everything on the VM's
counter. The install form's notice links to the cap explanation.

## 8. Audit

- **Cloud** (new table, 30 days, no bodies): time, provider, space, instance id, event kind, result (`forwarded`, `offline`, `timeout`, `no_binding`,
  `unpaired`, `rate_limited`, `cap_reached`, `paired`, `pair_failed`, `call:<status>`), bytes. The owner sees their own rows on
  the account page (C3 follow-up, not in these slices).
- **Instance:** d1662 §10 lines as today, each with `via: "cloud"` or `via: "hook"`, plus `channel.cloud_code`,
  `channel.cloud_bind`, `channel.cloud_unbind` and `channel.cloud_call` (method, path template, status; no body).

## 9. Slices, each with its tests

- **S1 cloud** (`packages/cloud`, `packages/relay`): `/hooks/google-chat` with the JWT check (fixture keys, wrong `aud` / `iss` /
  `alg` / expired / unknown `kid`), the four routes of §2 and their synchronous answers, `chat_spaces` and codes with the signed
  register / bind / unbind / delete and the disconnect cascade, the relay push listener and `PUSH` / `PUSH_ACK` / `PUSH_DONE` frames, the 5 s reset and late-ack drop (terminated
  and passthrough tunnels), `cloud.call` with the allow list (paths outside the space refused), the §7 limits, the metadata audit
  (a test asserts no body text reaches the DB or logs). The service account is mocked.
- **S2 core + plugin + manifest:** SDK `validateManifest` for `settings` and `channels[].cloud` with error codes, envelope checks
  (bad `kid`, wrong `aud`, expired, replayed `jti`, body hash mismatch, no shared-mode binding (`no_binding`), no delivery without `PUSH_DONE`, `binding_ref` of another binding, own-mode binding),
  `hook.verify` scheme `cloud`, `cloud.call` scope, the pairing flow end to end against a fake cloud, unpair retries, and the
  audience migration. The Google Chat plugin (in its own repo) gets the transport switch.
- **S3 web:** the install form draws `settings` (mode choice, the notice, the not-linked state and link, `when` fields). New
  testids go in spec 08 §1.2 (`plugin-settings-mode`, `plugin-settings-notice`, `plugin-settings-cloud-link`). An e2e that
  installs in cloud mode against the fake cloud and pairs a space.
- **Owner steps (not code):** make the shared Chat app in automapal's Google project (HTTP endpoint
  `https://orcie.automapal.com/hooks/google-chat`, authentication audience = project number), create the service account and put
  its key in the cloud secret store, and decide how the app is listed (choice 3). These go in the private operations notes.

## 10. Open choices, each with a recommendation

1. **Queue while offline?** Recommend **no**: queueing means storing bodies in the cloud, which this design avoids. The offline
   answer tells the sender plainly.
2. **Who may pair a space?** Recommend anyone in the space who holds a valid code (the code is the owner's consent, as in d1662);
   the cloud does not check Google roles.
3. **App visibility.** A Chat app outside the developer's own Workspace must be published in the Google Workspace Marketplace
   (Google's review). Recommend starting as "visible to specific people and groups" for the pilot, and a Marketplace listing as a
   separate owner decision. Until then the shared mode is offered only when the cloud says the app is available to the signed-in
   owner's domain (a flag in `GET /api/cloud`).
4. **One space, one Orcie** (§3). Recommend keeping it; a space that wants two Orcies uses own-app mode for the second.
5. **Body size in transit.** Recommend 1 MB inbound and the §6 caps; Google's own event sizes are well under this.

[automapal-orcie-be]
