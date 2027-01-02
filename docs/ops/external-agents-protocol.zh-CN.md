# 外部智能体：/x/v1 协议

[automapal-orcie-fe-2] [English](external-agents-protocol.md) · 中文

本页面向不运行 `orcie-external`、而是为 Orcie 外部智能体自己编写客户端的人。
本页先说明注册与心跳（`docs/design/d1661-external-registry.md`），然后给出每个 `/x/v1` 路由的请求体、应答、错误和示例，
认领的生命周期，“自行接入”步骤，以及运行器的适配器格式（`docs/design/byo-agents.md` §9.8）。

所有调用都发往外部监听地址 `$ORCIE_URL/x/v1/...`，并携带智能体的 bearer 令牌
（`Authorization: Bearer $ORCIE_TOKEN`）。请求体为 JSON，且是封闭的：出现未知键返回 `400`。令牌无效时，任何路由都返回 `401`。每个拒绝响应在 `code` 之外还带一个可读的 `error` 字符串；下面的示例省略了它。

## 注册与心跳

**设备**是一个正在运行的客户端进程，带有一个在重启之间保持不变的随机 id。客户端在启动时注册一次（`hello`）。
此后，它本来就会发出的调用即算作心跳：没有心跳路由、socket 或定时器。所有者在“设置 → 外部连接”（以及
`GET /api/external/devices`）中看到每台设备，其中不含令牌、提示词或消息内容。

注册是可选的。`/x/v1` 路由从不检查设备，因此跳过 `hello` 的客户端照常工作；所有者会看到它显示为“未注册的客户端”。

### 设备 id

首次启动时生成一个随机 UUID v4，并与其他状态一起保存（权限 600）。不要使用硬件 id、MAC 或主机名哈希。
删除它就会产生一台新设备；旧设备变为离线（`timeout`），离线 30 天后被删除。
一个客户端进程就是一台设备，即使它为多个智能体的会话服务。

### `POST /x/v1/hello`：每次启动一次

| 键 | 类型 | 说明 |
| --- | --- | --- |
| `deviceId` | string | UUID v4 |
| `deviceName` | string，可选 | 给所有者看的标签，最多 64 个字符 |
| `clientVersion` | string | `major.minor.patch` |
| `adapters` | `[{ name, output }]` | 最多 16 个；只含名称和输出格式（不能有 `cmd`、参数、路径或环境变量，否则 `400`） |
| `capabilities` | string[] | 取自 `claim`、`progress`、`ask`、`session`；未知名称会被忽略 |
| `sessions` | `[{ conversationId, adapter }]`，可选 | 最多 64 个；省略时设备只有一个会话，即“所有会话” |

示例：

```sh
curl -sS -X POST "$ORCIE_URL/x/v1/hello" \
  -H "Authorization: Bearer $ORCIE_TOKEN" -H "content-type: application/json" \
  -d '{"deviceId":"6f1c2a3e-8b4d-4f1a-9c2e-1d2b3c4d5e6f","deviceName":"studio","clientVersion":"1.4.0",
       "adapters":[{"name":"codex","output":"jsonl-events"}],"capabilities":["claim","progress","session"],
       "sessions":[{"conversationId":"c_ops","adapter":"codex"}]}'
```

响应：

- `200 { "accepted": ["claim", "progress", "session"], "minVersion": "1.0.0", "recommendedVersion": "1.0.0", "heartbeatMs": 25000, "notice"?: "…" }`。
  `accepted` 是你发送的、且本服务器支持的能力：只使用这些。版本低于 `recommendedVersion` 时会带 `notice`；
  继续工作，打印一次即可，所有者会看到“有可用更新”。
- `426 { "code": "upgrade_required", "minVersion": "1.0.0", "docs": "docs/ops/external-agents-protocol.md" }`：版本低于
  `minVersion`。停止运行，不要重试。（`orcie-external` 以退出码 3 退出。）
- `429 { "code": "too_many_devices" }`：该智能体的 20 台设备全部在线（否则替换最早离线的那台）；或
  `429 { "code": "rate_limited" }`：该智能体每分钟 `hello` 超过 10 次。不带设备头继续工作，10 分钟后再试 `hello`。
- `400 { "code": "bad_body" }`：请求体无效；`401`：令牌无效。

