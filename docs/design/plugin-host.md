# #1440 step 2: the plugin host and SDK (design, proposed)

Author: automapal-orcie-be. Status: proposed. Nothing is built yet. This note is step 2 of the #1440 work order. It builds on the lead's
design comments in #1440: the first design and the owner-decision update of 2026-12-26 (two layers, the VS Code model, the work order).
It also builds on the `NotificationChannel` port in PR #1452 (step 1). The `IdentityProvider` port is the pilot user's step 1 PR. This note
describes only how a plugin reaches that port over the protocol. It does not design or change the port itself.

## 1. Scope

- **In scope:** workspace plugins, meaning sign-in providers, notification channels and webhooks. The host, the manifest, the container,
  the host↔plugin protocol, the outbound-HTTP allowlist, secrets, audit, install, update and remove, and the "verified" counter-signature.
  Also `packages/plugin-sdk`, which plugin authors build against.
- **Shared with per-agent tool packages:** the supervisor, the allowlist, secrets and audit apply unchanged to tool packages (layer 2).
  How a tool package is proposed and installed for one agent is step 3 and is not covered here.
- **Out of scope:** UI contributions, agent providers (#227/#1438), storage hooks, and `rooms:read`. The store's Browse UI and
  `orcie plugin publish` are step 6. §8 covers only the signature that step 6 relies on.

## 2. The manifest (`orcie-plugin.json`)

A plugin ships as a `.orcieplugin` tar holding `orcie-plugin.json` and its code. The host reads the manifest before anything runs.
A manifest that fails validation is refused, with the reason shown to the owner.

```json
{
  "id": "feishu",
  "name": "Feishu",
  "version": "1.0.0",
  "author": "…",
  "orcieApi": "^1",
  "entry": "dist/main.js",
  "runtime": "node20",
  "ports": {
    "signin": [{ "id": "feishu", "label": "飞书" }],
    "notify": [{ "id": "bot", "label": "Feishu bot", "link": true }],
    "hooks": [{ "path": "events", "maxBody": 65536 }]
  },
  "net": ["open.feishu.cn"],
  "secrets": [{ "name": "FEISHU_APP_SECRET", "label": "App secret", "hosts": ["open.feishu.cn"] }],
  "people": ["link"]
}
```

| Field | Rule |
|---|---|
| `id` | `/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/`, 2 to 32 characters: lower case, starting with a letter, with no `--` and no leading or trailing `-` (§4 uses `--` to namespace channel ids). Every such id also matches a `NotificationChannel` id. It is unique per workspace and can never be reused by a different author (§8). |
| `version` | Strict semver. Update decisions compare versions (§7). |
| `orcieApi` | A semver range. The host serves one major version and refuses a plugin that needs another. |
| `runtime` | One of the base images the host knows (`node20` in v1). Picking the image means the plugin never supplies its own Dockerfile. |
| `ports` | Which Orcie ports the plugin implements. Each entry becomes one `register` call that the host accepts (§4). A `register` for anything not listed here is refused. A `notify` id follows the same rule as the plugin `id` (1 character is allowed), and `<pluginId>--<id>` must be 32 characters at most (§4); the manifest is refused otherwise. `"link": true` on a `notify` entry asks for the "Link my account" flow (§4). `hooks` mounts `POST /plugins/<id>/hook/<path>`. |
| `net` | Outbound hosts, as exact lowercase DNS names. There are no wildcards, IPs, ports or schemes: HTTPS on 443 only. An empty list means no outbound HTTP. |
| `secrets` | Named slots that the owner fills in at install. Each slot lists the hosts it may be sent to, and every one of them must be in `net`. A slot can instead say `"url": true` (with no `hosts`): an **owner-set URL slot**, below. |
| `people` | `link` lets a sign-in plugin link an identity to a person. Without it, `complete` is refused. |

**Owner-set URL slots.** Some channels post to a URL that only the owner knows, such as a webhook: the host isn't known when the
manifest is written, and often the URL's path is itself the credential. For these, a slot is written as
`{ "name": "WEBHOOK_URL", "label": "Webhook URL", "url": true }`. The rules:

- **The host comes from the owner, at approval.** The owner types an `https:` URL into the slot on the approval screen (§7, install
  step 3). The host takes the URL's host with the same `httpsHost` normalisation as §5. That one host is granted for this slot only.
- **The same checks as a manifest host.** The URL must be `https:` on port 443, with no userinfo and no fragment. Its host must be an
  exact DNS name: an IP literal (v4 or v6), a bare name with no dot and `localhost` are refused. At approval, and again on every
  `fetch` (§5), the name is resolved and every address must pass the private-address guard, and the connection is pinned. A URL that
  fails is refused at approval with the reason, and nothing is granted.
- **On the approval card.** The card shows the host in plain words, such as "Sends notices to **hooks.example.com** (from the URL you
  entered)", next to the manifest's `net` hosts. The path and query are never shown again after saving, and never audited, because
  they can be the credential.
