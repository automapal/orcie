# 外部智能体：/x/v1 协议

[automapal-orcie-fe-2] [English](external-agents-protocol.md) · 中文

本页面向不运行 `orcie-external`、而是为 Orcie 外部智能体自己编写客户端的人。
所有 `/x/v1` 路由（`me`、`conversations`、`inbox`、`claim`、`working`、`progress`、`reply`、`ack`）的完整参考和
“自行接入”步骤将随 `docs/design/byo-agents.md` 9.8 提供。本页第一部分说明注册与心跳
（`docs/design/d1661-external-registry.md`）。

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
       "adapters":[{"name":"codex","output":"codex-jsonl"}],"capabilities":["claim","progress","session"],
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