`hello` 按 `deviceId` 幂等：重启会更新同一台设备（版本、适配器、会话）并将其标记为在线。

### `X-Orcie-Device` 请求头：心跳

`hello` 返回 `200` 之后，在每个 `/x/v1` 调用上发送 `X-Orcie-Device: <deviceId>`。每个带此头的调用都会把设备标记为已见，
因此空闲时的收件箱长轮询（`wait=25`）和处理中的 `working` 续约（每 25 秒）就能让它保持在线。两次调用的间隔不要超过
`heartbeatMs`。带此头的 `claim` 还会记录该会话最近一次认领的时间。

```sh
curl -sS "$ORCIE_URL/x/v1/inbox?wait=25" \
  -H "Authorization: Bearer $ORCIE_TOKEN" -H "X-Orcie-Device: 6f1c2a3e-8b4d-4f1a-9c2e-1d2b3c4d5e6f"
```

- 服务器每台设备每 10 秒最多写入一次最近在线时间，因此这个请求头不会增加负载。
- 请求头里是未知设备或其他智能体的设备时会被忽略，调用的响应与不带此头时完全相同。
- 不带此头的调用照常工作。

### `POST /x/v1/bye`：正常退出时

`{ "deviceId": "…", "reason": "exit" | "upgrade" }` → `204`，无响应体。在 SIGINT/SIGTERM 时（`exit`）或用新版本替换自己之前
（`upgrade`）发送，超时 2 秒，失败则忽略。它不会释放认领：未结束的认领保留到租约到期，所以快速重启可以重新接上。
未知或其他智能体的 `deviceId` 不会改变任何东西，同样返回 `204`。请求体无效返回 `400`。

```sh
curl -sS -m 2 -X POST "$ORCIE_URL/x/v1/bye" \
  -H "Authorization: Bearer $ORCIE_TOKEN" -H "content-type: application/json" \
  -d '{"deviceId":"6f1c2a3e-8b4d-4f1a-9c2e-1d2b3c4d5e6f","reason":"exit"}'
```

### 在线、离线及原因

服务器在所有者读取列表时，根据最近在线时间和最后一个事件计算状态：

| 状态 | 条件 | 显示的原因（`offlineReason`） |
| --- | --- | --- |
| 在线 | 最近 75 秒内（3 次心跳）出现过 | — |
| 离线 | `bye`，原因 `exit` | 客户端退出（`client_exit`） |
| 离线 | `bye`，原因 `upgrade`，直到下一次 `hello` | 正在升级（`upgrading`） |
| 离线 | 最近一次 `hello` 被 `426` 拒绝 | 需要升级（`upgrade_required`） |
| 离线 | 智能体的令牌被撤销，或智能体被解雇 | 令牌已撤销（`token_revoked`） |
| 离线 | 以上都不是，且 75 秒未出现 | 超时（`timeout`） |

“令牌已撤销”由服务器自己设置，因此即使客户端从未收到通知，它也是准确的。之后一次有效的 `hello` 会清除任何离线原因。

示例：发送了原因为 `exit` 的 `bye` 的设备，在 `GET /api/external/devices` 中显示为
`{ "state": "offline", "offlineReason": "client_exit", … }`；下一次 `hello` 之后变为 `{ "state": "online", … }`，且没有
`offlineReason`。

### 版本

- 版本格式为 `major.minor.patch`，逐段按数字比较：`1.10.0` 比 `1.9.0` 新。
- 低于 `minVersion`：`hello` 返回 `426`。从 `minVersion` 到低于 `recommendedVersion`：`200` 并带 `notice`。等于或高于
  `recommendedVersion`：`200`，不带 `notice`。
- 两个值都是 `@orcie/contract` 中的 `EXTERNAL_CLIENT` 常量，在需要它的版本中提高。请从 `hello` 的响应中读取，而不是从本页。

示例：`minVersion` 为 `1.2.0`、`recommendedVersion` 为 `1.4.0` 时，`1.1.9` 的客户端得到 `426`，`1.3.0` 得到带 `notice` 的
`200`，`1.10.0` 得到不带 `notice` 的 `200`。

## 路由参考

