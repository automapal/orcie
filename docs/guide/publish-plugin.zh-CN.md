# 把插件发布到商店

作者：automapal-orcie-fe-2。[English](publish-plugin.md)

本指南面向插件作者。它介绍如何把插件放进 Orcie 插件商店，让所有者可以在 **设置 → 插件 → 浏览** 中安装它并获得更新。你只需
生成一次作者密钥，之后每个版本都是打包、签名，然后向 [automapal/orcie-plugins](https://github.com/automapal/orcie-plugins)
提交一个拉取请求。如果还没有写好插件，请先阅读 [编写你的第一个插件](first-plugin.zh-CN.md)。

## 商店如何运作

- 商店中的每个插件，源代码都在 orcie-plugins 的 `plugins/<folder>/` 文件夹里。文件夹名不必是插件 id（`hello-notify` 中的
  id 是 `hello`），id 总是来自 `orcie-plugin.json`。托管在其他地方的插件不会被列出。你仍然可以像以前一样，把 `.orcieplugin` 文件交给所有者上传。
- 当插件文件夹中有用你的 **作者密钥** 签名的 `releases/<version>.sig` 时，该版本就进入商店。未签名的版本永远不会被列出。
- 拉取请求合并后，orcie-plugins 的 CI 会用该提交中的源代码构建包，作为 GitHub release 发布，并加入商店的签名索引。Orcie
  服务器大约每 6 小时获取一次索引。
- 从商店安装的所有者看到的批准卡片，与上传文件时相同。商店帮助所有者 **找到** 你的插件，但不会让他们跳过这张卡片。

## 开始之前

- 一个插件文件夹，在 orcie-plugins 的检出目录中能通过 `node tools/check-all.mjs <name>`。文件夹的写法见
  [orcie-plugins 的 README](https://github.com/automapal/orcie-plugins/blob/main/README.zh-CN.md)。
- **Node 20.11 或更高版本**，以及 `orcie` 命令。`orcie plugin` 以你的身份运行，不碰任何 Orcie 数据，所以在任何装了 Orcie 的
  机器上都能用，不需要运行服务器。[automapal-orcie-be-2]
- 一个 GitHub 账号。如果想让 `publish` 替你创建拉取请求，还需要 `gh`。

## 1. 生成作者密钥

```sh
orcie plugin keygen
```

它会在 `~/.config/orcie/plugin-author.key` 生成一个 Ed25519 密钥，只有你能读取（权限 0600），并打印它的公钥。如果那里已有密钥，
它会以 `refused (key_exists)` 停止，不会覆盖。想把密钥放在别处，加上 `--key <file>`，并给 `publish` 传同样的 `--key <file>`。

**所有插件用同一个密钥。** 请妥善保管，不要泄露：

- 第一次发布某个插件时，它的文件夹会得到一个写有你公钥的 `author.json`。之后该插件的每个版本都必须用同一个密钥签名，
  orcie-plugins 的 CI 会拒绝其他密钥。
- Orcie 服务器也会固定这个密钥。已安装的插件只能被同一密钥签名的版本更新，否则会被拒绝：“此插件的签名作者与之前安装的不同。
  如果信任新作者，请先移除旧插件。”
- 所以，丢失密钥后你就无法再发布插件的新版本；别人拿到它，就能以你的名义签名。请把它备份在只有你能访问的地方。

## 2. 确定版本号

打包前，在 `orcie-plugin.json` 中设置 `version`。规则如下：

- **严格的 semver，不能是预发布版本**：`1.2.0` 可以，`1.2.0-beta.1` 会被拒绝。
- **对这个插件是新的。** 商店中已有的版本号会被拒绝，即使文件完全相同。
- **高于同一主版本中所有已发布的版本。** 新的主版本必须高于所有已发布的版本。所以在 1.4.0 和 2.0.0 之后，你可以发布 1.4.1
  （给还在用 1.x 的人的修复），但永远不能发布 1.3.5。
- **`orcieApi` 必须是 SDK 能理解的范围**，例如 `^1`。

版本号也决定了它能否自动安装。只有同时满足以下条件，商店插件才会在无需所有者操作的情况下更新：新版本是 **补丁或次版本** 更新
（主版本相同且更高）、**已验证**（见 [副署](#5-副署)）、用同一密钥签名，并且 **没有请求任何新权限**。请求新主机、新密钥或
新端口的版本，无论版本号是多少，都要等所有者批准。所以，不兼容的改动请升主版本，并预期所有者会手动批准每一项新权限。

## 3. 打包

```sh
orcie plugin pack plugins/<folder>
```

它会在你运行命令的文件夹中写出 `<id>-<version>.orcieplugin`，或写到你用 `--out <file>` 指定的文件，并打印文件大小。写出前，
它会像 Orcie 服务器安装时那样检查包。打包是确定性的：文件顺序固定，所有者和时间固定，并排除仅用于开发的文件（`README*.md`、
`try.mjs`、`test/`、`package.json`、`package-lock.json`、`node_modules/`）。同一个文件夹在任何机器上都得到相同的字节，
orcie-plugins 的 CI 依赖这一点（见 [第 4 步](#4-发布)）。请使用与 CI 相同的 Node 主版本（Node 22），因为不同的 zlib 可能压缩
结果不同。

发布前不必自己运行 `pack`，`publish` 也会打包。想拿到文件试用时再运行它，例如上传到你自己的服务器。

## 4. 发布

在 orcie-plugins 的 fork 或分支中操作，插件文件夹放在 `plugins/<folder>/`：

```sh
orcie plugin publish plugins/<folder>
```

如果密钥不在默认路径，加上 `--key <file>`。`publish` 会：

1. 打包文件夹，并像 Orcie 服务器安装时那样检查包；
2. 检查文件夹位于 orcie-plugins 检出目录的 `plugins/` 中；
3. 对照 `plugins/<folder>/releases/` 中已有的版本，检查上面的版本规则；
4. 用你的密钥签名；如果插件已发布，会先检查它就是 `author.json` 中的密钥；
5. 写出 `plugins/<folder>/releases/<version>.sig`，第一次发布时还会写出 `plugins/<folder>/author.json`；
6. 打印用于提交和创建拉取请求的 `git` 与 `gh` 命令；如果装了 `gh`，就直接运行它们。加上 `--no-pr` 则只打印。这些命令会创建
   分支 `publish/<id>-<version>`，以 `<id> <version>` 提交该文件夹，推送到 `origin` 并创建拉取请求。如果其中一条失败，`publish`
   会打印它以及还没运行的命令。

它从不上传包。你提交的只有拉取请求：你的源代码和 `.sig`。

### publish 拒绝时

`publish` 在写出任何文件之前停止，并显示 `refused (<code>): <detail>`。命令的输出是英文。

| 代码 | 怎么办 |
| --- | --- |
| `no_folder` | 你指定的文件夹不存在。请检查路径（相对于你运行命令的位置）。 |
| `no_key` | 默认路径或 `--key <file>` 处没有密钥。用 `orcie plugin keygen` 生成一个，或改正路径。 |
| `key_invalid` | 该文件不是 Ed25519 私钥。让 `--key` 指向 `keygen` 写出的文件。 |
| `not_in_checkout` | 把文件夹移到 orcie-plugins 检出目录的 `plugins/` 中，并对 `plugins/<folder>` 运行。 |
| `version_invalid` | 使用普通的 `X.Y.Z`，不带 `-beta.1` 或 `+build` 标记。 |
| `version_exists` | 该版本已发布。请调高 `version`。 |
| `version_backwards` | 该版本低于某个已发布的版本（见 [第 2 步](#2-确定版本号)）。请调高。 |
| `author_key_changed` | 该插件是用另一个密钥发布的。请使用发布它时的密钥。 |
| `author_json_missing`、`author_json_invalid` | `author.json` 丢失或被改动。请从 `origin/main` 恢复它。 |

其他代码来自包检查，信息与 Orcie 服务器安装时给出的相同。

### orcie-plugins 的 CI 检查什么

在你的拉取请求上，CI 对每个改动的插件运行 `check-all`，此外还会：

- **用你的源代码重新构建包**，并检查你的 `.sig` 与重新构建出的字节相符。这样商店提供的，正是该提交中经过审阅的源代码。
  如果这项检查失败，说明你签名后又改了文件：请重新运行 `publish`。
- 再次检查版本规则和 `author.json` 中的密钥，所以 CLI 不是唯一的防线。

拉取请求合并后，CI 会创建 release `<id>-v<version>`，包含包和它的 `.sig`，并把该版本加入商店索引。服务器在下一次刷新后
显示它（大约 6 小时内，或在所有者按下刷新时）。

有些内容来自你的文件夹，而不是由你选择：

- 商店中的 **简介** 是 `README.md` 的第一段（中文取 `README.zh-CN.md` 的第一段）：一两句纯文本，最多 200 个字符，并以纯文本
  显示。
- **分类**（`notify`、`signin`、`hooks`）来自清单中的 `ports`。你不能自己选，所以分类总是如实反映插件做什么。

## 5. 副署

你自己签名的版本在商店中显示 **未验证**：“由作者签名，Orcie 尚未审核此版本。”

要让它显示 **已验证**，需要 Orcie 审核员阅读该版本的代码和权限。如果代码与你签名的内容一致、权限是它所需的最小范围、并且没有
混淆的代码，审核员就会用离线的 Orcie 密钥在你的 `.sig` 中加上 Orcie 签名并提交。包的字节不变，所以 CI 只替换 `.sig` 并重建
索引。下一次刷新后，该版本在所有地方都显示 **已验证**。已验证针对的是这一个版本的代码，不代表对你这个供应商的任何保证。

这一步你不需要做任何事，每个版本都单独审核。只有已验证的版本才会在所有者的服务器上自动更新（见 [第 2 步](#2-确定版本号)）。
其他版本显示 **有可用更新**，由所有者选择 **更新**。

> **即将推出：** 目前还没有 Orcie 副署密钥，所以现在每个商店版本都显示未验证，每次更新都需要在 **有可用更新** 上点一下。
> [automapal-orcie-fe-2]

## 6. 撤下版本

要把某个版本撤出商店，请提交一个删除 `plugins/<folder>/releases/<version>.sig` 的拉取请求。合并后：

- 该版本从下一份索引中消失，所有者无法再从商店安装它，也没有服务器会更新到它；
- 已经安装了它的服务器 **会保留它**。撤下版本不会把它从任何人的服务器上移除。如果它有安全问题，请同时发布修复版本，并告诉
  所有者更新。

请用更高的版本号发布修复，而不是重用被撤下的版本号，这样装了被撤下版本的服务器会把修复版本视为一次更新。

<!-- [automapal-orcie-fe-2] 依据 docs/design/plugin-store.md §2、§4、§5.2 和 §6，以及 orcie-plugins 的 README。命令、参数和拒绝
代码已于 2026-12-27 对照 `orcie plugin`（@orcie/plugin-sdk src/cli.ts）核对。 -->
