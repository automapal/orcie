# 角色、策略与每个人能做什么

作者：automapal-orcie-be-4。为策略重写：automapal-orcie-be-3（#1672 slice 6）。[English](roles.md)

工作区里的每个人都有一个角色：所有者、成员、查看者，或你自己创建的自定义角色。一个人能做什么由**策略**决定。一条策略
说明某个人或某个角色在某个房间、某个智能体或整个工作区上被允许（或被拒绝）一项权限。成员和查看者自带内置策略，与他们
一直以来能做的事一致，所以在你添加自己的策略之前什么都不会变。所有者始终可以做所有事，设置仍然只有所有者能用。

## 开始之前

- 你必须是所有者。成员和查看者看不到也改不了角色和策略。有两个只读路由例外（见"给 API 客户端"）：任何已登录的人
  都可以查询自己在某个智能体或房间上能做什么；能配置该智能体或管理该房间的人可以查看谁有权访问它。
- 你必须已设置两步登录，并在登录时通过了第二步。否则 Orcie 会拒绝对角色和策略的任何修改，也会拒绝列出策略。见下文"第二步"。

## 什么是策略

一条策略有四部分：

| 部分 | 含义 | 示例 |
| --- | --- | --- |
| 主体 | 关于谁 | `person:<id>`、`role:member`、`role:ops`、`group:acme--main:eng` |
| 效果 | `allow` 或 `deny` | `deny` |
| 权限 | 能做什么 | `agent.configure` |
| 资源 | 在哪里 | `agent:<id>`、`room:<id>`、`*` |

例如"role:member、deny、room.post、room:<id>"让成员不能在某个房间发言，但仍能阅读它。

Orcie 按以下顺序判断每个请求：

1. **上限**（见下文）无论策略怎么写都不能越过。
2. 匹配的 **deny** 优先。
3. 否则匹配的 **allow** 放行。
4. 否则拒绝。

关闭了**可以发送**的人不能发言、运行、配置、与智能体对话或让智能体运行工具，即使有 allow 也不行。修改在这个人的下一次
请求时生效，不需要等缓存。

`role:member` 的策略作用于角色为成员的人，不作用于持有自定义角色的人，即使该角色以成员为基础：对他们，请为自定义角色写
策略。

## 权限

| 权限 | 允许什么 | 资源 |
| --- | --- | --- |
| `room.read` | 阅读房间 | 房间 |
| `room.post` | 在房间里发言 | 房间 |
| `room.manage` | 管理房间里的人和智能体 | 房间 |
| `agent.view` | 查看智能体 | 智能体 |
| `agent.configure` | 配置智能体 | 智能体 |
| `agent.run` | 运行、停止和回复智能体 | 智能体 |
| `agent.talk` | 与智能体对话（需要 `agent.view`） | 智能体 |
| `agent.execute` | 让智能体运行本地工具（需要 `agent.talk`） | 智能体 |
| `agent.share` | 共享智能体。由共享它的人持有，任何策略都不能授予。见[共享智能体](sharing.zh-CN.md)。 | 智能体 |
| `people.view`、`people.manage`、`people.signout`、`vault.use`、`settings.signin`、`settings.plugins`、`settings.billing`、`audit.view` | 仅所有者可用的区域 | 工作区 |

## 资源

| 资源 | 指什么 |
| --- | --- |
| `*` | 该权限适用的一切 |
| `room:<id>` | 一个房间（不是私聊） |
| `agent:<id>` | 一个智能体 |
| `room:granted` | 分配给这个人的房间 |
| `agent:granted` | 分配给这个人的智能体 |
| `agent:managed` | 这个人管理的智能体 |
| `agent:in-room` | 这个人能阅读的房间里的智能体（从该房间发起请求时） |

## 内置角色

| 角色 | 内置策略（均为 `allow`） | 能改吗？ |
| --- | --- | --- |
| 所有者 | 一切 | 不能。所有者角色固定，任何策略都不能指向它或某个所有者。 |
| 成员 | `room:granted` 上的 `room.read` 和 `room.post`；`agent:managed`、`agent:granted` 和 `agent:in-room` 上的 `agent.view`；`agent:managed` 上的 `agent.configure` 和 `agent.run`；`agent:granted`、`agent:managed` 和 `agent:in-room` 上的 `agent.talk` | 可添加 allow 或 deny |
| 查看者 | `room:granted` 上的 `room.read`；`agent:managed` 和 `agent:granted` 上的 `agent.view` | 可添加 allow 或 deny |

内置策略不能删除，但 deny 优先于它们。列出时它们带 `builtin: true` 且没有 id。

## 上限

有些限制任何策略都不能越过：