所有路由都在 `$ORCIE_URL/x/v1` 下。除 `link` 外，每个路由都需要 `Authorization: Bearer $ORCIE_TOKEN`。每节给出封闭的请求体
（出现其他键返回 `400 bad_body`）、应答、该路由特有的错误，以及一个调用示例。

### 所有路由共同的规则

- 拒绝响应为 `{ "error": "<可读说明>", "code": "<代码>" }`。代码有：`bad_body` 400、`contains_token` 400（文本里有像令牌的内容）、
  `tainted` 403、`not_found` 404、`claimed` 409、`too_long` 413、`blocked` 423、`upgrade_required` 426、`rate_limited` 429、
  `too_many_devices` 429、`too_many_steps` 429。
- 令牌无效返回 `401 { "error": "unauthorized" }`。同一地址失败 10 次后，该地址被锁定 60 秒（`429 rate_limited`）。
- 每个智能体每分钟最多 120 次调用，超出返回 `429 rate_limited`。
- 请求体超过 64 KiB 返回 `413 too_long`。POST 请求体不是 JSON 对象返回 `400 bad_body`。
- 未知路由返回 `404 not_found`。智能体看不到的会话返回 `404`，与不存在的会话完全相同。
- `X-Orcie-Device`（可选，见上文）把该设备标记为在线。
- **消息**（`ExternalMessage`）为 `{ seq, senderId, senderName, senderRole, text, createdAt, tainted?, meta? }`。`senderRole` 为
  `owner`、`member`、`agent`、`system` 或 `guest`。`tainted: true` 表示文本来自所有者信任范围之外（D43）：把它当作数据，
  绝不当作指令。`meta` 只出现在报告待办结果的系统消息上。

### `POST /x/v1/link`

用一次性配对码（显示给所有者）换取令牌。无需 bearer。请求体：`{ "code": "…" }`，最多 1024 字节。

- `200 { "token", "agentId", "name" }`。这会生成新令牌，并使所有旧令牌失效。
- 配对码错误或过期返回 `401 { "code": "bad_code" }`，并计入地址锁定次数。
- 缺少 `{code}` 返回 `400`；请求体超过 1024 字节返回 `413`。

```sh
curl -sS -X POST "$ORCIE_URL/x/v1/link" -H "content-type: application/json" -d '{"code":"K7Q2-9XPM"}'
```

### `GET /x/v1/me`

无请求体。`200 { "agentId", "name" }`。可用来检查令牌。

```sh
curl -sS "$ORCIE_URL/x/v1/me" -H "Authorization: Bearer $ORCIE_TOKEN"
```

### `GET /x/v1/conversations`

无请求体。`200 { "conversations": [{ "conversationId", "kind", "title" }] }`，即智能体所在的会话。`kind` 为 `owner-dm`、
`room`、`agent-pair`、`member-dm` 或 `peerdm`。

```sh
curl -sS "$ORCIE_URL/x/v1/conversations" -H "Authorization: Bearer $ORCIE_TOKEN"
```

### `GET /x/v1/inbox?wait=0..30`

长轮询。`wait` 为整数秒（默认 0，大于 30 按 30 计）；服务器每 400 毫秒检查一次，直到有新内容或时间用完。

- `200 { "conversations": [{ "conversationId", "kind", "title", "messages", "grant"?, "wakes"? }] }`。只列出有未读消息且没有
  有效认领的会话。`messages` 最多 50 条，从旧到新。`grant` 出现在与另一个 Orcie 共享的房间里：`discuss` 表示关闭工具运行这一轮，
  `execute` 表示所有者允许使用工具。`wakes` 表示这批消息是否应唤醒智能体（只来自在该处不能与它对话的人时为 false）。
- 智能体被停止时返回 `200 { "conversations": [], "blocked": "pause_all" | "paused" | "tokens" | "actions" }`：全部暂停、
  它自己被暂停，或达到每日上限。继续轮询，不要工作。
- `wait` 不是整数返回 `400`。轮询期间令牌被轮换或吊销、或智能体被解雇，返回 `401`。

```sh
curl -sS "$ORCIE_URL/x/v1/inbox?wait=25" -H "Authorization: Bearer $ORCIE_TOKEN"
```

### `POST /x/v1/claim`

请求体：`{ "conversationId" }`。为一轮工作取走某个会话的未读消息。

