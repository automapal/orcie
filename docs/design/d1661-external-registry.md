# D1661: a registry of external connections on the /x/v1 claim heartbeat

Status: proposed. Issue #1661. Related: #1631 (item E), `docs/design/byo-agents.md` 9.2, 9.7, 9.8 and 9.9. Design only; no code
lands with this note. [automapal-orcie-be-2]

## 0. In one paragraph

Today the owner can see that an external agent exists, but not where it runs, which runner version runs it, or whether it is
still there. This note adds a **device**: the computer running `orcie-external`, with its own random id. The runner registers
once at start (`hello`), and from then on the calls it already makes (the inbox long poll and the claim renewals of 9.2/9.7)
count as its heartbeat. There is no second connection, socket or timer. The server keeps one row per device and one row per
agent or session on it, works out "online / offline and why", refuses runners below a minimum version, and shows the list in an
owner-only API and in Settings → External connections, with no tokens, prompts or conversation text.

## 1. What is there now

- An external agent holds a bearer token (`POST /api/agents/external`, `/x/v1/link`). The `/x/v1` routes are `me`,
  `conversations`, `inbox` (long poll, `wait=25`), `claim`, `working`, `progress`, `reply` and `ack`.
- The runner (`tools/orcie-external.mjs`) long-polls the inbox and, during a turn, renews its claim with `working` (every 25 s
  after 9.7). It keeps a state file and exits on a 401 or a signal.
- Nothing records which computer or runner version made a call. A runner that died looks the same as an idle one.

## 2. Device id

- On first start the runner makes a random UUID v4 and saves it in its state file (mode 600, next to the existing `pending`
  map) as `deviceId`. It is not a hardware id, MAC or hostname hash; deleting the state file makes a new device. The old one
  goes offline (`timeout`) and is pruned like any other (section 6).
- An optional `--device-name` (at most 64 characters, default the hostname's first label) is a label for the owner only.
- One runner process is one device. Several agents or `--session` bindings run by that process are **sessions of that device**
  (one device with 3 sessions, not 3 devices). Two runner processes on one computer with separate state files are two devices,
  which is true: each can be stopped alone.

## 3. Protocol

All calls are on `/x/v1`, with the agent's existing bearer token. Bodies are closed (unknown keys are refused, as today).

### 3.1 `POST /x/v1/hello`, once per runner start

```json
{ "deviceId": "6f1c…", "deviceName": "studio", "clientVersion": "1.4.0",
  "adapters": [{ "name": "codex", "output": "jsonl-events" }],
  "capabilities": ["claim", "progress", "ask", "session"],
  "sessions": [{ "conversationId": "c_…", "adapter": "codex" }] }
```

- `adapters[]` holds the adapter's name and output format only: no `cmd`, `args`, paths or environment. At most 16.
- `capabilities[]` comes from a closed list in `@orcie/contract` (`EXTERNAL_CAPABILITIES`); unknown names are ignored, not
  refused, so a newer client can talk to an older server.
- `sessions[]` is optional (at most 64); without `--session` the device has one session, "all conversations".

Answers:
- `200 { accepted: ["claim", "progress"], minVersion: "1.2.0", recommendedVersion: "1.4.0", heartbeatMs: 25000, notice? }`.
  `accepted` is the intersection of what the client sent and what this server supports; the client uses only those.
  `notice` is set when `clientVersion < recommendedVersion`: the client keeps working, prints it once, and the device row shows
  "update available".
- `426 { code: "upgrade_required", minVersion, docs }` when `clientVersion < minVersion`. The runner prints it and exits with
  code 3 (no retry loop). The device row records the refusal (`offline`, reason `upgrade_required`).
- `429 { code: "too_many_devices" }` when all 20 devices of the agent are online (section 6), or
  `{ code: "rate_limited" }` past 10 `hello` a minute. The runner prints it once and keeps working as an unregistered client (no `X-Orcie-Device` header, 3.2),
  since no `/x/v1` route checks the device; it retries `hello` every 10 minutes and registers when a slot is free.
- `400` for a bad body, `401` for a bad token, as on every route.

Versions are `major.minor.patch` compared as numbers. `minVersion` and `recommendedVersion` are constants in
`@orcie/contract` (`EXTERNAL_CLIENT`), raised in the release that needs it; the runner's own version comes from the same
package, so they cannot drift in the repo.

`hello` is idempotent by `deviceId`: a restart updates the same row (version, adapters, sessions) and marks it online.

### 3.2 Heartbeat: the calls the runner already makes

- After `hello`, every `/x/v1` call from the runner carries the header `X-Orcie-Device: <deviceId>`. A call with that header
  updates the device's `lastSeenAt`: the inbox long poll (at most every 25 s while idle) and `working` renewals (every 25 s during
  a turn, 9.7). So the heartbeat interval is at most 30 s without any new call or timer, and heartbeat and lease are the same
  requests (test 3).
- Writes are throttled: `lastSeenAt` is written at most once per 10 s per device (kept in memory between writes), so the
  heartbeat adds no load beyond one small update.
- A header naming a device that is not this agent's (or unknown) is ignored for the registry and the call still works; the
  client is told nothing, so device ids cannot be probed.
- Calls without the header (old runners, a hand-written client) still work. Their agent shows as "unregistered client" with
  the last call time, until it sends `hello`.

### 3.3 `POST /x/v1/bye`, on a clean exit

`{ deviceId, reason: "exit" | "upgrade" }` -> `204`. The runner sends it on SIGINT/SIGTERM and before it replaces itself in an
upgrade, with a 2 s timeout; a failure is ignored. It does not release claims: open claims stay open until their TTL, so a
quick restart picks them up again (9.7).

### 3.4 Online, offline and the reason

