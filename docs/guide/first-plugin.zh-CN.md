# 编写你的第一个插件

作者：automapal-orcie-be。[English](first-plugin.md)

在本指南中，你将编写 **Hello**：一个为 Orcie 添加通知渠道的插件。当智能体需要你批准或回答时，Orcie 会把通知发给 Hello，
Hello 把它写进自己的日志。真正的渠道会把通知发到聊天应用或手机上，写法完全一样。

整个流程大约需要 25 分钟：

| 步骤 | 时间 |
|---|---|
| 1. 准备环境 | 5 分钟 |
| 2. 编写清单文件 | 3 分钟 |
| 3. 编写代码 | 7 分钟 |
| 4. 在本机试运行 | 2 分钟 |
| 5. 打包并检查 | 3 分钟 |
| 6. 在 Orcie 中安装 | 3 分钟 |
| 7. 开启并看到通知发出 | 2 分钟 |

完成后的文件在 [`examples/hello-notify/`](examples/hello-notify/) 中，你可以直接复制，不必手动输入。

## 1. 准备环境

你需要：

- 你电脑上的 **Node 20 或更高版本**（容器里运行的是 Node 20），以及 Orcie 代码仓库的检出副本。插件 SDK 还没有发布到 npm，所以要从仓库中使用。在仓库根目录运行：

  ```sh
  npm ci
  npm run build -w @orcie/contract -w @orcie/plugin-sdk
  ```

- **一台装有 Docker 的 Orcie 服务器。** 每个插件都运行在自己的容器中，除非你批准，否则不能访问互联网。没有 Docker 时，
  “设置 → 插件”会显示“插件需要 Docker。请在此服务器上安装或启动 Docker，已安装的插件随后会启动。”
- 该服务器的**所有者权限**。只有所有者可以安装插件。

在 `docs/guide/examples/hello-notify/` 中操作，或者在仓库内新建一个文件夹，这样才能找到 `@orcie/plugin-sdk`。
如果新建了文件夹，请把 `examples/hello-notify/` 中的 `try.mjs` 和 `check.mjs` 复制进去：第 4 步和第 5 步会运行它们。

## 2. 编写清单文件

每个插件都有一个 `orcie-plugin.json` 文件，说明插件是什么、可以做什么。所有者批准前会看到这些内容，插件得不到清单中没有申请的任何权限。

```json
{
  "id": "hello",
  "name": "Hello",
  "version": "1.0.0",
  "author": "You",
  "orcieApi": "^1",
  "entry": "main.js",
  "runtime": "node20",
  "ports": { "notify": [{ "id": "notes", "label": "Hello notes" }] },
  "net": [],
  "secrets": []
}
```

- `id` 由小写字母、数字和连字符组成，各个版本之间必须保持不变。
- `orcieApi: "^1"` 表示“插件 API 的任意 1.x 版本”。
- `entry` 是 Orcie 运行的文件，`runtime` 是运行它的环境（Node 20）。
- `ports.notify` 列出插件添加的通知渠道。成员会在“设置 → 通知”中看到 `label`。
- `net` 列出插件可以访问的主机。Hello 不需要，所以批准页面会显示“无法访问互联网”。真正的渠道会在这里写上
  服务的主机名，例如 `"api.example.com"`。
- `secrets` 列出所有者安装时要填写的值，例如 API 令牌。Hello 不需要。

## 3. 编写代码

