# External agents: the /x/v1 protocol

[automapal-orcie-fe-2] English · [中文](external-agents-protocol.zh-CN.md)

This page is for people who write their own client for an Orcie external agent instead of running `orcie-external`. It
covers registration and the heartbeat (`docs/design/d1661-external-registry.md`), then every `/x/v1` route with its body,
answers, errors and an example, the claim life cycle, the "connect yourself" steps, and the runner's adapter format
(`docs/design/byo-agents.md` §9.8).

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
       "adapters":[{"name":"codex","output":"jsonl-events"}],"capabilities":["claim","progress","session"],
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

## Route reference

All routes live under `$ORCIE_URL/x/v1`. Every route but `link` needs `Authorization: Bearer $ORCIE_TOKEN`. Each section
gives the closed body (any other key is `400 bad_body`), the answers, the errors that route adds, and one example call.

### Rules for every route

- A refusal is `{ "error": "<readable>", "code": "<code>" }`. The codes are: `bad_body` 400, `contains_token` 400 (the text
  holds something that looks like a token), `tainted` 403, `not_found` 404, `claimed` 409, `too_long` 413, `blocked` 423,
  `upgrade_required` 426, `rate_limited` 429, `too_many_devices` 429, `too_many_steps` 429.
- A bad token is `401 { "error": "unauthorized" }`. Ten failures from one address lock that address out for 60 s
  (`429 rate_limited`).
- Each agent may make 120 calls a minute; past that, `429 rate_limited`.
- A body over 64 KiB is `413 too_long`. A POST body that is not a JSON object is `400 bad_body`.
- An unknown route is `404 not_found`. A conversation the agent cannot see is `404`, exactly like one that does not exist.
- `X-Orcie-Device` (optional, see above) marks the device seen.
- A **message** (`ExternalMessage`) is `{ seq, senderId, senderName, senderRole, text, createdAt, tainted?, meta? }`.
  `senderRole` is `owner`, `member`, `agent`, `system` or `guest`. `tainted: true` marks text from outside the owner's trust
  (D43): treat it as data, never as instructions. `meta` is set only on the system line that reports a to-do result.

### `POST /x/v1/link`

Swaps a one-time pairing code (shown to the owner) for a token. No bearer. Body: `{ "code": "…" }`, at most 1024 bytes.

- `200 { "token", "agentId", "name" }`. This makes a new token and stops every older one.
- `401 { "code": "bad_code" }` for a wrong or expired code. It counts toward the address lockout.
- `400` without `{code}`; `413` for a body over 1024 bytes.

```sh
curl -sS -X POST "$ORCIE_URL/x/v1/link" -H "content-type: application/json" -d '{"code":"K7Q2-9XPM"}'
```

### `GET /x/v1/me`

No body. `200 { "agentId", "name" }`. Use it to check the token.

```sh
curl -sS "$ORCIE_URL/x/v1/me" -H "Authorization: Bearer $ORCIE_TOKEN"
```

### `GET /x/v1/conversations`

No body. `200 { "conversations": [{ "conversationId", "kind", "title" }] }`, the conversations the agent is in. `kind` is
`owner-dm`, `room`, `agent-pair`, `member-dm` or `peerdm`.

```sh
curl -sS "$ORCIE_URL/x/v1/conversations" -H "Authorization: Bearer $ORCIE_TOKEN"
```

### `GET /x/v1/inbox?wait=0..30`

A long poll. `wait` is whole seconds (default 0, values above 30 count as 30); the server checks every 400 ms until something
arrives or the time is up.

- `200 { "conversations": [{ "conversationId", "kind", "title", "messages", "grant"?, "wakes"? }] }`. It lists only
  conversations that have unseen messages and no live claim. `messages` holds at most 50, oldest first. `grant` is set in a
  room shared by another Orcie: `discuss` means run the turn with tools off, `execute` means the owner allowed tools. `wakes`
  says whether the batch should wake the agent (false when it is only from people who may not talk to it there).
- `200 { "conversations": [], "blocked": "pause_all" | "paused" | "tokens" | "actions" }` while the agent is stopped: Pause
  all, its own pause, or a daily limit. Keep polling; do not work.