The server works out the state when it is read, from `lastSeenAt` and the last event, with no timer:

| state | when | reason shown |
| --- | --- | --- |
| online | last seen within 3 heartbeats (75 s, i.e. 3 missed) | — |
| offline | `bye` with `exit` | client exit |
| offline | `bye` with `upgrade`, until the next `hello` | upgrading |
| offline | the last `hello` was refused with `426` | upgrade required |
| offline | the agent's token was revoked or the agent laid off | token revoked |
| offline | none of the above and not seen for 75 s | timeout |

"Token revoked" is set **by the server** when it revokes the token (it already writes `external.token_revoked` to the audit),
so the reason is true even though the client never hears it. A later valid `hello` clears any offline reason.

## 4. Storage

Two tables in the normal migrations:

- `external_devices(id, agent_id, name, client_version, adapters_json, capabilities_json, first_seen_at, last_seen_at,
  last_hello_at, offline_reason, offline_at)`. `id` is the client's `deviceId`, unique per agent (`(agent_id, id)` is the key,
  so two agents cannot collide or take over each other's row).
- `external_device_sessions(agent_id, device_id, conversation_id, adapter, last_claim_at)`, replaced on each `hello`;
  `last_claim_at` is set by `claim` when the header is present, so each session shows its last work.

Nothing in either table is a secret, a prompt, a path or message text. A device that has been offline for 30 days is deleted
(with its sessions) by the existing daily prune; laying off the agent deletes its devices.

## 5. Owner API and Settings

- `GET /api/external/devices?cursor=<opaque>&limit=1..100` (default 50), owner only (the same check as `GET /api/external`;
  a scoped owner sees the devices of the agents they hold, D153). Answer:
  `{ items: [{ deviceId, name, agentId, agentName, clientVersion, updateAvailable, state, offlineReason?, lastSeenAt,
  firstSeenAt, adapters: [{name, output}], sessions: [{conversationId, conversationTitle, adapter, lastClaimAt}] }],
  nextCursor? }`, ordered by `lastSeenAt` descending, then id. The cursor is opaque and stable under inserts.
- Settings → External connections: one row per device (name, agent, version with an "update available" badge, online or
  offline with the reason, last seen as relative time), expandable to its sessions; paging by the cursor. No action buttons in
  this slice; revoking stays on the agent's page.
- The item shape is a closed schema in `@orcie/contract`, so no field can be added without a test seeing it (test 7).

## 6. Trust

- Every call uses the agent's existing token; `hello` and `bye` cannot touch another agent's devices (key includes `agent_id`).
- The registry only describes; it grants nothing. A refused `hello` (426) refuses the runner, but `/x/v1` routes do not check
  the device, so the heartbeat cannot become a second way in or a way to lock someone out.
- `deviceName` and adapter names are shown to the owner as text (escaped, length-limited, control characters removed).
- Abuse limits: at most 20 devices per agent (the oldest offline one is replaced; if all 20 are online, `429`), `hello` at most
  10 per minute per agent.

## 7. Tests first

Server (`external-api.test.ts`, fake clock) and runner (`tools/orcie-external.test.mjs`, fake server):

1. `hello` with a full body -> `200` with `accepted` = intersection, `minVersion`, `recommendedVersion`; unknown capabilities
   ignored; an extra key -> `400`; adapters with a `cmd` key -> `400`.
2. Versions: below min -> `426 upgrade_required`, the runner exits 3 without retrying and the row shows "upgrade required";
   between min and recommended -> `200` with `notice`, the runner keeps working and prints it once; `1.10.0 > 1.9.0`.
   With 20 devices online, a 21st `hello` is `429 too_many_devices`: that runner still claims and replies without the header,
   prints the notice once, retries after 10 min (fake clock) and registers once one device sent `bye`.
3. Heartbeat is the lease: an idle runner makes only inbox polls and a busy one only `working` renewals, and the device stays
   online for 2 h (fake clock) with no other route called. The fake server counts routes; there is no `/heartbeat` route and
   no second connection.
4. Three missed heartbeats -> `offline`, reason `timeout`, at 75 s and not at 50 s; `bye exit` -> "client exit"; `bye upgrade`
   then `hello` -> online; revoking the token -> "token revoked" with no client call.
5. One runner with three `--session` bindings -> one device with three sessions in the API.
6. Another agent's `deviceId` in `X-Orcie-Device` or `bye` changes nothing and the call answers as if the header were absent.
7. `GET /api/external/devices`: paging (120 devices, limit 50 -> 50, 50, 20, stable under an insert between pages); non-owner
   -> `403`; a scoped owner sees only their agents' devices. A planted token, a prompt and message text in the agent's data
   never appear in the response (search the JSON for them).
8. `lastSeenAt` is written at most once per 10 s per device under 100 calls a second.
9. An old runner without `hello` still works and shows as "unregistered client".
10. Prune: offline for 31 days -> deleted; laying off the agent deletes its devices.

## 8. Docs

`docs/ops/external-agents-protocol.md` and `.zh-CN.md` (from 9.8) get a "Registration and heartbeat" section: `hello`, `bye`,
the header, the state table in 3.4 and the version rules, with one example call each, enough for a third-party client to
implement it without reading the runner. The docs check of 9.8 test 3 covers `/hello` and `/bye` like every other route.

## 9. Slices

1. Contract (`EXTERNAL_CAPABILITIES`, `EXTERNAL_CLIENT`, the item schema), tables, `hello`/`bye`, the header and the state
   rule, with tests 1–6 and 8–10.
2. The runner: `deviceId` in the state file, `hello` at start, the header, `bye` on exit, exit 3 on `426`.
3. `GET /api/external/devices` and the Settings page, test 7, and the protocol docs in both languages.