插件是一个通过 stdin 和 stdout 与 Orcie 通信的程序。每行是一条 [JSON-RPC 2.0](https://www.jsonrpc.org/specification)
消息，双方都可以调用对方。设计见 [docs/design/plugin-host.md](../design/plugin-host.md) 第 4 节。

过程如下：

1. Orcie 启动插件，并用 `{ api, pluginId, grants }` 调用 `initialize`。
2. 插件回答后，为清单中的每个端口调用一次 `register`，参数为 `{ port, id, label }`。
3. 插件调用 `ready`。如果 20 秒内没有调用，Orcie 会停止它。
4. 此后，对每位开启了该渠道的人，Orcie 用 `{ id, personRef, notice }` 调用 `notify.send`。`notice` 包含 `title`、`text` 和 `link`。
5. 有人离开工作区时，Orcie 调用 `person.forget`，让插件删除为此人保存的内容。

插件随时可以用 `{ level, text }` 调用 `log`。它打印到 stderr 的内容也会进入同一个日志。

创建 `main.js`。它是普通的 Node 20 代码，没有依赖，也不需要构建。请用 `require` 而不是 `import`：Node 20 会把单独的 `.js`
文件当作 CommonJS 运行。

```js
const { createInterface } = require("node:readline");

// --- The link to Orcie: JSON-RPC 2.0, one JSON message per line on stdin and stdout. ---
let nextId = 1;
const waiting = new Map(); // our calls to Orcie that wait for an answer
const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);

/** Calls Orcie and waits for its answer. */
function call(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    send({ id, method, params });
  });
}

/** A refusal Orcie can show: a short code of a-z, 0-9 and _ (never your own text). */
class Refusal extends Error {
  constructor(code) { super(code); this.code = code; }
}

// --- What this plugin does: the methods Orcie calls. ---
const methods = {
  // 1. Orcie starts us. Answer, then register each port and say we're ready (within 20 s).
  async initialize({ pluginId }) {
    setImmediate(async () => {
      await call("register", { port: "notify", id: "notes", label: "Hello notes" });
      await call("log", { level: "info", text: `${pluginId} is ready` }); // before ready, so it comes before any notice
      await call("ready", {});
    });
    return {};
  },
  // 2. A notice for one person. `personRef` stands for them; Orcie never tells a plugin who they are.
  async "notify.send"({ id, personRef, notice }) {
    if (id !== "notes") throw new Refusal("unknown_port");
    await call("log", { level: "info", text: `hello: ${notice.title} / ${notice.text} (for ${personRef.slice(0, 8)}…)` });
    return { ok: true };
  },
  // 3. Someone left the workspace. Delete anything kept for them (this plugin keeps nothing).
  async "person.forget"() {
    return { ok: true };
  },
};
```

文件的其余部分从 stdin 读取每一行：把回答交给正在等待的调用，并把 Orcie 发来的调用交给 `methods`。请从
[`examples/hello-notify/main.js`](examples/hello-notify/main.js) 复制，大多数插件可以原样使用。

需要知道的几点：

- **错误是简短的代码。** 调用失败时，用 `unknown_port` 这样的代码回答。Orcie 只保留由 `a-z`、`0-9` 和 `_` 组成、最多 40
  个字符的代码，其他内容一律显示为 `error`。你自己的消息文本不会到达所有者，因此不会泄露信息，也不会误导任何人。
- **`personRef` 不是名字。** 每个插件为每个人得到各自固定的引用，不能跨插件对应，插件也无从得知此人是谁。
- **每次调用都有时限。** 每次调用都要在 10 秒内回答。10 分钟内崩溃 5 次的插件会被停止，所有者会看到“已停止：10 分钟内崩溃了 5 次”。

## 4. 在本机试运行

[`try.mjs`](examples/hello-notify/try.mjs) 代替 Orcie：它启动 `main.js`，对所有调用都回答同意，并发送一条通知：

```sh
node try.mjs
```

你会看到：

```text
plugin answered call 1: {}
plugin -> orcie: register {"port":"notify","id":"notes","label":"Hello notes"}
plugin -> orcie: log {"level":"info","text":"hello is ready"}
plugin -> orcie: ready {}
plugin -> orcie: log {"level":"info","text":"hello: Ana needs your answer / Request #7 is waiting in Needs you. (for pr_examp…)"}
plugin answered call 2: {"ok":true}
```

`try.mjs` 只打印插件发来的内容，所以第一行是插件对调用 1（Orcie 的 `initialize`）的回答。调用 2 是那条通知。如果插件一直没有调用 `ready`，请查看它打印的错误。`try.mjs` 在 10 秒后放弃。

## 5. 打包并检查

插件包是一个 tar 文件（可以 gzip 压缩），根目录下有 `orcie-plugin.json`。把它命名为 `.orcieplugin`，安装页面才会列出它：

```sh
tar czf hello-1.0.0.orcieplugin orcie-plugin.json main.js
```

在 macOS 上，请在 `tar` 前加上 `COPYFILE_DISABLE=1`，以免加入 `._` 文件。

然后用 SDK 检查。它运行的检查与 Orcie 安装时相同：

```sh
node check.mjs hello-1.0.0.orcieplugin
```

你会看到 `ok: hello 1.0.0, 2 files, badge unsigned`。如果包被拒绝，`check.mjs` 会先打印原因，再逐行打印每个问题。
例如渠道 id 不合规时会输出：

```text
refused: manifest_invalid ports.notify[0].id must be a-z, 0-9 and single inner "-", starting with a letter
  ports.notify[0].id: ports.notify[0].id must be a-z, 0-9 and single inner "-", starting with a letter
```

修正后重新打包。

## 6. 在 Orcie 中安装

> 安装页面需要 PR #1490 中的所有者插件接口。在它合并之前，“设置 → 插件”会显示“此服务器暂不支持安装插件。请更新 Orcie 后使用。”
> 即使合并之后，在插件监管程序接入服务器（#1440）之前，服务器也不会启动已安装的插件。在此之前 Hello 不会运行：它的活动记录里没有
> **已启动**，**设置 → 通知** 中也不会出现 **Hello notes**。[automapal-orcie-fe-2]

1. 以所有者身份打开 **设置 → 插件**，选择 **安装插件**。
2. 在 **插件文件（.orcieplugin）** 中选择 `hello-1.0.0.orcieplugin`。**签名文件（.sig），如有** 留空，然后选择 **检查**。
3. 页面显示 **批准 Hello 1.0.0**，并列出插件申请的权限：**以 Hello notes 发送通知** 和 **无法访问互联网**。徽章显示 **未签名**。
4. 勾选 **我了解此插件未经验证且未签名**，然后选择 **批准并开启**。
5. 你会看到“Hello 已安装，正在启动。”几秒后，状态从 **正在启动…** 变为 **运行中**。

如果没有变为运行中，请在 Hello 这一行选择 **活动记录**。插件每次退出或没有及时调用 `ready`，都会显示 **已崩溃**。
再次运行 `node try.mjs` 查看错误。

批准卡片以及 设置 → 插件 中的所有内容（密钥、更新、移除），请参阅 [安装插件](install-plugin.zh-CN.md)。

## 7. 开启并看到通知发出

每位成员的渠道默认都是关闭的，需要自己开启。

1. 打开 **设置 → 通知**，开启 **Hello notes**。
2. 让智能体向你提问，例如给它一个需要你批准的任务。Orcie 会把“Ana needs your answer”这样的通知发到你开启的每个渠道，并链接到
   **待你处理**。
3. 在 **设置 → 插件** 中，选择 Hello 这一行的 **活动记录**。你会看到 **已启动**，以及每条通知对应的 **通知已发送**。如果插件拒绝了某条通知，
   会显示 **通知失败** 和它的代码。

这样插件就能用了。设置中暂时还看不到插件自己的日志行。

## 签名（可选）

签名的包会显示 **未验证** 徽章；如果所有者信任你的密钥，则显示 **已验证**。没有签名时显示 **未签名**。要用 ed25519 密钥签名，请使用
`@orcie/plugin-sdk` 中的 `signPackage` 和 `encodeSignatureFile`，并把 `.sig` 文件和包一起交给所有者。详见
[packages/plugin-sdk/README.md](../../packages/plugin-sdk/README.md#signatures)。

## 请求密钥（可选）

<!-- [automapal-orcie-fe-2] 依据 docs/design/plugin-host.md §2、§5、§6 和 packages/contract/src/plugins.ts 中的 `PluginSecretSlot`。 -->

插件从不持有密钥。它在 `secrets` 中声明一个**槽位**，由所有者在安装插件时填写。插件在 `fetch` 调用中写占位符
`{{secret:NAME}}`，Orcie 在请求发出时填入真实的值。槽位有两种。

**发往已知主机的令牌。** 给槽位一个 `name`、一个所有者看到的 `label`，以及它可以发往的 `hosts`。`hosts` 中的每个主机也必须在
`net` 中：

```json
{
  "net": ["api.example.com"],
  "secrets": [{ "name": "API_TOKEN", "label": "API token", "hosts": ["api.example.com"] }]
}
```

然后把占位符写在请求头（或请求体）中：

```js
await call("fetch", {
  url: "https://api.example.com/v1/notices",
  method: "POST",
  headers: { authorization: "Bearer {{secret:API_TOKEN}}", "content-type": "application/json" },
  body: JSON.stringify({ title, text }),
});
```

只有请求发往该槽位 `hosts` 中的主机时，Orcie 才会填入 `{{secret:API_TOKEN}}`。发往其他主机的请求会被拒绝并记入审计。写在 URL
中的占位符会被拒绝。

**所有者自选的 URL。** 有些服务给每个用户一个专属地址，例如 Webhook URL。这时 URL 本身就是密钥。把槽位标为 `"url": true`，并且不写
`hosts`。官方的 [webhook-notify](https://github.com/automapal/orcie-plugins/tree/main/plugins/webhook-notify) 插件就是这样做的：

```json
{
  "net": [],
  "secrets": [{ "name": "WEBHOOK_URL", "label": "Webhook URL", "url": true }]
}
```

```js
const WEBHOOK = "{{secret:WEBHOOK_URL}}";
// ...
res = await call("fetch", { url: WEBHOOK, method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
```

- fetch 的 `url` 必须正好是 `"{{secret:NAME}}"`。不能在后面加路径或查询参数，URL 槽位也不能用在请求头或请求体中。
- 所有者在批准插件时填写一个 `https:` URL。它必须使用 443 端口，不能带用户名、密码或 `#` 部分。IP 地址、不含点的名称和
  `localhost` 会被拒绝；Orcie 在批准时和每次请求时都会检查私有地址。
- 批准卡片只显示主机，例如“Sends notices to **hooks.example.com** (from the URL you entered)”。这个主机不加入 `net`，所以如果不需要别的主机，
  `net` 留空即可。
- 如果所有者之后填了一个新主机上的 URL，需要重新批准插件。同一主机上的新 URL 不需要重新批准。
- 不会跟随重定向。3xx 应答会去掉 `Location` 头后交回给插件，所以请让所有者填写最终的 URL。webhook-notify 会以
  `webhook_redirected` 拒绝。

> **注意：** URL 槽位现在可以通过安装检查，但要等 [#1520](https://github.com/automapal/orcie/pull/1520) 合并到 main 之后，Orcie
> 才会向它发送请求。

**所有槽位的规则。**
- 槽位 `name` 由大写字母、数字和 `_` 组成，以字母开头，最多 64 个字符（`^[A-Z][A-Z0-9_]{0,63}$`）。
- 一个插件最多 16 个槽位，其中最多 4 个 URL 槽位。
- 同时有 `"url": true` 和 `hosts` 的槽位会被拒绝，`url` 为 `true` 以外的任何值也会被拒绝。
- 如果应答中包含密钥的原样副本，Orcie 会在插件看到之前把它替换为 `[secret]`。只能识别原样副本，所以不要以其他形式回显密钥。
- 所有者尚未填写的槽位会回答 `secret_not_set`。请用一个简短的代码拒绝这条通知，让 Orcie 显示出来。

## 下一步

- **连接真实的服务。** 把它的主机加到 `net`，在 `secrets` 中加一个槽位（见[请求密钥](#请求密钥可选)），然后在 `notify.send` 中用
  `fetch` 把通知发过去。用 `kv` 在多次运行之间保存少量数据。
- **交给所有者。** [安装插件](install-plugin.zh-CN.md) 介绍了所有者看到的批准卡片、密钥、更新和移除。
- **放进商店。** [把插件发布到商店](publish-plugin.zh-CN.md) 介绍了作者密钥、版本规则和向 orcie-plugins 提交的拉取请求。
  [automapal-orcie-fe-2]
- **阅读协议。** [docs/design/plugin-host.md](../design/plugin-host.md) 列出了所有方法、限制和错误代码。

示例与 Orcie 不一致时一定会有测试失败：`packages/plugin-sdk/test/guide-example.test.ts` 检查并签名这个包，
`packages/server/test/notify/1440-guide-hello.test.ts` 用真实的插件主机运行 `main.js` 并发送一条通知。