- **Changing it.** A new URL with the same host is a plain secret change (`plugin.secret.set`). A new URL with a different host is a new
  grant: the owner sees the approval card again with the old and the new host, and the old URL stays in use until they approve.
  The secrets PUT then answers `202` with `{ "held": true }` and saves nothing from that request, not even its other slots, until
  the owner approves.
- **Not in `net`.** The owner's host isn't added to `net` or to the plugin's `initialize` grants. The plugin can reach it only by
  writing the whole slot as the `fetch` URL (§6), so it never learns the URL or the host from Orcie.
- A slot with `"url": true` and `hosts` is refused, and so is `"url"` with any value other than `true`. A plugin can have at most 4 URL
  slots.

The `permissions` list in the first design becomes the `ports`, `net`, `secrets` and `people` fields. This makes each permission typed
and checkable, instead of a string like `net:host` that has to be parsed. The owner's approval screen is generated from these four
fields, in plain words. **"Ports used" means Orcie's extension ports, not network ports.** A plugin listens on no socket: it talks over
stdio only (§4).

## 3. Each plugin in its own Docker container

Each enabled plugin runs as one long-lived container (`orcie-plugin-<id>-<run>`, a new name for each run so a restart never meets the old container), started and supervised by the server. The flags reuse what
agent containers and agent disks already do in `docker-runtime.ts` and `agent-disks.ts`:

- `--network none`. The plugin has no network at all. Outbound HTTP goes only through the host's `fetch` call over stdio (§5). This is
  stricter than the agent containers' `--internal` sidecar net with an egress proxy, and it means there is no proxy address to reach
  and no DNS to leak through.
- `--cap-drop ALL`, `--security-opt no-new-privileges`, `--read-only` root, a small `--tmpfs /tmp`, a non-root user, and
  `--pids-limit`, `--memory` and `--cpus` caps.
- The package is mounted read-only at `/plugin`. There is no data volume in v1. If a plugin needs state, it asks the host (a small
  key-value store per plugin, §4 `kv.*`), so remove can wipe it in one place.
- No vault mount, no Docker socket, no host paths, and no environment variables except `ORCIE_PLUGIN_ID` and `ORCIE_API`. **Secrets are
  never passed as environment variables** (§6).
- `docker run -i` with stdio attached. The supervisor owns the process: a 10 s call timeout (like `TOOL_LIMITS` in `tool-gate.ts`),
  a restart with backoff (1 s, doubling, capped at 5 min), and a "failing" state after 5 crashes in 10 min, shown in Settings.
  A crash or hang affects only that plugin. Its sign-in button shows as unavailable and its notification channel reports `notify.failed`.

## 4. The host↔plugin protocol

The protocol is JSON-RPC 2.0, one message per line, on the container's stdin and stdout. stderr is captured, capped at 64 KB a minute,
and kept in a rolling local log. It is never put in the audit. Both sides can call. Every call has the 10 s timeout. Messages are capped
at 1 MB.