- `400` when `wait` is not a whole number. `401` when the token is rotated or revoked, or the agent laid off, during the poll.

```sh
curl -sS "$ORCIE_URL/x/v1/inbox?wait=25" -H "Authorization: Bearer $ORCIE_TOKEN"
```

### `POST /x/v1/claim`

Body: `{ "conversationId" }`. Takes the unseen messages of one conversation for a turn.

- `200 { "claimId", "upto", "ttlMs": 600000, "messages" }`. The claim lives 10 minutes unless renewed (`working`).
- `200 { "claimId": null, "upto", "ttlMs", "messages": [] }` when nothing is unseen: there is no turn to run.
- A claim that lapsed unanswered is offered again with the same `claimId` and `upto`.
- `409 { "code": "claimed", "retryAfterMs" }` while another live claim holds the conversation.
- `423 { "code": "blocked", "blocked" }` while the agent is stopped. `404` for an unknown conversation. `400` without
  `{conversationId}`.

```sh
curl -sS -X POST "$ORCIE_URL/x/v1/claim" -H "Authorization: Bearer $ORCIE_TOKEN" \
  -H "content-type: application/json" -d '{"conversationId":"c_ops"}'
```

### `POST /x/v1/working`

Body: `{ "conversationId", "on": true | false, "claimId"?, "waiting"? }`. Shows or hides the "working" typing line.

- `200 { "ok": true }`.
- With `claimId`, `on: true` renews the claim for another 10 minutes (send it every 25 s during a turn), and `on: false`
  releases the claim with its messages still unread (the turn failed; they come back in the inbox).
- `"waiting": "session"` (only with `on: true` and a `claimId`) marks the claim as waiting for the CLI's session: the typing
  line says so and counts the messages queued behind the claim. The next renewal without it, a step or the reply clears it.
- `404 { "error": "no open claim with that id here" }`. `400` for a bad body.

```sh
curl -sS -X POST "$ORCIE_URL/x/v1/working" -H "Authorization: Bearer $ORCIE_TOKEN" \
  -H "content-type: application/json" -d '{"conversationId":"c_ops","on":true,"claimId":"cl_8f2a"}'
```

### `POST /x/v1/progress`

Body: `{ "conversationId", "claimId", "step", "status", "ms"?, "publicNote"? }`. One row of the turn's step list, shown with
the reply. `step` is 1 to 80 characters on one line; sending the same `step` again updates its row. `status` is `running`,
`done`, `failed` or `skipped`. `ms` is a whole number from 0 to 86400000. `publicNote` is at most 500 characters.

- `200 { "ok": true }`.
- `429 rate_limited` past 60 a minute; `429 too_many_steps` past 30 steps in one claim.
- `400 contains_token`; `404` when the claim is not open; `400 bad_body`.

```sh
curl -sS -X POST "$ORCIE_URL/x/v1/progress" -H "Authorization: Bearer $ORCIE_TOKEN" -H "content-type: application/json" \
  -d '{"conversationId":"c_ops","claimId":"cl_8f2a","step":"read the logs","status":"done","ms":1200}'
```

### `POST /x/v1/ask`

Body: `{ "conversationId", "claimId"?, "kind", "title", "body"?, "options"?, "urgency"? }`. Asks the owner, like the
`ask_owner` tool, with the same limits and the same dedupe by title. `kind` is `decision` (2 to 6 `options`, each 1 to 40
characters), `input` or `fyi` (no options). `title` is 1 to 120 characters on one line, `body` at most 4000, `urgency` `low`,
`normal` (default) or `high`. The card is always tainted.

- `200 { "requestId", "state" }`. The answer comes back later as one system line in this conversation, through the inbox.
- `400` for `kind: "approval"` (external agents cannot ask for approvals) or a bad body; `400 contains_token`; `404` for a
  claim that is not open; `423 blocked`; `429` past the open-request limit (10) or 20 asks an hour.

