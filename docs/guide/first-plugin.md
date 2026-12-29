# Write your first plugin

Author: automapal-orcie-be. [简体中文](first-plugin.zh-CN.md)

<!-- hr-capability: Write a plugin that adds a feature such as a notification channel, with the plugin SDK from the Orcie repository; install the package in Settings → Plugins (owners, needs Docker) -->

In this guide you build **Hello**, a plugin that adds a notification channel to Orcie. When an agent needs your approval or
answer, Orcie sends Hello a notice, and Hello writes it to its log. A real channel would post the notice to a chat app or a
phone instead. You don't need to change anything else to make that kind of plugin.

The whole walkthrough takes about 25 minutes:

| Step | Time |
|---|---|
| 1. Get set up | 5 min |
| 2. Write the manifest | 3 min |
| 3. Write the code | 7 min |
| 4. Try it on your computer | 2 min |
| 5. Package and check it | 3 min |
| 6. Install it in Orcie | 3 min |
| 7. Turn it on and see a notice go out | 2 min |

The finished files are in [`examples/hello-notify/`](examples/hello-notify/). You can copy them instead of typing.

## 1. Get set up

You need:

- **Node 20 or later** on your computer (the container runs Node 20), and a checkout of the Orcie repository. The plugin
  SDK isn't published to npm yet, so you use it from the checkout. In the repository root, run:

  ```sh
  npm ci
  npm run build -w @orcie/contract -w @orcie/plugin-sdk
  ```

- **An Orcie server that has Docker.** Each plugin runs in its own container with no internet access unless you approve it.
  Without Docker, Settings → Plugins says "Plugins need Docker. Install or start Docker on this server, and installed
  plugins will start."
- **Owner access** to that server. Only owners can install plugins.

Work in `docs/guide/examples/hello-notify/`, or make your own folder inside the checkout so `@orcie/plugin-sdk` resolves.
If you make your own folder, copy `try.mjs` and `check.mjs` from `examples/hello-notify/` into it: steps 4 and 5 run them.

## 2. Write the manifest

Every plugin has an `orcie-plugin.json` file. It tells Orcie what the plugin is and what it may do. Orcie shows this to the
owner before they approve it, and the plugin gets nothing it didn't ask for here.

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

- `id` is lowercase letters, digits and dashes. It must stay the same across versions.
- `orcieApi: "^1"` means "any version 1 of the plugin API".
- `entry` is the file Orcie runs, and `runtime` is what runs it (Node 20).
- `ports.notify` lists the notification channels the plugin adds. Members see the `label` in Settings → Notifications.
- `net` is the list of hosts the plugin may reach. Hello needs none, so the approval screen says "No internet access". A
  real channel would list its service's host here, such as `"api.example.com"`.
- `secrets` names the values the owner types in when they install it, such as an API token. Hello needs none.

## 3. Write the code