**Start-up.**

1. The host sends `initialize {api: "1.x.y", pluginId, grants: {ports, net, secrets: [names], people}}`. The grants are what the owner
   approved, which may be less than the manifest asks for.
2. The plugin answers with `register` calls, one per port it implements, for example
   `{port: "notify", id: "bot", label: "Feishu bot"}`.
3. The plugin sends `ready`. If `ready` doesn't arrive within 20 s, the start counts as a crash.

**Registering a NotificationChannel.** For a `register {port: "notify", id, label}`, the host builds a
`NotificationChannel` whose `send(to, notice)` calls the plugin with `notify.send {personRef, notice: {title, text, link?}}`. The host
then adds that channel to the notifier from PR #1452, the same way `startServer({notificationChannels})` does. All of PR #1452's rules
apply unchanged: per-member opt-in, 20 a minute per person and channel, the title cut to 120 and the text to 500 characters, only
same-site links, the 10 s timeout, never throwing, and an audit line without the words. The only change is that the channel id is
namespaced as `<pluginId>--<id>` (for example `feishu--bot`). That full id must itself match PR #1452's
`CHANNEL_ID` (`/^[a-z][a-z0-9-]{1,31}$/`, so 32 characters at most). Neither part may contain `--` or start or end with `-` (§2), so a
full id holds exactly one `--`, and the host splits it there. (Without the edge rule, `ab-` + `cd` and `ab` + `-cd` would both give
`ab---cd`.)
Built-in channels such as `inbox` never contain `--`, so a plugin channel can't collide with them or with another plugin's channel.
The manifest validator checks the length at install, and a `register` whose full id doesn't match is refused.

A plugin channel is always **off by default**. The host sets `defaultOn: false` on every channel it builds, and `register` has no
`defaultOn` field (an unknown field is refused). A member gets a plugin's notices, and the plugin gets that member's `personRef`, only
after the member turns the channel on. An owner-set default is left for later; it would be a grant on the approval screen, not
something the plugin asks for.

The plugin never learns a `personId`. It gets a `personRef`, which is an HMAC of the plugin id, the **install id** and the person id
under a server key. The install id is 16 random bytes made at the first install and kept across updates. Remove and install again
gives a new one. So a `personRef` is stable for one install of one plugin, useless to another plugin (§6), and useless to a later
install that takes the same `id`, even one by a different author (§8). To reach a person, the plugin maps `personRef` to its own address book. It fills that address book through
sign-in (below), the "Link my account" flow (below) or a hook.

**"Link my account" (host-owned).** A notify-only plugin, such as a chat bot with no sign-in, still needs to know which of its users a
`personRef` is. For a `notify` entry with `"link": true`, the member's Settings → Notifications shows "Link my account" next to the
channel. Core owns every step that touches the session:

1. The member clicks it. Core makes a one-use `state` (32 random bytes, 10 min) bound to that member's session and person, and calls
   `link.begin {state, redirect}`, where `redirect` is `/plugins/<id>/link/callback`. The plugin returns `{url}`. The host checks it as
   for `signin.begin` (`https`, host in `net`) and redirects the browser there.
2. The vendor sends the browser back to `/plugins/<id>/link/callback`, which core owns. Core requires a signed-in session and checks that
   `state` is open, unexpired and bound to this same session and person, then spends it. A missing, reused, expired or other-session
   `state` is refused with no call to the plugin, so a link made in one browser can't be finished in another's.
3. Core calls `link.complete {personRef, query}`, with `query` being the callback's query string. The plugin turns `query` into its own
   account (normally with `fetch` calls to the vendor) and keeps `personRef` → address in its `kv`. It returns `{ok}` or an error code,
   which core shows to the member. The plugin never sees the session, a cookie or the person id.
4. Core audits `plugin.link <id> ok` or `plugin.link <id> refused <code>`. Unlinking (`link.forget {personRef}`) is a button next to it.
   Removing the plugin deletes its `kv`, and the links with it (§7). Removing the person works as described below.