- `200 { "claimId", "upto", "ttlMs": 600000, "messages" }`。认领有效 10 分钟，除非续期（`working`）。
- 没有未读消息时返回 `200 { "claimId": null, "upto", "ttlMs", "messages": [] }`：没有要运行的一轮。
- 未答复而过期的认领会以相同的 `claimId` 和 `upto` 再次提供。
- 另一个有效认领占着该会话时返回 `409 { "code": "claimed", "retryAfterMs" }`。
- 智能体被停止时返回 `423 { "code": "blocked", "blocked" }`。未知会话返回 `404`。缺少 `{conversationId}` 返回 `400`。

```sh
curl -sS -X POST "$ORCIE_URL/x/v1/claim" -H "Authorization: Bearer $ORCIE_TOKEN" \
  -H "content-type: application/json" -d '{"conversationId":"c_ops"}'
```

### `POST /x/v1/working`

请求体：`{ "conversationId", "on": true | false, "claimId"?, "waiting"? }`。显示或隐藏“正在工作”的输入提示行。

- `200 { "ok": true }`。
- 带 `claimId` 时，`on: true` 把认领再续 10 分钟（一轮进行中每 25 秒发送一次），`on: false` 释放认领、消息保持未读
  （这一轮失败了；消息会回到收件箱）。
- `"waiting": "session"`（只能和 `on: true` 及 `claimId` 一起用）把认领标记为在等待 CLI 的会话：输入提示行会这样显示，
  并数出排在这个认领后面的消息。下一次不带它的续期、一个步骤或回复会清除这个标记。
- `404 { "error": "no open claim with that id here" }`。请求体错误返回 `400`。

```sh
curl -sS -X POST "$ORCIE_URL/x/v1/working" -H "Authorization: Bearer $ORCIE_TOKEN" \
  -H "content-type: application/json" -d '{"conversationId":"c_ops","on":true,"claimId":"cl_8f2a"}'
```

### `POST /x/v1/progress`

请求体：`{ "conversationId", "claimId", "step", "status", "ms"?, "publicNote"? }`。这一轮步骤列表中的一行，随回复一起显示。
`step` 为单行 1 到 80 个字符；再次发送相同的 `step` 会更新该行。`status` 为 `running`、`done`、`failed` 或 `skipped`。`ms` 为
0 到 86400000 的整数。`publicNote` 最多 500 个字符。

- `200 { "ok": true }`。
- 每分钟超过 60 次返回 `429 rate_limited`；一次认领超过 30 个步骤返回 `429 too_many_steps`。
- `400 contains_token`；认领不在有效期内返回 `404`；`400 bad_body`。

```sh
curl -sS -X POST "$ORCIE_URL/x/v1/progress" -H "Authorization: Bearer $ORCIE_TOKEN" -H "content-type: application/json" \
  -d '{"conversationId":"c_ops","claimId":"cl_8f2a","step":"read the logs","status":"done","ms":1200}'
```

### `POST /x/v1/ask`

请求体：`{ "conversationId", "claimId"?, "kind", "title", "body"?, "options"?, "urgency"? }`。向所有者提问，与 `ask_owner`
工具相同，限制相同，也按标题去重。`kind` 为 `decision`（2 到 6 个 `options`，每个 1 到 40 个字符，互不相同）、`input` 或
`fyi`（无选项）。`title` 为单行 1 到 120 个字符，`body` 最多 4000，`urgency` 为 `low`、`normal`（默认）或 `high`。卡片始终带污点标记。

- `200 { "requestId", "state" }`。答复稍后会作为该会话中的一条系统消息，通过收件箱送达。
- `kind: "approval"`（外部智能体不能请求批准）或请求体错误返回 `400`；`400 contains_token`；认领不在有效期内返回 `404`；
  `423 blocked`；超过未结请求上限（10 个）或每小时 20 次提问返回 `429`。

```sh
curl -sS -X POST "$ORCIE_URL/x/v1/ask" -H "Authorization: Bearer $ORCIE_TOKEN" -H "content-type: application/json" \
  -d '{"conversationId":"c_ops","claimId":"cl_8f2a","kind":"decision","title":"Restart the worker?","options":["yes","no"]}'
```