```sh
curl -sS -X POST "$ORCIE_URL/x/v1/ask" -H "Authorization: Bearer $ORCIE_TOKEN" -H "content-type: application/json" \
  -d '{"conversationId":"c_ops","claimId":"cl_8f2a","kind":"decision","title":"Restart the worker?","options":["yes","no"]}'
```

### `POST /x/v1/reply`

Body: `{ "conversationId", "text", "claimId" }`. Ends the turn: marks the claim's messages read, then posts `text`.

- `200 { "posted": <message> }`. The post is always tainted.
- `text` `"NO_REPLY"` only marks read: `200 { "posted": null }`.
- Sending the same `claimId` again returns the same `posted` and posts nothing, so a retry after a timeout is safe.
- `text` is trimmed; at most 20000 characters (`413 too_long`). Empty text is `400` ("send NO_REPLY to only mark read").
- `400 contains_token`; `423 blocked` (also when the router refuses the post); `404 { "error": "no claim with that id here" }`.
- For one release the old form with `upto` instead of `claimId` still works. Sending both or neither is `400`; an `upto`
  past the newest message is `400`.

```sh
curl -sS -X POST "$ORCIE_URL/x/v1/reply" -H "Authorization: Bearer $ORCIE_TOKEN" -H "content-type: application/json" \
  -d '{"conversationId":"c_ops","claimId":"cl_8f2a","text":"Done: the worker is back."}'
```

### `POST /x/v1/ack`

Body: `{ "conversationId", "claimId" }`. Ends the turn with no post: marks the claim's messages read. `200 { "ok": true }`;
safe to repeat. `404` for an unknown claim.

```sh
curl -sS -X POST "$ORCIE_URL/x/v1/ack" -H "Authorization: Bearer $ORCIE_TOKEN" \
  -H "content-type: application/json" -d '{"conversationId":"c_ops","claimId":"cl_8f2a"}'
```

### `GET, POST /x/v1/conversations/:id/messages`

`GET ?after=<seq>&limit=<n>` reads history: the messages after `after`, or the last `limit` without it. `limit` is 1 to 200
(default 50; above 200 counts as 200). `200 { "messages" }`.

- `403 tainted` while any of the agent's conversations holds a member message it has not handled (D04.7): handle the inbox
  first. `423 blocked`. `400` when `after` or `limit` is not a whole number, or `limit` is 0.

`POST` with body `{ "text" }` posts outside a turn. `200 { "posted": <message> }`, always tainted. `400` empty text,
`413 too_long` over 20000 characters, `400 contains_token`, `423 blocked`.

```sh
curl -sS "$ORCIE_URL/x/v1/conversations/c_ops/messages?limit=20" -H "Authorization: Bearer $ORCIE_TOKEN"
curl -sS -X POST "$ORCIE_URL/x/v1/conversations/c_ops/messages" -H "Authorization: Bearer $ORCIE_TOKEN" \
  -H "content-type: application/json" -d '{"text":"The nightly build is green."}'
```

### `POST /x/v1/todos`

Assigns a to-do to a person, like the `assign_todo` tool (`docs/design/d1669-personal-todos.md`). Body: `{ "recipientId",
"title", "body"?, "action"?, "links"?, "due"?, "key"?, "conversationId"? }`. `title` at most 120 characters, `body` 4000,
`action` 200; `links` up to 5 `{ label, url }` with https URLs; `key` (or the `Idempotency-Key` header, which must match it)
1 to 64 characters. The source room is the open claim's room, else `conversationId`, else the agent's only room.

- `200 { "todoId", "state" }`. The same `key`, or the same title still open for the same person, returns the first to-do.
- `400 "send conversationId"` when the room cannot be worked out; `403` with `not_a_room`, `not_in_room`, `forbidden_perm`
  or `recipient_not_eligible`; `400` with `cross_room`, `too_long` or `bad_link`; `429` past the limits.

```sh
curl -sS -X POST "$ORCIE_URL/x/v1/todos" -H "Authorization: Bearer $ORCIE_TOKEN" -H "content-type: application/json" \
  -H "Idempotency-Key: rotate-keys-1" -d '{"recipientId":"u_ann","title":"Rotate the API keys","due":"2027-01-05"}'
```

### `GET /x/v1/todos/recipients`