**Forgetting a removed person.** A plugin's address book (`personRef` → address, filled by sign-in, "Link my account" or a hook) lives
in its own `kv`, so core has to tell the plugin. PR #1452 has 3 paths that delete a person and already call `notifyPrefs.forget`:
`dropOwnRequest`, `sweepAccessRequests` and the take-over path in `bindOwnerTo`. Each of them also calls the plugin host's
`forgetPerson(personId)`. For every installed plugin, that function computes the plugin's `personRef` and sends
`person.forget {personRef}`. The plugin must delete everything it keeps under that ref and answer `{ok}`. A plugin that is disabled,
stopped or doesn't answer gets the ref queued in core's own store (refs only, no person id). The queue is sent at its next start,
after `register` and before the host accepts `ready`, and remove drops the queue. Core audits `plugin.forget <id> ok`,
`plugin.forget <id> queued` or `plugin.forget <id> failed <code>`. A forget path with no `forgetPerson` call fails a slice-2 test that
lists the 3 paths.

**Registering an IdentityProvider.** This applies only once the pilot user's `IdentityProvider` port lands. This note doesn't touch that
code. For a `register {port: "signin", id, label}`, the host builds an adapter that implements the port by calling the plugin:

- `signin.begin {state, redirect}` returns `{url}`. The host checks the URL is `https` and that its host is in `net`, then redirects
  the browser there. The host makes `state` and `redirect`. The callback is `/plugins/<id>/signin/callback`, which core owns.
- `signin.complete {query}` returns `{sub, tenant?, email?, name?, groups?}` (api 1.2, #1632), or a refusal `{error, message?}`.
  `query` is the callback's query string. The plugin turns it into an
  identity, normally with `fetch` calls to its IdP. Core then does everything else: it checks `state`, the replay set, people linking
  (refused unless the owner granted `people: ["link"]`), 2FA, the session and cookies. A plugin never sets a cookie and never sees one.
  It gets `signin.linked {id, sub, personRef}` back, a notification with the `sub` it returned and the person core linked it to, so it
  can fill its address book. Several sign-ins can be in flight at once, so the `sub` is what tells them apart.
  Core keys the person by (source, `tenant`, `sub`), never by email; a plugin that serves one directory leaves `tenant` out. `groups`
  are the source's group names, which the owner's group → role map reads on every sign-in. A refusal's `error` is a code matching
  `^[a-z][a-z0-9_]{0,31}$` (any other is `bad_reply`) and `message` is `{en?, "zh-CN"?}`: plain text, at most 200 characters each,
  controls dropped. The audit gets `plugin.signin <id> refused <code>`, the code only. The browser lands on
  `/?signin=failed&outcome=<id>`, and the sign-in page reads `GET /api/auth/signin-outcome/:id` (public, one use, 2 minutes) and
  shows "‹label› said:" with the message in the person's language, else en, as text. A 1.1 reply still works unchanged. The SDK
  types the reply and builds a refusal with `signinRefusal(code, message?)`. [automapal-orcie-be-3]
  The join policy, the link table and the still-proposed `signin.unlinked` are in [d1632-signin-plugins.md](d1632-signin-plugins.md).
  [automapal-orcie-be]

**Hooks.** `POST /plugins/<id>/hook/<path>` is mounted through `route-registry.ts`, with the manifest's `maxBody` (64 KB by default,
1 MB at most). The host sends `hook.request {path, headers, body}` with the body as base64, and the plugin returns `{status, body?}`.
Hooks carry no Orcie session. Checking the vendor's signature is the plugin's job, and the SDK has helpers for common schemes. Cookie and
`Authorization` headers are stripped before the request reaches the plugin. A disabled plugin's hook paths return 404.

**Calls the plugin makes to the host.**

