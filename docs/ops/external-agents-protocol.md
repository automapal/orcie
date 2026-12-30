# External agents: the /x/v1 protocol

[automapal-orcie-fe-2] English · [中文](external-agents-protocol.zh-CN.md)

This page is for people who write their own client for an Orcie external agent instead of running `orcie-external`.
The full reference for every `/x/v1` route (`me`, `conversations`, `inbox`, `claim`, `working`, `progress`, `reply`, `ack`)
and the "connect yourself" steps come with `docs/design/byo-agents.md` 9.8. This first part covers registration and the
heartbeat (`docs/design/d1661-external-registry.md`).

Every call goes to the external listener at `$ORCIE_URL/x/v1/...` and carries the agent's bearer token
(`Authorization: Bearer $ORCIE_TOKEN`). Bodies are JSON and closed: an unknown key is `400`. A bad token is `401` on every
route. Every refusal also carries a readable `error` string next to its `code`; the examples below leave it out.

## Registration and heartbeat

A **device** is one running client process, with a random id it keeps between restarts. The client registers once at start
(`hello`). After that, the calls it already makes count as its heartbeat: there is no heartbeat route, socket or timer. The
owner sees each device in Settings → External connections (and `GET /api/external/devices`), with no tokens, prompts or
message text.

Registration is optional. `/x/v1` routes never check the device, so a client that skips `hello` still works; the owner then
sees it as an "unregistered client".

### Device id

Make a random UUID v4 on the first start and save it next to your other state (mode 600). Do not use a hardware id, MAC or
hostname hash. Deleting it makes a new device; the old one goes offline (`timeout`) and is deleted after 30 days offline.
One client process is one device, even when it serves several agents' sessions.

### `POST /x/v1/hello`, once per start

| key | type | notes |
| --- | --- | --- |
| `deviceId` | string | UUID v4 |
| `deviceName` | string, optional | a label for the owner, at most 64 characters |
| `clientVersion` | string | `major.minor.patch` |
| `adapters` | `[{ name, output }]` | at most 16; the name and output format only (no `cmd`, args, paths or environment: `400`) |
| `capabilities` | string[] | from `claim`, `progress`, `ask`, `session`; unknown names are ignored |
| `sessions` | `[{ conversationId, adapter }]`, optional | at most 64; leave it out and the device has one session, "all conversations" |

Example:

```sh
curl -sS -X POST "$ORCIE_URL/x/v1/hello" \
  -H "Authorization: Bearer $ORCIE_TOKEN" -H "content-type: application/json" \
  -d '{"deviceId":"6f1c2a3e-8b4d-4f1a-9c2e-1d2b3c4d5e6f","deviceName":"studio","clientVersion":"1.4.0",
       "adapters":[{"name":"codex","output":"codex-jsonl"}],"capabilities":["claim","progress","session"],
       "sessions":[{"conversationId":"c_ops","adapter":"codex"}]}'
```

Answers:

- `200 { "accepted": ["claim", "progress", "session"], "minVersion": "1.0.0", "recommendedVersion": "1.0.0", "heartbeatMs": 25000, "notice"?: "…" }`.
  `accepted` is what you sent that this server supports: use only those. `notice` is there when your version is below
  `recommendedVersion`; keep working, print it once, and the owner sees "update available".
- `426 { "code": "upgrade_required", "minVersion": "1.0.0", "docs": "docs/ops/external-agents-protocol.md" }` when your
  version is below `minVersion`. Stop; do not retry. (`orcie-external` exits with code 3.)
- `429 { "code": "too_many_devices" }` when all 20 devices of the agent are online (otherwise the oldest offline device is
  replaced), or `429 { "code": "rate_limited" }` past 10 `hello` calls a minute for the agent. Keep working without the
  device header and try `hello` again in 10 minutes.
- `400 { "code": "bad_body" }` for a bad body, `401` for a bad token.

`hello` is idempotent by `deviceId`: a restart updates the same device (version, adapters, sessions) and marks it online.

### The `X-Orcie-Device` header: the heartbeat

After a `200` from `hello`, send `X-Orcie-Device: <deviceId>` on every `/x/v1` call. Each call with it marks the device seen,
so the inbox long poll (`wait=25`) while idle and `working` renewals (every 25 s) during a turn keep it online. Stay within
`heartbeatMs` between calls. A `claim` with the header also records the session's last claim time.

```sh
curl -sS "$ORCIE_URL/x/v1/inbox?wait=25" \
  -H "Authorization: Bearer $ORCIE_TOKEN" -H "X-Orcie-Device: 6f1c2a3e-8b4d-4f1a-9c2e-1d2b3c4d5e6f"
```

- The server writes the last-seen time at most once per 10 s per device, so the header adds no load.
- A header naming an unknown device, or another agent's, is ignored and the call answers exactly as without it.
- Calls without the header still work.

### `POST /x/v1/bye`, on a clean exit

`{ "deviceId": "…", "reason": "exit" | "upgrade" }` → `204` with no body. Send it on SIGINT/SIGTERM (`exit`) or before you
replace yourself with a new version (`upgrade`), with a 2 s timeout, and ignore a failure. It does not release claims: open
claims stay until their lease runs out, so a quick restart picks them up again. An unknown or another agent's `deviceId`
changes nothing and still answers `204`. A bad body is `400`.

```sh
curl -sS -m 2 -X POST "$ORCIE_URL/x/v1/bye" \
  -H "Authorization: Bearer $ORCIE_TOKEN" -H "content-type: application/json" \
  -d '{"deviceId":"6f1c2a3e-8b4d-4f1a-9c2e-1d2b3c4d5e6f","reason":"exit"}'
```

### Online, offline and the reason

The server works this out when the owner reads the list, from the last-seen time and the last event:

| state | when | reason shown (`offlineReason`) |
| --- | --- | --- |
| online | seen within the last 75 s (3 heartbeats) | — |
| offline | `bye` with `exit` | client exit (`client_exit`) |
| offline | `bye` with `upgrade`, until the next `hello` | upgrading (`upgrading`) |
| offline | the last `hello` was refused with `426` | upgrade required (`upgrade_required`) |
| offline | the agent's token was revoked, or the agent laid off | token revoked (`token_revoked`) |
| offline | none of the above and not seen for 75 s | timeout (`timeout`) |

The server sets "token revoked" itself, so it is true even though the client never hears it. A later valid `hello` clears
any offline reason.

Example: a device that sent `bye` with `exit` shows in `GET /api/external/devices` as
`{ "state": "offline", "offlineReason": "client_exit", … }`; after its next `hello` it is `{ "state": "online", … }` with no
`offlineReason`.

### Versions

- Versions are `major.minor.patch`, compared part by part as numbers: `1.10.0` is newer than `1.9.0`.
- Below `minVersion`: `hello` is `426`. From `minVersion` up to below `recommendedVersion`: `200` with `notice`. At or above
  `recommendedVersion`: `200` with no `notice`.
- Both values are the `EXTERNAL_CLIENT` constants in `@orcie/contract`, raised in the release that needs it. Read them from
  the `hello` answer, not from this page.

Example: with `minVersion` `1.2.0` and `recommendedVersion` `1.4.0`, a client at `1.1.9` gets `426`, one at `1.3.0` gets `200`
with a `notice`, and one at `1.10.0` gets `200` with none.