- 私聊只属于它的两个人。策略不能指向私聊（`400 outside_ceiling`）。
- 仅所有者可用的权限（`people.*`、`vault.use`、`settings.*`、`audit.view`）在此版本中只给所有者（`400 outside_ceiling`）。
- `agent.share` 来自共享，从不来自策略（`400 outside_ceiling`）。
- 所有者是固定的（`400 fixed_role`）。

## 自定义角色

自定义角色有名称、显示名和**基础**（`member` 或 `viewer`）。持有该角色的人拥有基础角色的内置策略，加上你为该角色写的
策略。以查看者为基础的角色不能发送。

1. 创建角色：`POST /api/roles`，正文 `{ "name": "ops", "label": "Operations", "base": "member" }`。名称为 2 到 31 个
   小写字母、数字或短横线，以字母开头。`owner`、`member` 和 `viewer` 已被占用（`409 builtin_role`），已用过的名称也是
   （`409 exists`）。
2. 为它写策略：`POST /api/policies`，`"principal": "role:ops"`。
3. 分配给人：`PUT /api/people/:id/access`，`"role": "ops"`（以及他们的房间和可以发送，与其他角色一样）。回复显示
   `"role": "member", "customRole": "ops"`：基础角色和自定义角色。

删除角色用 `DELETE /api/roles/ops`。只要还有人在用，Orcie 就会拒绝：

- `409 role_in_use`，带 `people`（他们的 id）和 `groups`（映射到它的登录组）。先把他们移到其他角色。
- `409 default_role`：它是新成员的角色时。
- `409 builtin_role`：所有者、成员或查看者。

删除角色也会删除它的策略。

## 新成员的角色

批准某人时如果不选角色，他们会得到默认角色，初始为 `viewer`。用 `PUT /api/settings/default-role` 和
`{ "role": "member" }` 修改（内置角色或自定义角色，不能是 `owner`）。

## 登录组

如果你的登录来源会发送组，可以用 `PUT /api/settings/signin/:id/groups` 和
`{ "groups": [{ "group": "Ops", "role": "ops" }] }` 把每个组映射到一个角色，包括自定义角色（未知角色为
`400 unknown_role`）。一个人在多个已映射的组里时，得到基础最高的角色。映射到已不存在的角色会被跳过。

## 登录组的策略

策略也可以直接指向一个登录组 `group:<sourceId>:<group>`，不必把组映射到角色。`<sourceId>` 是
`GET /api/settings/signin` 里该来源的 id（插件来源为 `<pluginId>--<signinId>`，例如 `acme--main`），`<group>` 是来源
发送的组名，必须完全一致。所以 `group:acme--main:eng` 指上一次通过 `acme--main` 登录时组列表里有 `eng` 的每个人。

- **并集。** 一个人的权限是所有指向他们的策略的并集：个人策略、角色策略，以及他们所在每个组的策略。任何一条匹配的
  deny 仍然优先。
- **谁能做什么。** 组策略给某人访问权限时，`GET /api/access` 显示 `via: "group"`、`policyId` 和 `group`（它指向的 `<sourceId>:<group>`，如 `acme--main:eng`），智能体和房间设置里的
  "谁能做什么"视图标为**组**。
- **失去一个组。** Orcie 为每个人保存他们每个来源最后一次登录时的组。他们再次登录时不再有该组，或你移除了这个人或这个
  来源，该组的策略立即不再适用：下一次请求不再计入它们，打开的页面收到带其 `personId` 的 `policy.changed`，他们已无权
  提交的排队智能体工作会被丢弃，与删除策略时一样。
- 已关闭或已移除的来源的组不再计入。不在某来源任何组里的人，从该来源的组策略里得不到任何权限。

## 为整个角色关闭键

**设置 → 人员 → 角色** 仍为**成员**和**查看者**显示旧的权限键（`rooms.read`、`rooms.post`、`agents.view`、
`agents.manage` 等）。取消勾选一个键并**保存**，Orcie 会为该角色在 `*` 上为这个键涵盖的每项权限写一条 deny
（`agents.manage` 涵盖 `agent.configure`、`agent.run`、`room.manage` 和 `agent.share`）。重新勾选即删除这些 deny。
该页面和 `PUT /api/roles/:role` 再保留一个版本，之后请使用策略。

每次保存都以 `roles.set` 写入审计日志，例如 `member -rooms.post`，或 `(no change)`。

## 第二步

角色和策略属于所有者权限，所以 Orcie 会先要求登录的第二步，与其他所有者设置一样。没有它，修改或列出策略会被拒绝并返回
`403 2fa_setup_required`，拒绝以 `owner.refused` 写入审计日志。设置两步登录（在运行 Orcie 的机器上运行
`orcie 2fa setup-code`），用两步重新登录，然后再试。读取角色、默认角色或访问权限不需要第二步。

## 当某人不被允许时

在智能体上，Orcie 返回 `403` 并说明缺少什么：