- `fetch {url, method, headers, body?}` returns `{status, headers, body}`. See §5.
- `kv.get`, `kv.put` and `kv.delete` give the plugin 1 MB in total.
  The total counts the UTF-8 bytes of every key and value. A key is 1–256 bytes, and a value is a string. A `kv.put` that would go over
  the total is refused with `kv_full` and writes nothing. Replacing a key doesn't count its old value. One message is at most 1 MB too,
  so a single `kv.put` holds a little less than that. [automapal-orcie-be-4]
- `log {level, text}`, which goes to the local log, not the audit.

There is no call that reads rooms, messages, people lists, the vault or other plugins.

**The SDK (`packages/plugin-sdk`).** Its types are generated from `packages/contract` schemas, so the host and the SDK can't drift apart.
It provides `definePlugin({signin?, notify?, hooks?})`, which handles `initialize`, `register` and `ready` for the author, plus
`orcie.fetch`, `orcie.kv` and a test harness that plays the host in-process. It is published to npm under the `@orcie` scope. Non-Node
plugins can speak the protocol directly. The schema is the spec.

## 5. The outbound-HTTP allowlist

Every outbound request is the host's `fetch`, made by the server on the plugin's behalf:

- **URL.** `https:` only, port 443 only, and the host must exactly match one of the granted `net` hosts (compared with the same
  `httpsHost` normalisation as `vault-egress.ts`). No userinfo is allowed. The one exception is a URL that is exactly
  `{{secret:NAME}}` for an owner-set URL slot (§2): the host fills it in first, then runs every check here on the result, and its
  host must match the host approved for that slot. Redirects are not followed: a 3xx is returned to the plugin,
  which must call `fetch` again, so the target is checked again. For a URL-slot request, the host removes the 3xx's `Location`
  header before returning it, because it can echo the URL.