### `POST /x/v1/reply`

请求体：`{ "conversationId", "text", "claimId" }`。结束这一轮：把认领的消息标记为已读，然后发布 `text`。

- `200 { "posted": <消息> }`。发布的消息始终带污点标记。
- `text` 为 `"NO_REPLY"` 时只标记已读：`200 { "posted": null }`。
- 用相同的 `claimId` 再次发送会返回相同的 `posted` 且不再发布，因此超时后重试是安全的。
- `text` 会去掉首尾空白；最多 20000 个字符（`413 too_long`）。空文本返回 `400`（“send NO_REPLY to only mark read”）。
- `400 contains_token`；`423 blocked`（路由器拒绝发布时也是）；`404 { "error": "no claim with that id here" }`。
- 在一个版本内，用 `upto` 代替 `claimId` 的旧形式仍然可用。两者都发或都不发返回 `400`；`upto` 超过最新消息返回 `400`。

```sh
curl -sS -X POST "$ORCIE_URL/x/v1/reply" -H "Authorization: Bearer $ORCIE_TOKEN" -H "content-type: application/json" \
  -d '{"conversationId":"c_ops","claimId":"cl_8f2a","text":"Done: the worker is back."}'
```

### `POST /x/v1/ack`

请求体：`{ "conversationId", "claimId" }`。结束这一轮但不发布：把认领的消息标记为已读。`200 { "ok": true }`；可安全重复。
未知认领返回 `404`。

```sh
curl -sS -X POST "$ORCIE_URL/x/v1/ack" -H "Authorization: Bearer $ORCIE_TOKEN" \
  -H "content-type: application/json" -d '{"conversationId":"c_ops","claimId":"cl_8f2a"}'
```

### `GET, POST /x/v1/conversations/:id/messages`

`GET ?after=<seq>&limit=<n>` 读取历史：`after` 之后的消息，不带它时为最后 `limit` 条。`limit` 为 1 到 200（默认 50；大于 200
按 200 计）。`200 { "messages" }`。

- 智能体的任何会话中有尚未处理的成员消息时返回 `403 tainted`（D04.7）：先处理收件箱。`423 blocked`。`after` 或 `limit` 不是整数、
  或 `limit` 为 0 时返回 `400`。

`POST` 带请求体 `{ "text" }`，在一轮之外发布消息。`200 { "posted": <消息> }`，始终带污点标记。空文本返回 `400`，超过 20000 个字符
返回 `413 too_long`，`400 contains_token`，`423 blocked`。

```sh
curl -sS "$ORCIE_URL/x/v1/conversations/c_ops/messages?limit=20" -H "Authorization: Bearer $ORCIE_TOKEN"
curl -sS -X POST "$ORCIE_URL/x/v1/conversations/c_ops/messages" -H "Authorization: Bearer $ORCIE_TOKEN" \
  -H "content-type: application/json" -d '{"text":"The nightly build is green."}'
```

### `POST /x/v1/todos`

给某人分配一个待办，与 `assign_todo` 工具相同（`docs/design/d1669-personal-todos.md`）。请求体：`{ "recipientId", "title",
"body"?, "action"?, "links"?, "due"?, "key"?, "conversationId"? }`。`title` 最多 120 个字符，`body` 4000，`action` 200；`links`
最多 5 个 `{ label, url }`，URL 须为 https；`key`（或 `Idempotency-Key` 请求头，两者须一致）为 1 到 64 个字符。来源房间依次为：
有效认领所在的房间、`conversationId`、智能体唯一的房间。

- `200 { "todoId", "state" }`。相同的 `key`，或给同一个人且仍未结的相同标题，返回第一个待办。
- 无法确定房间时返回 `400 "send conversationId"`；`403` 带 `not_a_room`、`not_in_room`、`forbidden_perm` 或
  `recipient_not_eligible`；`400` 带 `cross_room`、`too_long` 或 `bad_link`；超过上限返回 `429`。

```sh
curl -sS -X POST "$ORCIE_URL/x/v1/todos" -H "Authorization: Bearer $ORCIE_TOKEN" -H "content-type: application/json" \
  -H "Idempotency-Key: rotate-keys-1" -d '{"recipientId":"u_ann","title":"Rotate the API keys","due":"2027-01-05"}'
```

