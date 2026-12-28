# 角色及各角色的权限

作者：automapal-orcie-be-4。[English](roles.md)

工作区里的每个人都有一个角色：所有者、成员或查看者。角色是一组权限键，每个键开放 Orcie 的一个区域。作为所有者，你可以在
**设置 → 人员 → 角色** 中取消成员和查看者的某些键，之后再还给他们。所有者始终拥有全部键，设置仅限所有者。

## 开始之前

- 你必须是所有者。成员和查看者看不到也改不了角色。
- 你必须已设置两步登录，并在登录时通过了第二步。否则 Orcie 会拒绝保存角色更改。见下文“第二步”。

## 11 个键

| 键 | 开放的区域 |
| --- | --- |
| `rooms.read` | 阅读房间 |
| `rooms.post` | 在房间里发言 |
| `agents.view` | 查看智能体和组织图 |
| `agents.manage` | 管理他们的智能体（停止、暂停、加入房间） |
| `people.view` | 查看人员 |
| `people.manage` | 管理人员 |
| `vault.use` | 使用密码 |
| `settings.signin` | 登录设置 |
| `settings.plugins` | 插件和技能设置 |
| `settings.billing` | 用量和账单 |
| `audit.view` | 查看审计日志 |

## 默认值和上限

每个角色从默认值开始。上限是该角色最多能拥有的键。在此版本中默认值与上限相同，所以你可以取消键再还回去，但不能添加该角色原本没有的键。

| 角色 | 默认值（即上限） | 能否更改 |
| --- | --- | --- |
| 所有者 | 全部 11 个键 | 不能。所有者角色是固定的。 |
| 成员 | `rooms.read`、`rooms.post`、`agents.view`、`agents.manage` | 能，在上限之内 |
| 查看者 | `rooms.read`、`agents.view` | 能，在上限之内 |

成员可以阅读你给他们的房间并在其中发言，并照看他们管理的智能体。查看者可以阅读你给他们的房间并查看他们的智能体。键只作用于每个人被给予的内容：
`rooms.read` 让成员阅读他们所在的房间，而不是所有房间。

## 仅限所有者的键

在此版本中，以下七个键永远不会给成员或查看者，任何设置都无法改变：

`people.view`、`people.manage`、`vault.use`、`settings.signin`、`settings.plugins`、`settings.billing`、`audit.view`。

如果你尝试把其中一个给成员或查看者，Orcie 会以 `outside_ceiling` 拒绝保存，并指出是哪个键。

## 更改角色

1. 打开 **设置 → 人员 → 角色**。
2. 为 **成员** 或 **查看者** 勾选或取消勾选键。超出该角色上限的键不会列出。
3. 选择 **保存**。

更改会立即作用于该角色的所有人。每次保存都会以 `roles.set` 写入审计日志，例如取消一个键时为 `member -rooms.post`，还回时为
`member +rooms.post`（一次保存可以列出多个）。没有任何变化的保存记为 `(no change)`。

Orcie 把你关闭的键保存在它自己的数据库中（`orcie.db` 里的 `role_perms_off`）。其他任何东西都不会写入它。

## 第二步

更改角色属于所有者权限，所以 Orcie 会像其他所有者设置一样，先要求登录的第二步。如果你没有设置两步登录，或登录时没有通过第二步，
保存会以 `403 2fa_setup_required` 被拒绝，且该拒绝以 `owner.refused` 写入审计日志。请设置两步登录（在运行 Orcie 的机器上运行
`orcie 2fa setup-code`），用两步重新登录，然后再保存。

读取角色（页面上的列表）不需要第二步。在局域网中，更改角色同样算作所有者权限。

## 当某人缺少某个键

如果某人打开其角色不允许的区域，Orcie 会返回 `403`：

```json
{ "error": "forbidden_perm", "code": "forbidden_perm", "perm": "rooms.post" }
```

`perm` 指出他们需要的键。`GET /api/session` 列出已登录者拥有的键，客户端可据此隐藏其不能使用的内容。

## 实时更新：`perms.changed`

保存角色时，所有以该角色登录的人都会在实时流上收到 `perms.changed` 事件：

```json
{ "type": "perms.changed", "role": "member", "perms": ["rooms.read", "agents.view", "agents.manage"] }
```

`perms` 是该角色完整的新列表，而不只是变化的部分。客户端可以用它立即显示或隐藏区域，无需重新加载。

- 它只发给拥有该角色的人，从不发给所有者。
- 保存没有任何变化时不会发送。
- 它只是实时的。离线过的客户端在重新连接后应读取 `GET /api/session`。

## 插件不能更改角色

插件只报告谁登录了，从不决定他们能做什么。角色（成员或查看者）及其键由 Orcie 决定：

- 插件没有任何读取或写入角色或键的调用，它的路由都在 `/plugins/<id>/` 之下。
- 如果登录插件的回复中带有角色或权限键（`role`、`roles`、`perms`、`permissions`），即使是 `member` 或 `viewer`，也会被拒绝。
  登录失败，审计日志显示 `<plugin> refused bad_identity`。

## 面向 API 客户端

| 请求 | 谁 | 返回 |
| --- | --- | --- |
| `GET /api/roles` | 所有者 | `{ "roles": [{ "role", "perms", "ceiling", "fixed" }] }` |
| `PUT /api/roles/:role`，正文为 `{ "perms": [...] }` | 所有者，且已通过第二步 | `200` 及该角色的条目 |

`PUT` 的错误：正文不是恰好 `{ "perms": [...] }` 时为 `400 bad_request`，未知角色为 `404`，`owner` 为 `400 fixed_role`，
键超出上限时为 `400 outside_ceiling`（带 `perm`），未通过第二步时为 `403 2fa_setup_required`。