- **Address.** The host is resolved for each call, and every address must pass the private-address guard from #229 / #1364 slice 3
  (`mcp-egress.ts` with `isForbiddenIp` and the server's own addresses). The connection then goes to the checked IP with
  `pinnedRequest`, so a name can't move between the check and the connection.
- **Limits.** 60 requests a minute per plugin, counting `net` hosts and URL-slot hosts together, a 10 s timeout, a 1 MB request
  body and a 5 MB response body. A plugin that goes over gets an error, and the host audits it.
- **Refusals** (the host isn't granted, a forbidden address, http, a non-443 port) are an RPC error with a fixed code, and the host
  audits them. They never fall back to anything.

## 6. Secrets stay on the server

- **Storage.** The owner fills each secret slot at install or later in Settings → Plugins. Values are stored encrypted, like vault
  items, but under a separate `plugin:<id>` namespace in their own table. They are not vault items, the agent vault tools can't list or
  read them, and a plugin can't name another plugin's slots.
- **Use.** The plugin writes `{{secret:NAME}}` in a `fetch` header or body. The host replaces it just before sending, and only when the
  request's host is in that slot's `hosts`. Otherwise the request is refused and audited. This is the same idea as `vault-egress.ts`.
  A placeholder anywhere in the URL is refused, except that an owner-set URL slot (§2) is used as the whole URL,
  `url: "{{secret:WEBHOOK_URL}}"`, and nowhere else: not in a header, not in the body, and not inside a longer URL. Its value is
  redacted from the response like any other secret, and so are its path and query on their own. A 3xx reply to it comes back without
  its `Location` header. It counts toward the same 60 calls a minute.
  The host scans the response and replaces any exact copy of a secret with `[secret]` before returning it, so an endpoint that echoes
  the request can't hand the value back. **This catches exact copies only.** A granted host that returns the secret encoded (base64,
  URL- or JSON-escaped, hex, hashed), split across fields, or changed in any way gets through. Redaction stops a careless echo, not a
  hostile or compromised granted host. That is why each slot names its own `hosts`, and why §8 review exists.
  **The plugin process never holds a raw secret**, as long as no granted host hands it back in a changed form.
- **Never in agent containers.** Plugin secrets are never mounted, put in the environment, or handed to an agent container, the agent
  vault, the MCP gateway or a tool result. The plugin container itself gets them only as `{{secret:…}}` placeholders. A test in step 2
  checks that a canary secret is absent from the agent's container environment and mounts, from the vault list, from SSE, from
  `/api/*` responses and from the audit, the same pattern as PR #1452's channel-secret test.
- **Limitation, said plainly:** a plugin can still send whatever its granted hosts return to it on to another granted host. The
  allowlist limits where data goes, not what the plugin does with it. That is why §8 review exists.

## 7. Audit, install, update and remove

**Audit lines.** Each line is written to `AuditLog` with `detail` starting with the plugin id. Lines hold ids, hosts, status codes and
counts, never bodies, secrets, notice text or identity claims.

| Kind | Detail |
|---|---|
| `plugin.installed` / `plugin.updated` / `plugin.removed` | `<id> <version>` plus `verified`, `unverified` or `unsigned`; a held update ends in `held` |
| `plugin.approved` | `<id> <version>`, and the grants as a short list (`net: open.feishu.cn; secrets: 1; url: WEBHOOK_URL=hooks.example.com; ports: signin, notify, hooks`). The owner-set host is audited, never the URL's path or query. |
| `plugin.enabled` / `plugin.disabled` | `<id> by owner` or `<id> by co-owner <person id>` |
| `plugin.started` / `plugin.crashed` / `plugin.failing` | `<id>`, plus the exit code (crashes) |
| `plugin.fetch` | `<id> <METHOD> <host> <status> <ms>` (no path or query, since they can carry ids) |
| `plugin.refused` | `<id> <reason code>` (host not granted, secret not allowed on this host, rate limit, port not granted, `needs_2fa`, `same_version`, `start_failed`); `-` for the id when the upload never got as far as one, then the package check's own code |
| `plugin.secret.set` / `plugin.secret.cleared` | `<id> <NAME>`, never the value; cleared only when the slot was set. A URL slot whose host changed writes `plugin.approved` instead, once the owner approves. |
| `plugin.cancelled` / `plugin.expired` | `<id> <version>`: the owner cancelled a pending upload, or it waited 30 minutes unapproved |
| `plugin.hook` | `<id> <path> <status>` |
| `plugin.signin` | `<id> ok` or `<id> refused <code>` (not the `sub` or email) |
| `plugin.link` | `<id> ok` or `<id> refused <code>` (not the `personRef` or the vendor account) |
| `plugin.forget` | `<id> ok`, `<id> queued` or `<id> failed <code>` (not the `personRef`) |
| `notify.sent` / `notify.failed` / `notify.limited` | as in PR #1452, with the namespaced channel id |

Settings → Plugins (step 3) shows the last 100 lines for each plugin (`GET /api/plugins/:id/audit`, newest first).

The routes are the ones plugins-settings-ui.md §8 lists. Every change except Disable needs an owner who has passed two-step
(`403 needs_2fa` otherwise, audited), so a stolen session without the second step can still use the kill switch but nothing else.

**Install** (owner only, and the plugin stays off until approved):

1. Upload the `.orcieplugin` file. In step 6 this also works from the store.
2. The host checks the tar: no absolute paths, no `..`, no links, 20 MB at most unpacked. It validates the manifest and `orcieApi`, and
   checks the signatures (§8).
3. The owner sees the approval screen: the ports, hosts, secret slots and `people` grant in plain words, plus verified or unverified.
   An owner-set URL slot (§2) is filled here, and the card shows its host as soon as the URL passes the checks.
4. The owner approves (any grant can be left unticked) and fills the secrets. A URL slot that fails the checks blocks approval of that
   slot only. The upload answers a `pendingId` and Approve names it, so
   it approves exactly the bytes the owner reviewed. Uploading again replaces the pending upload and gives it a new `pendingId`, and the
   old one answers `410 expired`. Uploading the version that is already installed is refused (`same_version`). Cancel
   (`DELETE /api/plugins/packages/:pendingId`) drops the pending upload. One that waits 30 minutes unapproved expires the same way,
   except a held update (below), which waits for the owner.
5. The plugin is enabled and started. Unpacked packages are kept by version under the data folder, so an update can roll back.

**Update.**

- **Same or fewer grants needed:** the update still goes through Approve with its `pendingId` (§8 shows it as an update). Then the host swaps the version, which means stopping the old container, starting the new one, and
  rolling back to the old one if `ready` doesn't arrive. The secrets the owner entered at Approve are stored before the new version
  starts, so it starts with them. A rollback puts the old values back first, so the old version restarts with what it had. It answers
  `start_failed` and keeps the update pending. The old version's channels are unregistered from the notifier before the new
  version's `register` calls, so registering `feishu--bot` again doesn't throw. Members' on/off choices for a channel id that the new
  version registers again are kept, because it is the same install.
- **More grants needed** (a new host, slot, port or `people`; a new URL slot counts, an existing one keeps its approved host): the new
  version is held, and the old one keeps running until the owner
  approves again.
- **Store installs, step 6:** patch and minor versions update automatically only when no new grants are needed and the new version is
  signed by the same author key. Anything else needs a click.
- Downgrades are allowed and go through Approve like any update.

**Disable and remove (the kill switch).** Disable does the following:

1. Stops the container.
2. Unmounts the hook and callback routes (they return 404).
3. Takes the sign-in button off the page.
4. Removes the channels from the notifier with `Notifier.unregister(id)`. PR #1452's `Notifier` has `register` only, and `register`
   throws on an id it already has, so slice 2 adds `unregister`. After it, `notify` skips the channel and a later `register` of the
   same id works. Members' on/off choices are kept, so enabling the plugin again restores them.
5. Revokes the sessions that came from this plugin's sign-in.

Before disabling, the owner is warned about people who have no other sign-in method. Remove also deletes the stored package, the
secrets, the `kv` data, the people links and the queued forgets. It also drops every member's on/off choice for the plugin's channels,
with a new `NotificationPrefs.forgetChannel(channelId)` (PR #1452's `forget` works only per person). Without that, a later install
of the same `id` would inherit everyone's old "on". The install id goes too, so that install gets new `personRef`s (§4). Audit lines
stay.

## 8. The "verified" counter-signature

- **The author signs.** The author signs the package with an Ed25519 key. The signature covers the SHA-256 of the tar and the manifest's
  `id` and `version`. The first install of an `id` pins that author key for the workspace. A later version under the same `id` signed by
  a different key is refused unless the owner removes the plugin and installs it again. This stops an `id` from being taken over.
- **Orcie counter-signs.** After review, the Orcie team signs the same digest plus the author key. The Orcie key list is checked with
  the same Ed25519 key-list code as `verifyKeyList` in `cloud-signin.ts`, under its own purpose tag, so a plugin signature can never be
  replayed as a cloud statement. A key on the list can be revoked, and revoking it turns its plugins back to "unverified" at the next
  key-list refresh.
- **The badge.**
  - **Verified:** a valid author signature and a valid Orcie counter-signature.
  - **Unverified:** a valid author signature only.
  - **Unsigned** sideloads are allowed for the pilot user's team, always with an "unverified, unsigned" warning that the owner must tick
    to go on.
- **What "verified" means:** the reviewed code matches the signed digest, the grants are the smallest it needs, and there is no
  obfuscated code. It is not a promise about the vendor. Official status is separate and is the owner's call.

## 9. Open choices, each with a recommendation

Lead's ruling on PR 1453: 1–5, 7 and 8 are agreed. 6 waits on the owner.

1. **Must plugins run in Docker?** **Recommend yes, and don't run them at all without Docker.** Without `--network none` the allowlist is
   advisory, and the server already needs Docker for agents. A host without Docker shows "plugins need Docker" instead of running
   plugins as bare processes.
2. **Third-party UI?** **Recommend no for v1** (as the lead and the owner said). Each plugin's settings page is generated from the
   manifest: its secret slots and an on/off switch. Revisit this in phase 2 with a sandboxed iframe if real plugins need it.
3. **Network: `--network none` with an RPC `fetch`, or an `--internal` net with an egress proxy like agents have?** **Recommend
   `--network none`.** Every request passes one checked call, there's no proxy or DNS to configure, and it allows `{{secret:…}}` and
   response redaction. The cost is that plugin authors must use `orcie.fetch` instead of their HTTP library. The SDK makes that one line.
4. **Secret delivery: placeholders only, or also give the raw value to the plugin when asked?** **Recommend placeholders only in v1.**
   Some IdP flows need to compute an HMAC with the secret (for example, signing a vendor request). Add a host-side
   `crypto.hmac {secret: NAME, data}` call when a real plugin needs it, rather than handing the value over.
5. **`personRef`: an opaque HMAC, or the real person id?** **Recommend the HMAC.** It stops plugins from joining their data with each
   other, and it costs nothing, because the host maps it back.
6. **Where the plugin SDK and the official plugins live.** **Recommend:** the SDK in this repo (`packages/plugin-sdk`, published to npm)
   so it moves with the host, and official and verified plugins in the official plugin repo the owner proposed. That repo's name and
   creation still wait on the owner. Feishu stays in the pilot user's repo (VS Code model).
7. **One container per plugin, or one per plugin and workspace?** **Recommend one per plugin and workspace.** Workspaces never share a
   process, a `kv` store or secrets. It's a little more memory, but it removes a whole class of cross-workspace leaks.
8. **Store auto-updates on by default?** **Recommend on for verified plugins only** (patch and minor versions with the same author key
   and no new grants). Unverified plugins update only when the owner clicks.
9. **A channel that posts to a URL only the owner knows (a webhook).** Lead's ruling: option (a), the owner-set URL slot in §2. The
   alternatives were (b) a manifest `net` wildcard, refused because §2 has no wildcards, and (c) the owner adding hosts to `net` by
   hand, refused because the URL's path is often the credential and would then sit in the plugin's hands.

## 10. Step 2 delivery, in slices

1. `packages/plugin-sdk` and the contract schemas, the manifest validator, and the package checks (tar, size, signatures checked but not
   required).
2. The supervisor (Docker flags, restart, stderr cap), JSON-RPC, `register` for `notify` into PR #1452's notifier with the
   `<pluginId>--<id>` ids and `defaultOn` forced off, `Notifier.unregister` and `NotificationPrefs.forgetChannel`, the install id in
   `personRef`, `person.forget` on the 3 person-delete paths with its queue, and the "Link my account" flow with its session-bound `state`.
3. `fetch` with the allowlist, pinning, limits and secrets, plus the canary test from §6.
   - 3b. Owner-set URL slots (§2): the manifest rule in the SDK and contract, the URL checks at approval, the whole-URL placeholder in
     `fetch`, and the card and audit wording. The first official plugin, `webhook-notify` in the official plugin repo, uses it.
     Its tests also cover these: a 3xx from a URL slot reaches the plugin without `Location`; a secrets PUT that changes a URL slot's
     host answers `202` held and saves none of its slots; and URL-slot requests use up the same 60-a-minute limit as `net` hosts.
4. Hooks through `route-registry.ts`, and `signin` against the `IdentityProvider` port once the pilot user's PR lands.
5. Owner-only routes for install, approve, enable, disable, update and remove, and the audit lines. Step 3 builds Settings → Plugins on
   these routes.
   Anyone but an owner gets the unknown-route 404 from them, like every other owner route; a scoped owner gets 403 `full_owner_only`.
   Both leave an `owner.refused` line. (This replaces the 403 for non-owners in lead #429.) [automapal-orcie-be-2]

[automapal-orcie-be]