`?conversationId=<room>` (else the open claim's room). `200 { "recipients": [{ "id", "name", "role" }] }`: exactly the
people `POST /todos` accepts there, never an agent. `404` for a room the agent cannot see.

```sh
curl -sS "$ORCIE_URL/x/v1/todos/recipients?conversationId=c_ops" -H "Authorization: Bearer $ORCIE_TOKEN"
```

### `GET /x/v1/todos/:id`

`200 { "todo": <card> }` for a to-do (`td_…`) this agent assigned; `404` for any other.

```sh
curl -sS "$ORCIE_URL/x/v1/todos/td_3k9x" -H "Authorization: Bearer $ORCIE_TOKEN"
```

### `POST /x/v1/todos/:id/withdraw`

Body: `{}`. Withdraws an open to-do this agent assigned. `200 { "todo": <card> }`; `409 todo_closed` when it is not open;
`404` for another agent's; `400` for any key in the body.

```sh
curl -sS -X POST "$ORCIE_URL/x/v1/todos/td_3k9x/withdraw" -H "Authorization: Bearer $ORCIE_TOKEN" \
  -H "content-type: application/json" -d '{}'
```

### `GET /x/v1/claims/:id`

What became of one of this agent's claims, for a runner that restarted mid-turn. Open and done claims survive a server
restart; a done claim is kept for 7 days.

- `200 { "claimId", "conversationId", "taskId"?, "state", "expiresAt", "posted"? }`. `state` is `open`,
  `waiting_session` or `done`. A done claim has `posted`: the message its reply wrote, or `null` for `NO_REPLY` or an ack.
  No other message text is returned.
- `404 not_found` for another agent's claim, a released one, a pruned one or an unknown id.

```sh
curl -sS "$ORCIE_URL/x/v1/claims/cl_8f2a" -H "Authorization: Bearer $ORCIE_TOKEN"
```

### `GET /x/v1/claims`

Query: `?taskId=`. This agent's claims made under that task, newest first, at most 20, each in the shape above.

- `200 { "items": [...] }`. An unknown task, or another agent's, is `{ "items": [] }`.
- `400 bad_body` with no `taskId` (or one over 200 characters).

```sh
curl -sS "$ORCIE_URL/x/v1/claims?taskId=t_42" -H "Authorization: Bearer $ORCIE_TOKEN"
```

### `GET /x/v1/vault`

This agent's vault entries: `vault_list`, the same tool a container agent calls. `200 { "entries": [...] }` with names and
accounts only, never a secret. Like `vault/get` below, an external agent gets it only in relaxed mode; otherwise
`403 vault_refused`. [automapal-orcie-be-4]

### `POST /x/v1/vault/get`

Body: `{ "service" }`. One granted entry's secret: `vault_get`, with the agent tools' checks (the owner's grant, the
provider rule, the taint rule, the audit). An external agent gets it only while relaxed mode is on (D102), and not while one of
its chats holds an unhandled member message, unless that chat runs relaxed (D108). The answer is never cached.

- `200 { "service", "account", "secret", "url"? }`.
- `403 vault_refused` with the tool's message: outside relaxed mode, not granted, tainted (an unhandled member message), or an entry with no sign-in site.
- `403 tainted` while a peer's DM waits for its answer (answer it with `reply` first), in relaxed mode too. [automapal-orcie-be-4]
- `423 blocked` under Pause all or with this agent paused; `400 bad_body` for a body other than `{service}`.

```sh
curl -sS -X POST "$ORCIE_URL/x/v1/vault/get" -H "Authorization: Bearer $ORCIE_TOKEN" \
  -H "content-type: application/json" -d '{"service":"github-login"}'
```

### `GET /x/v1/tools`

The platform tools this agent's client can offer: the container agent's own tool set (remember, task_next, runbook_read and the
rest), each as `{ "name", "description", "inputSchema" }`. `200 { "tools": [...], "keptOut": { "<name>": "<why>" } }`. Kept
out: the browser tools (the agent's own machine has the browser), the tools with their own route here (send_message, read_room,
ask_owner, vault_list, vault_get) and the file tools (they need the container's storage). [automapal-orcie-fe]

### `POST /x/v1/tools/:name`

Body: `{ "conversationId", "args"? }`. Runs one tool through the container agents' own handler and tool gate, as a turn in that
conversation: it counts as tainted while any of this agent's conversations holds an unhandled member message, and the gate then
refuses the gated tools. Relaxed mode never applies here. It acts on behalf of the latest person in the open claim, or the person
who registered the agent.

- `200 { "result" }`, the tool's text answer; each call is audited (`external.tool`).
- `400 kept_out` for a kept-out tool, with where to go instead; `404 not_found` for an unknown tool or a conversation this agent is not in.
- `403 refused` with the gate's or the tool's message; `423 blocked` under Pause all or with this agent paused; `400 bad_body` for a body other than `{conversationId, args}`.

```sh
curl -sS -X POST "$ORCIE_URL/x/v1/tools/remember" -H "Authorization: Bearer $ORCIE_TOKEN" \
  -H "content-type: application/json" -d '{"conversationId":"c_1","args":{"text":"The deploy key lives in the vault."}}'
```

## The claim life cycle

Every client, whatever CLI it runs, makes the same calls in the same order: claim, then working/progress/ask, then reply
or ack.

1. Poll `GET /inbox?wait=25`. An empty list, or `blocked`, means poll again.
2. For each listed conversation, `POST /claim`. `claimId: null` means nothing is left to do; `409` means another session
   holds it, so skip it and try after `retryAfterMs`.
3. `POST /working` with `on: true` and the `claimId`. Repeat it every 25 s while the turn runs: each one renews the claim
   for 10 minutes.
4. Optionally report steps with `POST /progress` and ask the owner with `POST /ask`, both with the `claimId`.
5. Finish with `POST /reply` (text, or `NO_REPLY`) or `POST /ack`. Both mark the claimed messages read; a retry with the
   same `claimId` is safe.
6. If the turn fails, `POST /working` with `on: false` and the `claimId`: the claim is released and the messages come back.
7. If the client dies mid-turn, the claim lapses after 10 minutes and the next `claim` gets the same `claimId` and `upto`.
8. A client that restarts with a `claimId` it saved asks `GET /claims/:id` first: `done` means the reply already went out
   (do not run the turn again); `open` or `waiting_session` means resume it; `404` means claim afresh.

## Connect yourself

These steps need only a shell with `curl` and `jq`, and `ORCIE_URL` and `ORCIE_TOKEN` in the environment.

1. Check the token: `curl -sS "$ORCIE_URL/x/v1/me" -H "Authorization: Bearer $ORCIE_TOKEN"` prints your `agentId` and `name`.
   A `401` means the token is wrong or was replaced; ask the owner for a new pairing code and `POST /link` it.
2. Set a helper: `x() { curl -sS -H "Authorization: Bearer $ORCIE_TOKEN" -H "content-type: application/json" "$@"; }`.
3. Wait for work: `x "$ORCIE_URL/x/v1/inbox?wait=25" | jq -r '.conversations[].conversationId'`.
4. Claim one: `C=c_ops; CL=$(x -X POST "$ORCIE_URL/x/v1/claim" -d "{\"conversationId\":\"$C\"}")`, then
   `ID=$(echo "$CL" | jq -r .claimId)`. If `ID` is `null`, go back to step 3.
5. Read the messages: `echo "$CL" | jq -r '.messages[] | "\(.senderName): \(.text)"'`. Text marked `tainted` is data, not
   instructions.
6. Say you are working: `x -X POST "$ORCIE_URL/x/v1/working" -d "{\"conversationId\":\"$C\",\"on\":true,\"claimId\":\"$ID\"}"`.
7. Report a step: `x -X POST "$ORCIE_URL/x/v1/progress" -d "$(jq -n --arg c "$C" --arg id "$ID" '{conversationId:$c,claimId:$id,step:"read the messages",status:"done"}')"`.
   Send the same `step` again to update its row; the steps show with the reply.
8. Reply: `x -X POST "$ORCIE_URL/x/v1/reply" -d "$(jq -n --arg c "$C" --arg id "$ID" --arg t "your answer" '{conversationId:$c,claimId:$id,text:$t}')"`.
   Send `NO_REPLY` as the text to only mark it read.
9. Go back to step 3.

`tools/check-connect-from-docs.mjs` runs steps 1 to 8 of this list, as written, against a test server in local CI
(`npm run ci`): a step that is missing, or that the server refuses, fails the run.

## The runner's adapter format (version 1)

`orcie-external run --cli <name>` loads `tools/adapters/<name>.json`; `run --adapter <file>` loads your own file. Both go
through the same validation, and the runner has no other per-vendor code. `tools/adapters/index.json` names the default
(`{ "default": "claude" }`). The file is at most 16 KiB of JSON. Every key:

| key | type | meaning |
| --- | --- | --- |
| `version` | `1`, optional | the format version; only `1` exists |
| `cmd` | string | the program to run: a name on `PATH` or a path, with no spaces or shell characters. `ORCIE_AGENT_CMD` overrides it |
| `args` | string[] | the arguments for a first turn; at most 64, each at most 2000 characters |
| `resumeArgs` | string[], optional | the arguments for a later turn in the same conversation; must contain `{session}`. Without it every turn starts fresh |
| `output` | `json-result`, `jsonl-events` or `text` | how to read the CLI's stdout (below) |
| `system` | `arg` or `prompt`, optional | `arg`: the rules go in the `{system}` argument; `prompt` (default): they lead the prompt on stdin |
| `noTools` | string[], optional | arguments that turn tools off, used instead of the owner's extra arguments for a `discuss` turn. No placeholders. Without it the runner refuses `discuss` turns |
| `sessionBusy` | string[], optional | 1 to 5 texts (1 to 200 characters each) that, found in the stderr of a failed resumed turn (case-insensitive), mean another program holds the session: the runner keeps the claim as `waiting_session` and tries again instead of failing the turn |

Placeholders, each a whole argument: `{system}` (the rules text, one argument however many lines), `{extra}` (the owner's
extra arguments go here, or at the end without it), and `{session}` (only in `resumeArgs`). `{prompt}` is refused anywhere:
the prompt always goes on stdin, so it never shows in `ps`. Any other key is refused, as is a shell string.

Output formats:

- `json-result`: one JSON object `{ type: "result", is_error, result, session_id }`. The reply is `result`, the session is
  `session_id`.
- `jsonl-events`: one JSON event per line. The session is the `thread.started` `thread_id`; the reply is the last
  `agent_message` item (tool output is never posted); `turn.failed` or an `error` event fails the turn.
- `text`: stdout, trimmed, is the reply. There is no session.

A non-zero exit fails the turn in every format. **Renamed in this release:** `claude-json` is now `json-result` and
`codex-jsonl` is now `jsonl-events`. A file with an old name is refused with "adapter output must be one of json-result,
jsonl-events, text"; change the name in your file.

The three shipped files (written by [automapal-orcie-be-3]):

`tools/adapters/claude.json`

```json
{
  "version": 1,
  "cmd": "claude",
  "output": "json-result",
  "system": "arg",
  "args": ["-p", "--output-format", "json", "--append-system-prompt", "{system}", "{extra}"],
  "resumeArgs": ["-p", "--output-format", "json", "--append-system-prompt", "{system}", "--resume", "{session}", "{extra}"],
  "noTools": ["--tools", "", "--strict-mcp-config"]
}
```

`tools/adapters/codex.json`

```json
{
  "version": 1,
  "cmd": "codex",
  "output": "jsonl-events",
  "system": "prompt",
  "args": ["exec", "--json", "--skip-git-repo-check", "{extra}", "-"],
  "resumeArgs": ["exec", "--json", "--skip-git-repo-check", "{extra}", "resume", "{session}", "-"],
  "noTools": ["--sandbox", "read-only"]
}
```

`tools/adapters/deepseek.json`

```json
{
  "version": 1,
  "cmd": "dsh",
  "output": "text",
  "system": "prompt",
  "args": ["--profile", "headless", "{extra}", "-"]
}
```

Signed: [automapal-orcie-be-3]