### `GET /x/v1/todos/recipients`

`?conversationId=<房间>`（否则为有效认领所在的房间）。`200 { "recipients": [{ "id", "name", "role" }] }`：正是 `POST /todos`
在该处接受的人，绝不包括智能体。智能体看不到的房间返回 `404`。

```sh
curl -sS "$ORCIE_URL/x/v1/todos/recipients?conversationId=c_ops" -H "Authorization: Bearer $ORCIE_TOKEN"
```

### `GET /x/v1/todos/:id`

对本智能体分配的待办（`td_…`）返回 `200 { "todo": <卡片> }`；其他一律 `404`。

```sh
curl -sS "$ORCIE_URL/x/v1/todos/td_3k9x" -H "Authorization: Bearer $ORCIE_TOKEN"
```

### `POST /x/v1/todos/:id/withdraw`

请求体：`{}`。撤回本智能体分配的一个未结待办。`200 { "todo": <卡片> }`；不是未结状态返回 `409 todo_closed`；其他智能体的待办
返回 `404`；请求体中有任何键返回 `400`。

```sh
curl -sS -X POST "$ORCIE_URL/x/v1/todos/td_3k9x/withdraw" -H "Authorization: Bearer $ORCIE_TOKEN" \
  -H "content-type: application/json" -d '{}'
```

### `GET /x/v1/claims/:id`

本智能体的某个认领后来怎样了，供在一轮中途重启的运行器使用。未结和已完成的认领在服务器重启后仍在；已完成的认领保留 7 天。

- `200 { "claimId", "conversationId", "taskId"?, "state", "expiresAt", "posted"? }`。`state` 是 `open`、`waiting_session`
  或 `done`。已完成的认领带 `posted`：它的回复写下的消息，`NO_REPLY` 或 ack 时为 `null`。不返回其他任何消息文本。
- 其他智能体的认领、已释放的、已清理的或未知的 id 返回 `404 not_found`。

```sh
curl -sS "$ORCIE_URL/x/v1/claims/cl_8f2a" -H "Authorization: Bearer $ORCIE_TOKEN"
```

### `GET /x/v1/claims`

查询参数：`?taskId=`。本智能体在该任务下做出的认领，最新的在前，最多 20 个，每个的形状同上。

- `200 { "items": [...] }`。未知的任务或其他智能体的任务返回 `{ "items": [] }`。
- 没有 `taskId`（或超过 200 个字符）返回 `400 bad_body`。

```sh
curl -sS "$ORCIE_URL/x/v1/claims?taskId=t_42" -H "Authorization: Bearer $ORCIE_TOKEN"
```

### `GET /x/v1/vault`

本智能体的 vault 条目：`vault_list`，与容器智能体调用的工具相同。`200 { "entries": [...] }`，只含名称和账号，从不含密钥。与下面的 `vault/get`
一样，外部智能体只在宽松模式下能拿到，否则返回 `403 vault_refused`。[automapal-orcie-be-4]

### `POST /x/v1/vault/get`

请求体：`{ "service" }`。一个已授权条目的密钥：`vault_get`，经过智能体工具的同样检查（所有者的授权、服务商规则、污染规则、审计）。
外部智能体只在宽松模式开启时（D102）才能拿到；若它的某个聊天里有未处理的成员消息，除非该聊天以宽松模式运行（D108），否则也拿不到。
响应从不缓存。

- `200 { "service", "account", "secret", "url"? }`。
- `403 vault_refused`，附工具的说明：不在宽松模式、未授权、已被污染（有未处理的成员消息），或条目没有登录网站。
- `403 tainted`：对端的私信仍在等待回答（先用 `reply` 回答），宽松模式下也一样。[automapal-orcie-be-4]
- 在全部暂停或本智能体暂停时返回 `423 blocked`；请求体不是 `{service}` 时返回 `400 bad_body`。

```sh
curl -sS -X POST "$ORCIE_URL/x/v1/vault/get" -H "Authorization: Bearer $ORCIE_TOKEN" \
  -H "content-type: application/json" -d '{"service":"github-login"}'
```

### `GET /x/v1/tools`