A plugin is a program that talks to Orcie over stdin and stdout. Each line is one
[JSON-RPC 2.0](https://www.jsonrpc.org/specification) message, and both sides can call the other. The design is in
[docs/design/plugin-host.md](../design/plugin-host.md) §4.

Here is what happens:

1. Orcie starts the plugin and calls `initialize` with `{ api, pluginId, grants }`.
2. The plugin answers, then calls `register` once for each port in its manifest, with `{ port, id, label }`.
3. The plugin calls `ready`. If it doesn't do this within 20 seconds, Orcie stops it.
4. From then on, Orcie calls `notify.send` with `{ id, personRef, notice }` for each person who turned the channel on.
   `notice` has `title`, `text` and `link`.
5. When someone leaves the workspace, Orcie calls `person.forget` so the plugin can delete what it kept about them.

The plugin can call `log` with `{ level, text }` at any time. Anything it prints to stderr goes to the same log.

Create `main.js`. It is plain Node 20 with no dependencies and no build step. Use `require`, not `import`: Node 20 runs a lone
`.js` file as CommonJS.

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

The rest of the file reads lines from stdin. It passes answers to the calls that are waiting and sends each call from Orcie to
`methods`. Copy it from [`examples/hello-notify/main.js`](examples/hello-notify/main.js). Most plugins can use it unchanged.

Some things to know:

- **Errors are short codes.** When a call fails, answer with a code such as `unknown_port`. Orcie keeps only codes made of
  `a-z`, `0-9` and `_`, up to 40 characters, and shows `error` for anything else. Your own message text never reaches the
  owner, so it can't leak or mislead anyone.
- **`personRef` is not a name.** Each plugin gets its own stable reference for each person. It can't be matched across plugins,
  and the plugin never learns who the person is.
- **Every call has a time limit.** Answer each call within 10 seconds. A plugin that crashes 5 times in 10 minutes is stopped,
  and the owner sees "Stopped: crashed 5 times in 10 minutes".

## 4. Try it on your computer

[`try.mjs`](examples/hello-notify/try.mjs) stands in for Orcie. It starts `main.js`, says yes to everything, and sends one
notice:

```sh
node try.mjs
```

You should see this:

```text
plugin answered call 1: {}
plugin -> orcie: register {"port":"notify","id":"notes","label":"Hello notes"}
plugin -> orcie: log {"level":"info","text":"hello is ready"}
plugin -> orcie: ready {}
plugin -> orcie: log {"level":"info","text":"hello: Ana needs your answer / Request #7 is waiting in Needs you. (for pr_examp…)"}
plugin answered call 2: {"ok":true}
```

`try.mjs` prints only what the plugin sends, so the first line is the plugin's answer to call 1, Orcie's `initialize`.
Call 2 is the notice. If the plugin never says `ready`, check the error it printed.
`try.mjs` gives up after 10 seconds.

## 5. Package and check it

A plugin package is a tar file, gzipped or not, with `orcie-plugin.json` at its root. Name it `.orcieplugin` so the install
screen offers it:

```sh
tar czf hello-1.0.0.orcieplugin orcie-plugin.json main.js
```

On macOS, put `COPYFILE_DISABLE=1` before `tar` so it doesn't add `._` files.

Then check it with the SDK. This runs the same checks Orcie runs when you install:

```sh
node check.mjs hello-1.0.0.orcieplugin
```

You should see `ok: hello 1.0.0, 2 files, badge unsigned`. If the package is refused, `check.mjs` prints the reason, then each
problem on its own line. A bad channel id, for example, gives:

```text
refused: manifest_invalid ports.notify[0].id must be a-z, 0-9 and single inner "-", starting with a letter
  ports.notify[0].id: ports.notify[0].id must be a-z, 0-9 and single inner "-", starting with a letter
```

Fix the problem and package it again.

## 6. Install it in Orcie

> The install screen needs the owner plugin routes from PR #1490. Until that is merged, Settings → Plugins says "This server
> can't install plugins yet. Update Orcie to use them." Even after that, the server doesn't start installed plugins until the
> plugin supervisor is wired in (#1440). Until then Hello never runs: its Activity has no **Started**, and **Hello notes**
> doesn't appear in Settings → Notifications. [automapal-orcie-fe-2]

1. As an owner, open **Settings → Plugins** and choose **Install a plugin**.
2. Under **Plugin file (.orcieplugin)**, pick `hello-1.0.0.orcieplugin`. Leave **Signature file (.sig), if you have one**
   empty, then choose **Check**.
3. The screen says **Approve Hello 1.0.0**. It lists what the plugin asks for: **Send notifications as Hello notes** and
   **No internet access**. The badge says **Unsigned**.
4. Tick **I understand this plugin is unverified and unsigned**, then choose **Approve and turn on**.
5. You see "Hello is installed and starting." In a few seconds, its state changes from **Starting…** to **Running**.

If it doesn't reach Running, choose **Activity** on Hello's row. It shows **Crashed** each time the plugin exits or misses `ready`.
Run `node try.mjs` again to see the error.

For everything on the approval card and in Settings → Plugins (secrets, updates, removing), see
[Install a plugin](install-plugin.md).

## 7. Turn it on and see a notice go out

Channels are off for every member until they turn them on.

1. Open **Settings → Notifications** and turn on **Hello notes**.
2. Get an agent to ask you something, for example by giving it a task that needs your approval. Orcie sends a notice such as
   "Ana needs your answer" to every channel you turned on, linking to **Needs you**.
3. In **Settings → Plugins**, choose **Activity** on Hello's row. You see **Started**, then **Notice sent** for each notice. If the plugin
   refused one, you see **Notice failed** with its code.

That's a working plugin. Settings doesn't show the plugin's own log lines yet.

## Sign it (optional)

A signed package gets the **Unverified** badge, or **Verified** when the owner trusts your key. Without a signature it says
**Unsigned**. To sign with an ed25519 key, use `signPackage` and `encodeSignatureFile` from `@orcie/plugin-sdk`, and give
owners the `.sig` file with the package. See [packages/plugin-sdk/README.md](../../packages/plugin-sdk/README.md#signatures).

## Ask for a secret (optional)

<!-- [automapal-orcie-fe-2] Follows docs/design/plugin-host.md §2, §5 and §6 and `PluginSecretSlot` in packages/contract/src/plugins.ts. -->

A plugin never holds a secret. It names a **slot** in `secrets`, and the owner fills that slot in when they install the
plugin. In a `fetch` call the plugin writes the placeholder `{{secret:NAME}}`, and Orcie puts the value in on its way
out. There are two kinds of slot.

**A token for a known host.** Give the slot a `name`, a `label` the owner sees, and the `hosts` it may be sent to. Every
host in `hosts` must also be in `net`:

```json
{
  "net": ["api.example.com"],
  "secrets": [{ "name": "API_TOKEN", "label": "API token", "hosts": ["api.example.com"] }]
}
```

Then put the placeholder in a header (or the body):

```js
await call("fetch", {
  url: "https://api.example.com/v1/notices",
  method: "POST",
  headers: { authorization: "Bearer {{secret:API_TOKEN}}", "content-type": "application/json" },
  body: JSON.stringify({ title, text }),
});
```

Orcie fills `{{secret:API_TOKEN}}` in only when the request goes to a host in that slot's `hosts`. A request to any other
host is refused and audited. A placeholder in the URL is refused.

**A URL the owner chooses.** Some services give each user their own address, such as a webhook URL. Then the URL itself
is the secret. Mark the slot `"url": true` and give it no `hosts`. The official
[webhook-notify](https://github.com/automapal/orcie-plugins/tree/main/plugins/webhook-notify) plugin works this way:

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

- The fetch `url` must be exactly `"{{secret:NAME}}"`. You can't add a path or query to it, and a URL slot can't be used
  in a header or body.
- The owner types an `https:` URL when they approve the plugin. It must use port 443 and have no user name, password or
  `#` part. IP addresses, names without a dot and `localhost` are refused, and Orcie checks for private addresses at
  approval and again on every request.
- The approval card shows only the host, such as "Sends notices to **hooks.example.com** (from the URL you entered)".
  The host doesn't go in `net`, so leave `net` empty if you need nothing else.
- If the owner later enters a URL on a new host, they must approve the plugin again. A new URL on the same host needs no
  new approval.
- Redirects are not followed. A 3xx answer comes back to your plugin without its `Location` header, so tell the owner
  to enter the final URL. webhook-notify refuses with `webhook_redirected`.

> **Note:** URL slots pass the install checks today, but Orcie sends to them only once
> [#1520](https://github.com/automapal/orcie/pull/1520) is on main.

**Rules for every slot.**
- A slot `name` is capital letters, digits and `_`, starting with a letter, up to 64 characters (`^[A-Z][A-Z0-9_]{0,63}$`).
- A plugin can have up to 16 slots, and up to 4 of them can be URL slots.
- A slot with both `"url": true` and `hosts` is refused, and so is any `url` value other than `true`.
- If the response contains an exact copy of a secret, Orcie replaces it with `[secret]` before your plugin sees it. Only
  exact copies are caught, so never echo a secret back in another form.
- A slot the owner hasn't filled in yet answers `secret_not_set`. Refuse the notice with a short code and let Orcie
  show it.

## What's next

- **Reach a real service.** Add its host to `net` and a slot to `secrets` (see [Ask for a secret](#ask-for-a-secret-optional)),
  then send the notice there with `fetch` in `notify.send`. Use `kv` to store small values between runs.
- **Hand it to an owner.** [Install a plugin](install-plugin.md) shows them the approval card, secrets, updates and
  removing, so you know what they see.
- **Put it in the store.** [Publish a plugin to the store](publish-plugin.md) covers the author key, version rules and the
  pull request to orcie-plugins. [automapal-orcie-fe-2]
- **Read the protocol.** [docs/design/plugin-host.md](../design/plugin-host.md) has every method, limit and error code.

The example can't drift from Orcie without a test failing. `packages/plugin-sdk/test/guide-example.test.ts` checks and signs
the package, and `packages/server/test/notify/1440-guide-hello.test.ts` runs `main.js` against the real plugin host and
sends it a notice.