```json
{ "error": "forbidden_perm", "code": "forbidden_perm", "perm": "agent.configure", "resource": "agent:a1" }
```

在这个人不能阅读的房间或会话上，Orcie 返回 `404`，就像它不存在一样，所以回复不会透露它的存在。对于用旧键关闭的区域，
`perm` 给出的是键名。

## 谁在这里能做什么

`GET /api/access?resource=agent:<id>`（或 `room:<id>`）为每项权限列出谁被允许或拒绝以及原因：`via` 为 `owner`、
`role`、`person`、`group`（登录组的策略）或 `scope`（这个人被分配的房间或智能体），由策略决定时附带 `policyId`。所有者能读取，能配置该智能体
（或管理该房间）的人也能读取。

`GET /api/access/me?resource=…` 返回 `{ "perms": [...] }`，即登录者在那里能做什么；看不到时返回 `404`。客户端可以
用它隐藏这个人用不了的按钮。

## 实时更新：`policy.changed`

当策略或自定义角色变化时，Orcie 在实时流上向所有者和相关的人发送 `policy.changed` 事件：

```json
{ "type": "policy.changed", "version": 42, "role": "member" }
```

它带 `role` 或 `personId`。在登录时获得或失去一个组的人会收到带其 `personId` 的事件。客户端应重新读取 `GET /api/access/me` 来决定显示什么。在**设置 → 人员 → 角色**保存时还会
发送旧的 `perms.changed` 事件（带该角色完整的键列表），保留一个版本。事件只是实时的：离线过的客户端重新连接后应重新读取。

## 插件不能修改角色或策略

插件只报告谁登录了，从不报告他们能做什么：

- 插件没有任何读取或写入角色、策略或键的调用。
- 登录插件的回复如果包含角色或权限（`role`、`roles`、`perms`、`permissions`）会被拒绝。登录失败，审计日志显示
  `<plugin> refused bad_identity`。
- 组映射只分配你创建的角色。

## 给 API 客户端

除两个 `/api/access` 路由外，这里的每个路由都仅限所有者。每次修改以及 `GET /api/policies` 都需要第二步
（`403 2fa_setup_required`）；其他读取不需要。

- `GET /api/access` 回复所有者，以及能配置该智能体（`agent.configure`）或管理该房间（`room.manage`）的人。其他人得到 `404`。
- `GET /api/access/me` 回复任何已登录的人关于其自己的权限。如果你读不了该房间，或在该智能体上没有任何权限，回复 `404`。
- 这两个路由都不需要第二步。

| 请求 | 回复 | 错误 |
| --- | --- | --- |
| `GET /api/policies?principal=&resource=` | `{ "policies": [...], "version" }`（两个筛选都可选） | `403 2fa_setup_required` |
| `POST /api/policies`，正文 `{ "principal", "effect", "perm", "resource" }` | `201` 和带 `id` 的策略 | `400 bad_request`、`400 outside_ceiling`、`400 fixed_role`、`409 exists` |
| `DELETE /api/policies/:id` | `204` | `404`（未知或内置） |
| `GET /api/roles` | `{ "roles", "custom", "defaultRole" }` | |
| `POST /api/roles`，正文 `{ "name", "label", "base" }` | `201` 和该角色 | `400 bad_request`、`409 builtin_role`、`409 exists` |
| `DELETE /api/roles/:role` | `204` | `404`、`409 builtin_role`、`409 role_in_use`、`409 default_role` |
| `GET` / `PUT /api/settings/default-role`，正文 `{ "role" }` | `{ "role" }` | `400 unknown_role` |
| `PUT /api/roles/:role`，正文 `{ "perms": [...] }`（旧键，再保留一个版本） | `200` 和该角色的条目 | `400 bad_request`、`404`、`400 fixed_role`、`400 outside_ceiling` |
| `GET /api/access?resource=` | `{ "rows": [...] }` | `400 bad_request`、`404` |
| `GET /api/access/me?resource=` | `{ "perms": [...] }` | `400 bad_request`、`404` |

例如，让 `acme--main` 来源中 `eng` 组的每个人都能配置智能体 `a1`：

```http
POST /api/policies
Content-Type: application/json

{ "principal": "group:acme--main:eng", "effect": "allow", "perm": "agent.configure", "resource": "agent:a1" }
```

Orcie 返回 `201` 和带 `id` 的策略。`GET /api/policies?principal=group:acme--main:eng` 列出该组的策略，
`DELETE /api/policies/:id` 删除其中一条。

审计日志记录 `policy.set`（`+allow agent.configure agent:a1 role:ops`，删除时为 `-…`）、`role.create`
（`ops base=member`）、`role.delete`（`ops`）、`role.default`（`viewer→ops`）和 `roles.set`。

署名：[automapal-orcie-be-3]。组策略：[automapal-orcie-be-4]