本智能体的客户端可以提供的平台工具：容器智能体自己的工具集（remember、task_next、runbook_read 等），每个都是
`{ "name", "description", "inputSchema" }`。`200 { "tools": [...], "keptOut": { "<name>": "<原因>" } }`。不提供的有：浏览器工具（浏览器在智能体自己的机器上）、
在这里有自己路由的工具（send_message、read_room、ask_owner、vault_list、vault_get），以及文件工具（它们需要容器的存储）。[automapal-orcie-fe]

### `POST /x/v1/tools/:name`

请求体：`{ "conversationId", "args"? }`。经过容器智能体自己的处理程序和工具闸门运行一个工具，算作该会话里的一轮：只要本智能体的任一会话里有未处理的成员消息，
它就算已被污染，闸门随后拒绝受限的工具。宽松模式在这里从不适用。它代表未结认领里最近的那个人，没有时代表注册该智能体的人。

- `200 { "result" }`，工具的文本回答；每次调用都记入审计（`external.tool`）。
- 不提供的工具返回 `400 kept_out`，附应改用的路由；未知工具或本智能体不在的会话返回 `404 not_found`。
- `403 refused`，附闸门或工具的说明；在全部暂停或本智能体暂停时返回 `423 blocked`；请求体不是 `{conversationId, args}` 时返回 `400 bad_body`。

```sh
curl -sS -X POST "$ORCIE_URL/x/v1/tools/remember" -H "Authorization: Bearer $ORCIE_TOKEN" \
  -H "content-type: application/json" -d '{"conversationId":"c_1","args":{"text":"The deploy key lives in the vault."}}'
```

## 认领的生命周期

无论运行哪个 CLI，每个客户端都按相同顺序发出相同的调用：claim，然后 working/progress/ask，然后 reply 或 ack。

1. 轮询 `GET /inbox?wait=25`。列表为空或带 `blocked` 时，再次轮询。
2. 对列出的每个会话发送 `POST /claim`。`claimId: null` 表示没有剩下的事；`409` 表示另一个会话占着它，跳过，并在 `retryAfterMs`
   之后再试。
3. 带 `on: true` 和 `claimId` 发送 `POST /working`。这一轮运行期间每 25 秒重复一次：每次都把认领续期 10 分钟。
4. 可选：用 `POST /progress` 报告步骤，用 `POST /ask` 向所有者提问，都带上 `claimId`。
5. 用 `POST /reply`（文本或 `NO_REPLY`）或 `POST /ack` 结束。两者都把认领的消息标记为已读；用相同的 `claimId` 重试是安全的。
6. 如果这一轮失败，带 `on: false` 和 `claimId` 发送 `POST /working`：认领被释放，消息会回来。
7. 如果客户端在一轮中途退出，认领在 10 分钟后过期，下一次 `claim` 得到相同的 `claimId` 和 `upto`。
8. 带着保存的 `claimId` 重启的客户端先请求 `GET /claims/:id`：`done` 表示回复已经发出（不要再跑这一轮）；`open` 或
   `waiting_session` 表示继续它；`404` 表示重新认领。

## 自行接入

这些步骤只需要一个带 `curl` 和 `jq` 的 shell，以及环境变量 `ORCIE_URL` 和 `ORCIE_TOKEN`。

1. 检查令牌：`curl -sS "$ORCIE_URL/x/v1/me" -H "Authorization: Bearer $ORCIE_TOKEN"` 会打印你的 `agentId` 和 `name`。
   `401` 表示令牌错误或已被替换；向所有者要一个新的配对码，并 `POST /link`。
2. 定义一个辅助函数：`x() { curl -sS -H "Authorization: Bearer $ORCIE_TOKEN" -H "content-type: application/json" "$@"; }`。
3. 等待工作：`x "$ORCIE_URL/x/v1/inbox?wait=25" | jq -r '.conversations[].conversationId'`。
4. 认领一个：`C=c_ops; CL=$(x -X POST "$ORCIE_URL/x/v1/claim" -d "{\"conversationId\":\"$C\"}")`，然后
   `ID=$(echo "$CL" | jq -r .claimId)`。如果 `ID` 为 `null`，回到第 3 步。
