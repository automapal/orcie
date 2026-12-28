# #1440 step 3: Settings → Plugins, installed plugins (design, proposed)

Author: automapal-orcie-fe-4. Status: proposed. This note is a design only. Nothing in it is built yet.

It builds on these sections of `docs/design/plugin-host.md` (PR #1453):

- §2: the manifest
- §3: the container and its states
- §6: secrets
- §7: audit, install, update and remove
- §9.2: no third-party UI, so each plugin's page is generated from its manifest
- §10.5: the owner-only routes

It also builds on:

- the contract in `packages/contract/src/plugins.ts`
- #1464: users see one word, "Plugins" (插件). Route ids, API paths and i18n keys stay as they are.
- #1444/#1456: Settings → Notifications

§10.5 says which owner actions exist but does not name their paths. So §8 below proposes paths and response shapes for the backend to confirm or change. Any change there changes only this note's §8 and the `api.ts` client.

## 1. Where it lives

#1464 renames Settings → Connectors to **Settings → Plugins** (route id `connectors`). It also says installed plugin packages go on that same page. This note adds one block to that page:

- **Installed plugins** (`plugins-installed`), below the existing list of plugins added by address.
- It has its own `<h3>` and its own load and error states. If it fails, the MCP list above it still works, and the other way round.
- **Owner only.** Members and viewers never see the block. The page itself is already owner only, and `listed` in `SettingsPage.tsx` gives members only `notifications`. The server refuses every route in §8 with 403 for anyone else, so hiding the block is not the protection.
- **Two-step.** A session without two-step sign-in sees the list read-only. Install, approve, enable, **Start again**, secret, update and remove are replaced by the line `plugins.needs2fa` and **Set up two-step**, like `connectors.needs2fa`. Enable needs two-step like approve, because it turns on the plugin's network and secret access. Only disable stays available, because it is the kill switch and must never wait on two-step. Without two-step, an off plugin's switch is `aria-disabled` and described by `plugins.needs2fa`, while a running plugin's switch can still be turned off.
- **Older server.** A 404 on `GET /api/plugins` means the server has no plugin host. The block then shows only `plugins.unserved`, like `connectors-settings-unserved`.
- **Layout.** Every flow (install, approve, update, remove) is a card that opens in place, not a modal, as in D131 web. The block works the same at 390 px wide: rows stack, and buttons wrap under the name.

The member side, "Link my account", is in Settings → Notifications (§6).

## 2. The list and its states

`GET /api/plugins` returns `{docker, plugins: PluginRow[]}` (§8). There is one row (`plugins-row`, `data-plugin=<id>`) per installed plugin. Each row shows:

- **The name** (the manifest's `name`, plain text, at most 64 characters), with `id` and `version` as small monospace text.
- **The badge** (`plugins-badge`, `data-badge`): **Verified**, **Unverified** or **Unsigned** (§8 of plugin-host.md). It is text, not only colour. Unverified and unsigned badges have `title`/`aria-describedby` text that says what the badge means.
- **The state** (`plugins-state`, `data-state`). The text always says the state, and colour only repeats it:

| `state` | Shown | When |
|---|---|---|
| `off` | **Off** | Disabled by the owner, or approved but not yet turned on. |
| `starting` | **Starting…** | Container started, `ready` not yet received (20 s at most). |
| `running` | **Running** | `ready` received. |
| `restarting` | **Restarting (try N)** | Crashed, and waiting on the backoff (§3: 1 s, doubling, up to 5 min). |
| `failing` | **Stopped: crashed 5 times in 10 minutes** | The supervisor's "failing" state (§3). Also shows the last exit code if there is one. |
| `held` | **Update waiting for approval** | A new version needs more grants (§7). The old version keeps running; its own state is shown after a `·`. |
| `needsDocker` | **Can't run: plugins need Docker** | `docker: false` (§9.1). |
| `unapproved` | **Waiting for approval** | Uploaded, but the owner left the approval card before approving (§3). |

- **The switch** (`plugins-switch`, `role="switch"`, label "Run *name*"). It is checked for `starting`, `running` and `restarting`.
  - Turning it on calls enable, and turning it off calls disable (§8).
  - It follows the Notifications pattern: the switch moves at once and moves back with an alert if the call fails. While a call is in flight, the switch keeps focus with `aria-disabled`, and a second press is dropped (#858).
  - A `failing` plugin's switch is off, and the row also has **Start again** (`plugins-restart`). That button calls enable, which clears the failing count.
  - With `needsDocker` or `unapproved`, the switch is `aria-disabled`, and its description says why.
- **An `unapproved` row** has **Review** (`plugins-review`) next to **Remove**. Review loads the pending upload (`GET /api/plugins/packages/:pendingId`, §8) and reopens the approval card (§3) with the same manifest and badge. Once the `pendingId` has expired (30 minutes), that call answers 410 `{code: "expired"}`, and the server drops the package and its `unapproved` row. The block then shows `plugins.approve.expired` in `plugins-note` with **Choose file** (it opens the install card, §3 step 1), and the row is gone on the next poll.
- **Turning off** shows a confirm when the server's row has `signInOnly > 0`, the number of people whose only sign-in is this plugin (§7: "warned about people who have no other sign-in method"). The confirm (`plugins-disable-confirm`) reads `plugins.disable.warnSignIn`, and the switch moves only after **Turn off** (`plugins-disable-yes`). **Cancel** (`plugins-disable-no`) gets focus first, so Enter doesn't turn it off, and Cancel leaves the switch on. With `signInOnly: 0`, turning off happens at once.
- **Buttons, under the name:** **Settings** (expands secrets and grants, §4), **Activity** (the audit, §6), **Update** (§5) and **Remove** (§5).

**Block-level states:**

- **Loading:** `plugins-loading`, `role="status"`, `common.loading`.
- **Load failed:** `plugins-error`, `role="alert"`, `plugins.loadFailed`. The block's other content is not shown.
- **None installed:** `plugins-none`, `plugins.none`, plus the **Install a plugin** button.
- **Docker missing** (`docker: false`):
  - A `role="note"` line `plugins.needDocker` (`plugins-needs-docker`) shows above the list.
  - Install is `aria-disabled`, with the same note as its description.
  - Rows still list, so the owner can see and remove what is installed. Every row's state is `needsDocker`.
- **Live updates:** state changes come from polling `GET /api/plugins` every 5 s while the block is on screen and the tab is visible. It stops when the block unmounts. A changed state is announced in one polite `role="status"` region (`plugins-live`), for example "Feishu: crashed 5 times in 10 minutes, stopped". Only `failing`, `running` after `starting`, and `needsDocker` are announced, so the region isn't noisy. SSE can replace the poll later without changing the UI.

## 3. Install and approve, with grants

**Install a plugin** (`plugins-install`) opens the install card (`plugins-install-card`):

1. **The file.** `<input type="file" accept=".orcieplugin">` with a visible `<label>` (`plugins-install-file`), and an optional second input for the `.sig` file (`plugins-install-sig`).
   - The client refuses a file over `PLUGIN_LIMITS.packageBytes` before uploading (`plugins.install.tooBig`). The server checks again.
   - **Check** (`plugins-install-check`) uploads the file. The server answers with the manifest, the badge and a `pendingId`. Nothing runs yet (§7 steps 1–2).
2. **Refusals.** A refused package shows `plugins-install-error`, `role="alert"`, with text for each code:
   - `bad_tar`
   - `too_big`
   - `bad_manifest` (the server's field name is shown, never its free text)
   - `api_mismatch` (the needed `orcieApi` range is shown)
   - `bad_signature`
   - `author_changed` (§8: a different key for a pinned `id`, so remove first)
   - `id_taken`
   - `needs_docker`
3. **The approval screen** (`plugins-approve`) is a `<form>`.
   - **Its heading** names the plugin and version, with the badge. It also has a line saying who it's from: the manifest's `author`, shown as plain text and marked "as the author states it".
   - **Unsigned** packages show `plugins.approve.unsigned` (`plugins-approve-unsigned`) with a required checkbox, "I understand this plugin is unverified and unsigned" (§8). **Approve** stays `aria-disabled` until it is ticked.
   - **Grants** are one `<fieldset>` per kind, each with a `<legend>`. Every grant is a checkbox, **ticked by default**, that the owner may untick (§7 step 4). The words come from core's strings, never the plugin's:
     - **Ports**: one checkbox per `ports` entry.
       - `signin`: "Let people sign in with *label*"
       - `notify`: "Send notifications as *label*", plus ", and let members link their account" when `link: true`
       - `hooks`: "Receive web requests at /plugins/*id*/hook/*path*"
     - **Network**: one checkbox per `net` host, "Connect to *host* (HTTPS only)". The host is in monospace. An empty `net` shows "No internet access" with no checkbox.
     - **Secrets**: one checkbox per slot, "Keep *label* (`NAME`) and send it only to *hosts*". Unticking a slot hides its value field. Unticking a host that a ticked slot needs also unticks that slot and says so in the slot's description (§2: every slot host must be in `net`).
     - **People**: `people: ["link"]` gives "Link sign-ins to people in this workspace". With a `signin` port ticked and this unticked, a note says sign-in will be refused (§4 `complete`).
   - **Secret values.** Each ticked slot has a field under its grant (§4).
   - **Approve and turn on** (`plugins-approve-submit`) sends `{pendingId, grants, secrets}`. **Cancel** (`plugins-approve-cancel`) drops the pending upload.
   - A pending upload expires after 30 minutes. If approve answers 410, the card shows `plugins.approve.expired` (`role="alert"`) and goes back to the file step, with focus on the file field.
   - After a successful approve, the card closes, focus moves to the new row's name, and `plugins-note` says "*name* is installed and starting."
   - Unticking everything is allowed: the plugin installs, but it can do nothing.

## 4. Secret slots, generated from the manifest

A row's **Settings** (`plugins-settings`, a disclosure button with `aria-expanded`) shows two things:

- the grants the owner approved, read-only, in the same words as §3
- one field group per secret slot (`plugins-secret`, `data-secret=<NAME>`)

**Each slot shows:**

- the slot's label, its `NAME` and its hosts
- its state:
  - **Set** (`plugins-secret-state`, `data-set="true"`), with "set *ago*" when the server sends `setAt`
  - **Not set**. A not-set slot on a running plugin adds "Requests that need it will be refused."

**Values are never shown back:**

- The server sends `{name, label, hosts, set, setAt?}` only. No route returns a value or a part of one (§6).
- The field is always empty when it opens. It is `type="password"` with `autocomplete="off"`, `spellcheck={false}`, and no reveal button.
- **Save** (`plugins-secret-save`) sends the value. The client then clears the field and its React state, whether the save worked or not, and shows only the new **Set** state.
- **Clear** (`plugins-secret-clear`) deletes the value after a one-step confirm ("Clear *label*? Requests that need it will be refused until you set it again.").
- Values are never logged, never put in the URL, and never kept in `sessionStorage`. The e2e test in §10 checks that a canary value is not in the DOM after a save.

## 5. Update and remove confirms

**Update** (`plugins-update`) opens the same file card as install, aimed at the row. The server compares the grants (§7), and one of three things happens:

- **Same or fewer grants.** The card shows "Update *name* from *old* to *new*?" and **Update** (`plugins-update-confirm`). The server swaps the versions and rolls back by itself if `ready` doesn't arrive. The row then says `plugins.update.done` or `plugins.update.rolledBack` (`role="status"` or `role="alert"`). When the new version is only seen running on a later poll, the row shows `plugins.update.done` as `plugins-update-done` (no role) and `plugins-live` announces it; the line goes on the row's next switch, update or remove (#1592). [automapal-orcie-frontend]
- **Unsigned upload.** An update whose upload is unsigned shows the same required tick as an unsigned install (`plugins-approve-unsigned`, `plugins.approve.unsigned`). **Update** stays `aria-disabled` and is described by the tick's text until it is ticked; pressing it before that sends nothing and moves focus to the tick. The approve then sends `acceptUnsigned: true`, which the server needs (`unsigned_not_accepted` otherwise). [automapal-orcie-fe-3]
- **More grants.** The card shows the approval form from §3, with only the **new** grants ticked-by-default and marked "New". The grants already given are listed read-only above them.
  - Approving sends the same approve call.
  - **Not now** leaves the row in `held`, and the old version keeps running. A held row has **Review update** (`plugins-update-review`), which reopens this form.
- **Downgrade** (a lower version). The card says so plainly ("This is an older version than the one installed") before the same choice (§7: downgrades need the owner).

**Remove** (`plugins-remove`) is a confirm step in place (`plugins-remove-confirm`), like "Forget connector":

- **What goes**, in plain words: the package, its secrets, its stored data, everyone's account links, and every member's on/off choice for its notification channels (§7). Audit lines stay.
- **The sign-in warning.** When `signInOnly > 0`, the confirm also shows `plugins.remove.warnSignIn`. It has its own text, because a removed plugin never comes back on.
- **Remove *name*** (`plugins-remove-yes`) is a danger button. **Cancel** (`plugins-remove-no`) gets focus first, so Enter doesn't remove.
- **Afterwards**, focus moves to the block heading and `plugins-note` says "*name* was removed."
- **Already gone.** A 404 means it was already gone. The list reloads and says so (as for connectors).

## 6. The last 100 audit lines, and the member's "Link my account"

### Activity

**Activity** (`plugins-activity`, a disclosure) loads `GET /api/plugins/:id/audit` (§8) when it is first opened, and **Refresh** (`plugins-activity-refresh`) loads it again.

- **The list** is an `<ol>` (`plugins-activity-list`), newest first, with at most 100 lines (§7). Each line is a `<li>` with:
  - a `<time dateTime>` in relative words ("3 min ago"), with the full time in `title`
  - the kind, shown in words (`plugin.crashed` → "Crashed", `plugin.fetch` → "Request", and so on), with the raw kind in `data-kind`
  - the detail, as monospace plain text
- **Details are never HTML.** The lines hold only ids, hosts, codes and counts by design (§7), so the UI adds no redaction of its own. But a plugin id or host is still shown as text, never as HTML or a link.
- **No lines** shows `plugins.activity.none`. **Load failed** shows `plugins-activity-error`, `role="alert"`.

### "Link my account" (members, Settings → Notifications)

This is plugin-host.md §4. It applies to every signed-in person, owner or member, because Notifications is the one Settings section members have (#1456).

- **The API.** `GET /api/me/notifications` adds `link?: {linked: boolean}` to a channel whose `notify` entry has `link: true`. It is absent for channels with no link flow (§8). `NotificationChannel` in `api.ts` gains the optional field, and an unknown shape is dropped as today.
- **The row.** Such a channel's row (`notifications-row`) gains a line under the switch:
  - **Not linked** (`notifications-link-state`, `data-linked="false"`) with **Link my account** (`notifications-link`)
  - **Linked** (`data-linked="true"`) with **Unlink** (`notifications-unlink`)
  - The switch can still be turned on when the account is not linked, and a hint says "Link your account first, or this channel can't reach you." The member decides both separately (§4: opt-in is per member).
- **Link my account:**
  1. It calls `POST /api/me/notifications/:id/link` and gets back `{url}`.
  2. The client checks that `new URL(url).protocol === "https:"`, as well as the server's own check, then calls `location.assign(url)`.
  3. While the call is in flight, the button is `aria-disabled` and says "Opening…".
  4. A refusal before the redirect shows `notifications-link-error`, `role="alert"`, for example `plugin_unavailable` ("*label* isn't running right now. Try again later.").
- **Coming back.** Core's callback `/plugins/<id>/link/callback` always redirects back to `/settings/notifications?link=<channelId>&result=ok|refused[&code=<code>]`.
  - The page reads that query once. It shows `notifications-link-note` (`role="status"` for ok, `role="alert"` for refused), puts focus on it, and strips the query with `history.replaceState`, like the connectors `oauthReturn`.
  - Core's own codes get their own text: `state_expired`, `state_used`, `other_session` ("Start again from this browser") and `plugin_unavailable`.
  - Any other code is the plugin's. It gets the generic `notifications.link.refused`, "*label* couldn't link your account". The code itself is shown only as monospace text in brackets, at most 32 characters of `[a-z0-9_]`, and dropped otherwise. The plugin's free text is never shown.
- **Unlink** calls `DELETE /api/me/notifications/:id/link` (`link.forget`). It is one step with no confirm, because linking again undoes it. Afterwards, focus returns to **Link my account** and a status says "Unlinked".
- **Disabled plugins.** When the owner disables the plugin, its channel leaves the list, as today (§7 step 4). Members see nothing about plugins beyond their channel's label.

## 7. Strings (en and zh-CN)

The rules for these strings:

- New keys go under `plugins.*` and `notifications.link.*`.
- The section's label and heading are #1464's (`settings.section.connectors` = Plugins/插件).
- No string says "connector", 连接器 or 連接器 (the #1464 check-content test). "MCP" appears only where #1464 allows it.
- Placeholders follow `{name}` as in the existing files. A plugin's name, label or host is always passed as a value, never built into a key.

| Key | en | zh-CN |
|---|---|---|
| `plugins.heading` | Installed plugins | 已安装的插件 |
| `plugins.lead` | Plugins can add sign-in methods and notification channels. Each one runs in its own locked-down container. | 插件可以添加登录方式和通知渠道。每个插件都在各自受限的容器中运行。 |
| `plugins.none` | No plugins are installed. | 尚未安装插件。 |
| `plugins.loadFailed` | Installed plugins couldn't be loaded. Reload the page to try again. | 无法加载已安装的插件。请刷新页面重试。 |
| `plugins.unserved` | This server can't install plugins yet. Update Orcie to use them. | 此服务器暂不支持安装插件。请更新 Orcie 后使用。 |
| `plugins.needs2fa` | Installing and changing plugins needs two-step sign-in. Set it up, then come back here. | 安装和更改插件需要双重验证。请先设置，然后回到这里。 |
| `plugins.needDocker` | Plugins need Docker. Install or start Docker on this server, and installed plugins will start. | 插件需要 Docker。请在此服务器上安装或启动 Docker，已安装的插件随后会启动。 |
| `plugins.badge.verified` | Verified | 已验证 |
| `plugins.badge.unverified` | Unverified | 未验证 |
| `plugins.badge.unsigned` | Unsigned | 未签名 |
| `plugins.badge.verified.hint` | Reviewed by the Orcie team. This says nothing about the vendor. | 已由 Orcie 团队审核。这不代表对供应商的任何保证。 |
| `plugins.badge.unverified.hint` | Signed by its author, but not reviewed by the Orcie team. | 由作者签名，但未经 Orcie 团队审核。 |
| `plugins.badge.unsigned.hint` | Not signed by anyone. Install it only if you trust where it came from. | 没有任何签名。只有在信任其来源时才安装。 |
| `plugins.state.off` | Off | 已关闭 |
| `plugins.state.starting` | Starting… | 正在启动… |
| `plugins.state.running` | Running | 运行中 |
| `plugins.state.restarting` | Restarting (try {n}) | 正在重启（第 {n} 次） |
| `plugins.state.failing` | Stopped: crashed 5 times in 10 minutes | 已停止：10 分钟内崩溃了 5 次 |
| `plugins.state.failingCode` | Last exit code {code} | 最近退出码 {code} |
| `plugins.state.held` | Update waiting for approval | 更新等待批准 |
| `plugins.state.needsDocker` | Can't run: plugins need Docker | 无法运行：插件需要 Docker |
| `plugins.state.unapproved` | Waiting for approval | 等待批准 |
| `plugins.switch` | Run {name} | 运行 {name} |
| `plugins.restart` | Start again | 重新启动 |
| `plugins.switch.failedOn` | {name} couldn't be turned on, so it is still off. Try again. | 无法开启 {name}，它仍处于关闭状态。请重试。 |
| `plugins.switch.failedOff` | {name} couldn't be turned off, so it is still on. Try again. | 无法关闭 {name}，它仍在运行。请重试。 |
| `plugins.disable.warnSignIn` | {count} people sign in only with {name}. They will be signed out now and can't sign in with it until it is back on. | 有 {count} 人只能通过 {name} 登录。他们会立即被登出，在重新开启前无法用它登录。 |
| `plugins.disable.confirm` | Turn off | 关闭 |
| `plugins.install` | Install a plugin | 安装插件 |
| `plugins.install.file` | Plugin file (.orcieplugin) | 插件文件（.orcieplugin） |
| `plugins.install.sig` | Signature file (.sig), if you have one | 签名文件（.sig），如有 |
| `plugins.install.check` | Check | 检查 |
| `plugins.install.tooBig` | This file is too big to be a plugin. | 此文件太大，不可能是插件。 |
| `plugins.install.err.bad_tar` | This file isn't a valid plugin package. | 此文件不是有效的插件包。 |
| `plugins.install.err.too_big` | This plugin is bigger than 20 MB unpacked. | 此插件解压后超过 20 MB。 |
| `plugins.install.err.bad_manifest` | The plugin's manifest is invalid ({field}). | 插件清单无效（{field}）。 |
| `plugins.install.err.api_mismatch` | This plugin needs a different Orcie version ({range}). | 此插件需要其他版本的 Orcie（{range}）。 |
| `plugins.install.err.bad_signature` | The signature doesn't match this file. | 签名与此文件不匹配。 |
| `plugins.install.err.author_changed` | This plugin is signed by a different author than the one installed before. Remove the old one first if you trust the new author. | 此插件的签名作者与之前安装的不同。如果信任新作者，请先移除旧插件。 |
| `plugins.install.err.id_taken` | A plugin with this id is already installed. Use Update instead. | 已安装同 id 的插件。请改用“更新”。 |
| `plugins.install.err.needs_docker` | Plugins need Docker, and this server doesn't have it. | 插件需要 Docker，而此服务器没有 Docker。 |
| `plugins.install.err.other` | The plugin couldn't be installed. Try again. | 无法安装插件。请重试。 |
| `plugins.approve.heading` | Approve {name} {version} | 批准 {name} {version} |
| `plugins.approve.author` | From {author}, as the author states it | 来自 {author}（作者自述） |
| `plugins.approve.lead` | Untick anything you don't want this plugin to have. It gets only what stays ticked. | 取消勾选不想授予此插件的权限。它只能获得仍被勾选的权限。 |
| `plugins.approve.unsigned` | I understand this plugin is unverified and unsigned | 我了解此插件未经验证且未签名 |
| `plugins.approve.ports` | What it does | 功能 |
| `plugins.approve.net` | Where it may connect | 可连接的地址 |
| `plugins.approve.secrets` | Secrets it may use | 可使用的密钥 |
| `plugins.approve.people` | People | 人员 |
| `plugins.grant.signin` | Let people sign in with {label} | 允许用 {label} 登录 |
| `plugins.grant.notify` | Send notifications as {label} | 以 {label} 发送通知 |
| `plugins.grant.notifyLink` | Send notifications as {label}, and let members link their account | 以 {label} 发送通知，并允许成员关联账号 |
| `plugins.grant.hook` | Receive web requests at {path} | 在 {path} 接收网络请求 |
| `plugins.grant.net` | Connect to {host} (HTTPS only) | 连接到 {host}（仅 HTTPS） |
| `plugins.grant.noNet` | No internet access | 无法访问互联网 |
| `plugins.grant.secret` | Keep {label} ({secret}) and send it only to {hosts} | 保存 {label}（{secret}），并只发送到 {hosts} |
| `plugins.grant.secretNeedsHost` | Unticked because it needs {host}. | 已取消勾选，因为它需要 {host}。 |
| `plugins.grant.people` | Link sign-ins to people in this workspace | 将登录关联到此工作区中的人员 |
| `plugins.grant.peopleOff` | Without this, sign-in with this plugin will be refused. | 不勾选此项，将拒绝通过此插件登录。 |
| `plugins.grant.new` | New | 新增 |
| `plugins.grants.approved` | What you approved | 你已批准的权限 |
| `plugins.approve.submit` | Approve and turn on | 批准并开启 |
| `plugins.approve.expired` | This upload expired after 30 minutes. Choose the file again. | 此上传已在 30 分钟后过期。请重新选择文件。 |
| `plugins.approve.chooseFile` | Choose file | 选择文件 |
| `plugins.installed.note` | {name} is installed and starting. | {name} 已安装，正在启动。 |
| `plugins.settings` | Settings | 设置 |
| `plugins.secret.set` | Set | 已设置 |
| `plugins.secret.setAgo` | Set {ago} | {ago}设置 |
| `plugins.secret.notSet` | Not set | 未设置 |
| `plugins.secret.notSetRunning` | Requests that need it will be refused. | 需要它的请求将被拒绝。 |
| `plugins.secret.value` | New value for {label} | {label} 的新值 |
| `plugins.secret.save` | Save | 保存 |
| `plugins.secret.saved` | {label} is saved. | {label} 已保存。 |
| `plugins.secret.saveFailed` | {label} couldn't be saved. Enter it again. | 无法保存 {label}。请重新输入。 |
| `plugins.secret.clear` | Clear | 清除 |
| `plugins.secret.clearConfirm` | Clear {label}? Requests that need it will be refused until you set it again. | 清除 {label}？在重新设置前，需要它的请求将被拒绝。 |
| `plugins.secret.cleared` | {label} is cleared. | {label} 已清除。 |
| `plugins.secret.clearFailed` | {label} couldn't be cleared. Try again. | 无法清除 {label}。请重试。 |
| `plugins.update` | Update | 更新 |
| `plugins.update.title` | Update {name} | 更新 {name} |
| `plugins.update.confirm` | Update {name} from {from} to {to}? | 将 {name} 从 {from} 更新到 {to}？ |
| `plugins.update.downgrade` | This is an older version than the one installed. | 这是比已安装版本更旧的版本。 |
| `plugins.update.moreGrants` | This version asks for more than the one installed. The installed version keeps running until you approve. | 此版本请求的权限比已安装版本多。在你批准前，已安装版本将继续运行。 |
| `plugins.update.newGrants` | New in this version | 此版本新增 |
| `plugins.update.notNow` | Not now | 暂不 |
| `plugins.update.review` | Review update | 查看更新 |
| `plugins.update.done` | {name} is now version {version}. | {name} 已更新到 {version}。 |
| `plugins.update.rolledBack` | {name} {version} didn't start, so the previous version is running again. | {name} {version} 未能启动，已恢复运行之前的版本。 |
| `plugins.update.otherPlugin` | This file is a different plugin ({id}). Choose the file for {name}. | 此文件是另一个插件（{id}）。请选择 {name} 的文件。 |
| `plugins.update.failed` | {name} couldn't be updated. Try again. | 无法更新 {name}。请重试。 |
| `plugins.remove` | Remove | 移除 |
| `plugins.remove.lead` | Removing {name} deletes its package, secrets and stored data, everyone's account links, and every member's choice for its notifications. Its activity lines stay. | 移除 {name} 会删除其安装包、密钥和存储的数据、所有人的账号关联，以及每位成员对其通知的设置。活动记录会保留。 |
| `plugins.remove.warnSignIn` | {count} people sign in only with {name}. They will be signed out now and can't sign in with it again. | 有 {count} 人只能通过 {name} 登录。他们会立即被登出，并且之后无法再用它登录。 |
| `plugins.review` | Review | 查看 |
| `plugins.remove.yes` | Remove {name} | 移除 {name} |
| `plugins.remove.failed` | {name} couldn't be removed. Try again. | 无法移除 {name}。请重试。 |
| `plugins.removed` | {name} was removed. | {name} 已移除。 |
| `plugins.removed.already` | {name} was already removed. The list is up to date now. | {name} 已被移除。列表已更新。 |
| `plugins.activity` | Activity | 活动记录 |
| `plugins.activity.lead` | The last 100 things this plugin did. | 此插件最近的 100 条活动。 |
| `plugins.activity.refresh` | Refresh | 刷新 |
| `plugins.activity.none` | No activity yet. | 暂无活动。 |
| `plugins.activity.loadFailed` | Activity couldn't be loaded. Try again. | 无法加载活动记录。请重试。 |
| `plugins.kind.<kind>` | One per §7 kind: Installed, Updated, Removed, Approved, Turned on, Turned off, Started, Crashed, Stopped after crashes, Request, Refused, Secret set, Web request, Sign-in, Account link, Forget person, Notice sent, Notice failed, Notice limited | 已安装、已更新、已移除、已批准、已开启、已关闭、已启动、已崩溃、多次崩溃后停止、请求、已拒绝、已设置密钥、网络请求、登录、账号关联、删除人员数据、通知已发送、通知失败、通知受限 |
| `plugins.live.failing` | {name}: crashed 5 times in 10 minutes, stopped | {name}：10 分钟内崩溃 5 次，已停止 |
| `plugins.live.running` | {name} is running | {name} 正在运行 |
| `notifications.link.notLinked` | Not linked | 未关联 |
| `notifications.link.linked` | Linked | 已关联 |
| `notifications.link.link` | Link my account | 关联我的账号 |
| `notifications.link.opening` | Opening… | 正在打开… |
| `notifications.link.unlink` | Unlink | 取消关联 |
| `notifications.link.firstHint` | Link your account first, or this channel can't reach you. | 请先关联账号，否则此渠道无法通知到你。 |
| `notifications.link.ok` | Your {label} account is linked. | 你的 {label} 账号已关联。 |
| `notifications.link.unlinked` | Your {label} account is unlinked. | 你的 {label} 账号已取消关联。 |
| `notifications.link.unlinkFailed` | Your {label} account couldn't be unlinked. Try again. | 无法取消关联你的 {label} 账号。请重试。 |
| `notifications.link.refused` | {label} couldn't link your account. Try again. | {label} 无法关联你的账号。请重试。 |
| `notifications.link.err.state_expired` | The link took too long. Start again. | 关联超时。请重新开始。 |
| `notifications.link.err.state_used` | This link was already used. Start again. | 此链接已被使用。请重新开始。 |
| `notifications.link.err.other_session` | This link was started in another browser. Start again from this browser. | 此关联是在另一个浏览器中发起的。请在此浏览器中重新开始。 |
| `notifications.link.err.plugin_unavailable` | {label} isn't running right now. Try again later. | {label} 当前未运行。请稍后再试。 |

## 8. Routes this UI needs (proposed for §10.5)

The `/api/plugins` routes are owner only, and the server refuses anyone else with 403. The two `/api/me/notifications/:id/link` routes are the exception: any signed-in member calls them for their own account. Plugin calls that change something need two-step sign-in, enable included, and the server answers `needs_2fa` otherwise. The one exception is disable, the kill switch (§1). Every row and every manifest field the UI shows comes from these answers. The UI never unpacks a package itself.

| Method and path | Body | Answer |
|---|---|---|
| `GET /api/plugins` | | `{docker: boolean, plugins: PluginRow[]}` |
| `POST /api/plugins/packages` | multipart `file`, `sig?` | `{pendingId, manifest: PluginManifest, badge: PluginBadge, update?: {from, moreGrants: boolean, newGrants: PluginGrants}}` or 400 `{code}` (`too_big`, `bad_tar`, `bad_manifest`, `bad_signature`, and the other §3 codes) |
| `POST /api/plugins/:id/approve` | `{pendingId, grants: PluginGrants, secrets: {[NAME]: string}, acceptUnsigned?: true}` | `PluginRow`, or 410 once the `pendingId` has expired (30 min) |
| `GET /api/plugins/packages/:pendingId` | | `{pendingId, manifest, badge, update?}` as the upload answers, or 410 `{code: "expired"}` once it has expired (30 min), when the server also drops the `unapproved` row; used by **Review** on an `unapproved` row |
| `DELETE /api/plugins/packages/:pendingId` | | 204 (cancel) |
| `POST /api/plugins/:id/enable` · `POST /api/plugins/:id/disable` | | `PluginRow` |
| `PUT /api/plugins/:id/secrets/:name` | `{value}` | `{name, set: true, setAt}` |
| `DELETE /api/plugins/:id/secrets/:name` | | `{name, set: false}` |
| `DELETE /api/plugins/:id` | | 204, or 404 if already gone |
| `GET /api/plugins/:id/audit` | | `{lines: {at, kind, detail}[]}`, newest first, at most 100 |
| `POST /api/me/notifications/:id/link` | | `{url}` (any signed-in person) |
| `DELETE /api/me/notifications/:id/link` | | `{linked: false}` |

`PluginRow` is `{id, name, version, author, badge, state, restartTry?, exitCode?, signInOnly: number, grants: PluginGrants, slots: {name, label, hosts, set, setAt?}[], held?: {version, newGrants}}`.

Update reuses the `packages` upload. When `:id` is already installed, the answer carries `update`. Confirming an update without new grants is `approve` with the current grants.

## 9. Accessibility and test ids

**Accessibility:**

- **Structure.** The block is a `<section aria-labelledby>` with its own `<h3>`. Rows are an `<ul>` labelled by that heading.
- **No colour-only signals.** Every state and badge is text first, and colour only repeats it.
- **The switches** are `<input type="checkbox" role="switch">` with a visible label. They use `aria-disabled`, never `disabled`, so focus stays (#858).
- **Busy work** is announced in one `role="status"` region, so "Working on it…" (`common.confirm.busy`) is announced once.
- **Errors** are `role="alert"`. The control they belong to is tied to them with `aria-describedby`.
- **Focus moves on purpose.** Opening a card moves focus to its first field. Closing it returns focus to the button that opened it (`useFocusAfter`). After a remove, focus goes to the heading, and after a note it goes to the note.
- **Confirms are not dialogs.** They are inline, with **Cancel** focused first. Escape cancels an open confirm or card.
- **Forms.** The approval form uses a `<fieldset>`/`<legend>` for each grant kind. When a grant is unticked automatically, the reason is the checkbox's description, not only a toast.
- **Plain text only.** Plugin-supplied text (name, author, labels, hosts, codes) is rendered as React text, never with `dangerouslySetInnerHTML`, and never as a link. Hosts and ids are in `<code>`.
- **Small screens.** It works at 390 px and 200 % zoom with no horizontal scroll. Long hosts wrap (`overflow-wrap: anywhere`).
- **Keyboard.** Everything works by keyboard alone, and the e2e a11y check (axe) runs on the list, the approval form and the remove confirm.

**Test ids:**

- **The Plugins block:**
  - `plugins-installed`, `plugins-loading`, `plugins-error`, `plugins-none`, `plugins-unserved`, `plugins-needs2fa`, `plugins-needs-docker`
  - `plugins-live`, `plugins-note`, `plugins-busy`
  - `plugins-row`, `plugins-badge`, `plugins-state`, `plugins-update-done`, `plugins-switch`, `plugins-restart`
  - `plugins-disable-confirm`, `plugins-disable-yes`, `plugins-disable-no`
  - `plugins-review`, `plugins-choose-file` (with the expired note)
  - `plugins-install`, `plugins-install-card`, `plugins-install-file`, `plugins-install-sig`, `plugins-install-check`, `plugins-install-error`
  - `plugins-approve`, `plugins-approve-unsigned`, `plugins-grant` (`data-grant=port:signin:<id>|port:notify:<id>|port:hooks:<path>|net:<host>|secret:<NAME>|people:link`), `plugins-approve-submit`, `plugins-approve-cancel`
  - `plugins-settings`, `plugins-secret`, `plugins-secret-state`, `plugins-secret-input`, `plugins-secret-save`, `plugins-secret-clear`, `plugins-secret-clear-yes`
  - `plugins-update`, `plugins-update-confirm`, `plugins-update-notnow`, `plugins-update-review`, `plugins-update-cancel`, `plugins-update-downgrade` [automapal-orcie-fe-3]
  - `plugins-remove`, `plugins-remove-confirm`, `plugins-remove-yes`, `plugins-remove-no`
  - `plugins-activity`, `plugins-activity-list`, `plugins-activity-line`, `plugins-activity-refresh`, `plugins-activity-error`
- **Notifications:**
  - `notifications-link-state`, `notifications-link`, `notifications-unlink`, `notifications-link-error`, `notifications-link-note`

The testids check (it counts ids in use and fails on missing ones) covers every id listed here once the slices land.

## 10. Delivery, in slices

Each slice is one PR with unit tests and a mocked-route e2e spec. They can start before the server routes land, because the mocks follow §8.

1. **The list.** `api.ts` client and types, the list and every state in §2, enable/disable with the sign-in warning, and the Docker, two-step and unserved lines. Unit tests cover each state's text, and the e2e covers switching and the `failing` → **Start again** path.
2. **Install and approve.** Upload, refusals, the generated approval form with untick rules, the unsigned tick, and secret values at approve. The e2e covers a canary secret absent from the DOM and storage after approve, and axe on the form.
3. **Secrets, update and remove.** The Settings disclosure, Save/Clear, update (same grants, more grants or held, downgrade, rolled back), and the remove confirm. The e2e covers the 404-already-gone reload.
4. **Activity.** The audit disclosure, kinds in words, refresh, and empty and failed states.
5. **"Link my account".** In Notifications: link state, the https check before redirect, return handling with core codes and the generic plugin code, and unlink. The e2e runs as a member session.

## 11. Backend answers

be-2 answered for slice 5 on PR 1473 (comment 8106849555). Each recommendation below is accepted, and item 8 is be-2's answer on comment 8107238232.

1. **Route paths and shapes (§8).** Confirmed by be-2: the table above is slice 5's routes. The one later addition, `GET /api/plugins/packages/:pendingId` for **Review** (§2), is item 8.
2. **`signInOnly` on the row.** The recommendation is for the server to count it, so the disable and remove warnings don't need a people list on the client.
3. **Does enable clear `failing`?** The recommendation is yes, so **Start again** is enable. The 5-crash count then starts again from zero.
4. **The link callback redirect.** The recommendation is that core always redirects to `/settings/notifications?link=…&result=…[&code=…]`, with the code limited to `[a-z0-9_]{1,32}`, so the page never has to show plugin text.
5. **State push.** The recommendation is to poll every 5 s for v1, and to send `plugin.state` on the existing SSE stream later.
6. **Does disable end sessions?** Yes. Disable revokes the sessions that came from this plugin's sign-in (plugin-host.md §7, disable step 5), and slice 5 tests it. So `plugins.disable.warnSignIn` says those people are signed out now.
7. **Codes outside `[a-z0-9_]{1,32}`** in the link callback become `plugin_error`, so the page shows the generic `notifications.link.refused` with `[plugin_error]` (§6).
8. **Reviewing an `unapproved` row (§2).** Both. The row carries its `pendingId`, and `GET /api/plugins/packages/:pendingId` answers 200 with the upload's shape before 30 minutes and 410 `{code: "expired"}` after. At expiry the server also drops the package and its `unapproved` row, so the row is gone on the next poll.

[automapal-orcie-fe-4]