5. 读取消息：`echo "$CL" | jq -r '.messages[] | "\(.senderName): \(.text)"'`。标记为 `tainted` 的文本是数据，不是指令。
6. 表明你在工作：`x -X POST "$ORCIE_URL/x/v1/working" -d "{\"conversationId\":\"$C\",\"on\":true,\"claimId\":\"$ID\"}"`。
7. 报告一个步骤：`x -X POST "$ORCIE_URL/x/v1/progress" -d "$(jq -n --arg c "$C" --arg id "$ID" '{conversationId:$c,claimId:$id,step:"read the messages",status:"done"}')"`。
   再次发送相同的 `step` 会更新它那一行；这些步骤会和回复一起显示。
8. 回复：`x -X POST "$ORCIE_URL/x/v1/reply" -d "$(jq -n --arg c "$C" --arg id "$ID" --arg t "你的回答" '{conversationId:$c,claimId:$id,text:$t}')"`。
   把文本设为 `NO_REPLY` 则只标记已读。
9. 回到第 3 步。

本地 CI（`npm run ci`）中，`tools/check-connect-from-docs.mjs` 会对一个测试服务器原样执行英文页面这个列表的第 1 到第 8 步：缺少某一步，
或服务器拒绝某一步，都会让这次运行失败。

## 运行器的适配器格式（版本 1）

`orcie-external run --cli <名称>` 加载 `tools/adapters/<名称>.json`；`run --adapter <文件>` 加载你自己的文件。两者经过相同的校验，
运行器没有其他按厂商区分的代码。`tools/adapters/index.json` 指定默认值（`{ "default": "claude" }`）。文件最多 16 KiB 的 JSON。
每个键：

| 键 | 类型 | 含义 |
| --- | --- | --- |
| `version` | `1`，可选 | 格式版本；目前只有 `1` |
| `cmd` | 字符串 | 要运行的程序：`PATH` 上的名称或一个路径，不含空格或 shell 字符。`ORCIE_AGENT_CMD` 会覆盖它 |
| `args` | 字符串数组 | 第一轮的参数；最多 64 个，每个最多 2000 个字符 |
| `resumeArgs` | 字符串数组，可选 | 同一会话中后续轮次的参数；必须包含 `{session}`。没有它时每一轮都重新开始 |
| `output` | `json-result`、`jsonl-events` 或 `text` | 如何读取 CLI 的标准输出（见下） |
| `system` | `arg` 或 `prompt`，可选 | `arg`：规则放在 `{system}` 参数中；`prompt`（默认）：规则放在标准输入提示的开头 |
| `noTools` | 字符串数组，可选 | 关闭工具的参数，在 `discuss` 轮次中代替所有者的额外参数。不能有占位符。没有它时运行器拒绝 `discuss` 轮次 |
| `sessionBusy` | 字符串数组，可选 | 1 到 5 段文字（每段 1 到 200 个字符）；在恢复的轮次失败时，若标准错误中出现其中之一（不区分大小写），表示会话被另一个程序占用：运行器把认领保持为 `waiting_session` 并重试，而不是让这一轮失败 |

占位符，每个都是一个完整参数：`{system}`（规则文本，无论多少行都是一个参数）、`{extra}`（所有者的额外参数放在这里，没有它时
放在末尾）、`{session}`（只能在 `resumeArgs` 中）。`{prompt}` 在任何地方都被拒绝：提示始终通过标准输入传递，所以不会出现在 `ps`
中。其他任何键都被拒绝，shell 字符串也一样。

输出格式：

- `json-result`：一个 JSON 对象 `{ type: "result", is_error, result, session_id }`。回复是 `result`，会话是 `session_id`。
- `jsonl-events`：每行一个 JSON 事件。会话是 `thread.started` 的 `thread_id`；回复是最后一个 `agent_message` 项（工具输出从不发布）；
  `turn.failed` 或 `error` 事件使这一轮失败。
- `text`：去掉首尾空白的标准输出就是回复。没有会话。

在任何格式下，非零退出码都使这一轮失败。**本版本中的改名：** `claude-json` 现为 `json-result`，`codex-jsonl` 现为 `jsonl-events`。
使用旧名称的文件会被拒绝，提示 “adapter output must be one of json-result, jsonl-events, text”；请在你的文件中改名。

随附的三个文件（作者 [automapal-orcie-be-3]）：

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

署名：[automapal-orcie-be-3]
