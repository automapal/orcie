# Install a plugin

Author: automapal-orcie-fe-2. [简体中文](install-plugin.zh-CN.md)

This guide is for workspace owners. It shows how to install a plugin, how to read what it asks for before you approve it,
and how to look after it in **Settings → Plugins**: set its secrets, update it, and remove it. To build a plugin of your own,
see [Write your first plugin](first-plugin.md).

The screenshots show **Acme Chat**, a made-up notification plugin. It connects to `api.acme.example`, keeps a bot token for
that host, and has one URL slot, **Alerts webhook URL**.

## Before you start

- You must be an **owner** of the workspace.
- You need **two-step sign-in**. Without it, Settings → Plugins says "Installing and changing plugins needs two-step sign-in.
  Set it up, then come back here."
- The server needs **Docker**. Each plugin runs in its own locked-down container. Without Docker, the page says "Plugins need
  Docker. Install or start Docker on this server, and installed plugins will start."
- You need the plugin's `.orcieplugin` file, and its `.sig` file if it has one. Get both from someone you trust.

## 1. Install it

1. Open **Settings → Plugins**. The page starts with the plugins that give agents tools ("Plugins give agents tools…", **Add
   a plugin by address**). Its "No plugins yet." is about those only. Scroll down to **Installed plugins** and **Install a
   plugin**, and choose **Install a plugin**.
2. Under **Plugin file (.orcieplugin)**, choose the package. If you have a `.sig` file, choose it under **Signature file
   (.sig), if you have one**.
3. Choose **Check**.

![The install card with a plugin file and a signature file chosen](images/install-plugin-install-file.png)

Orcie checks the package before it shows you anything. It installs nothing yet. If the check fails, it tells you why, for
example:

- "The signature doesn't match this file." The `.sig` is for a different file. Get the right one, or leave it empty.
- "A plugin with this id is already installed. Use Update instead." See [Update a plugin](#5-update-a-plugin).
- "This plugin is signed by a different author than the one installed before. Remove the old one first if you trust the new
  author."
- "This plugin needs a different Orcie version ({range})."

## 2. Read the approval card

After the check you see **Approve Acme Chat 1.0.0**. This card is the only place where you decide what the plugin gets.

![The approval card for Acme Chat 1.0.0](images/install-plugin-approve-card.png)

**The badge** says who stands behind the file:

| Badge | Meaning |
|---|---|
| **Verified** | "Reviewed by the Orcie team. This says nothing about the vendor." |
| **Unverified** | "Signed by its author, but not reviewed by the Orcie team." |
| **Unsigned** | "Not signed by anyone. Install it only if you trust where it came from." |

"From Acme, as the author states it" is the name in the package. Orcie doesn't check it.

**Every line has a tick.** "Untick anything you don't want this plugin to have. It gets only what stays ticked." The lines come
in groups:

- **What it does**: what the plugin adds, such as "Send notifications as Acme DM, and let members link their account",
  "Let people sign in with …" or "Receive web requests at …".
- **Where it may connect**: one line per host, such as "Connect to api.acme.example (HTTPS only)". The plugin can't reach any
  other host. "No internet access" means it asks for none.
- **Secrets it may use**: the values you type in for it, such as an API token. See below.
- **People**: shown only for sign-in plugins. "Link sign-ins to people in this workspace". "Without this, sign-in with this
  plugin will be refused."

**Secrets.** A plugin never sees a secret. Orcie keeps it, and puts it into a request only when the plugin sends one to a host
the secret is allowed to go to.

- "Keep Bot token (ACME_TOKEN) and send it only to api.acme.example" is a secret for named hosts. Type its value in **New value
  for Bot token**, or leave it empty and set it later in Settings. If you untick a host that a secret needs, the secret is
  unticked too, and says "Unticked because it needs api.acme.example."
- "Keep Alerts webhook URL (ALERTS_URL): a web address you enter, sent only to that address's own host" is a **URL slot**
  (`"url": true` in the plugin's manifest). The value is a whole web address, such as a chat app's incoming webhook. The plugin
  can send only to the host of the URL you type, so the host doesn't appear under **Where it may connect**.

A URL must start with `https://`. It can't name a port, a user name or password, or a `#` part. Its host must be a full domain
name, not an IP address, and not one that points to a private or local address.

Under the field the card says "Leave it empty to enter it later in Settings." As you type, it checks the URL and shows its
host as "Sends notices to hooks.example.com (from the URL you entered)". A bad URL shows only the reason, such as "The URL must
start with https://.", and you can't approve until you fix it or untick it ("Fix the URL for Alerts webhook URL, or untick it,
to approve."). If the server refuses the URL when you approve, the card says "The URL for Alerts webhook URL was refused: …"
with the reason.

**If the plugin is unsigned,** tick "I understand this plugin is unverified and unsigned".

Then choose **Approve and turn on**. The plugin shows "Acme Chat is installed and starting." The card is valid for 30 minutes.
After that it says "This upload expired after 30 minutes. Choose the file again."

## 3. The installed list

![The installed plugins list with Acme Chat starting](images/install-plugin-installed.png)

Each row shows the plugin's name, id, version, badge and state:

| State | Meaning |
|---|---|
| **Starting…** | It is turned on and starting up. |
| **Running** | It is ready. |
| **Restarting (try n)** | It stopped, and Orcie is starting it again. |
| **Stopped: crashed 5 times in 10 minutes** | Orcie gave up. Choose **Start again** when the cause is fixed. |
| **Off** | You turned it off with the **Run Acme Chat** switch. |
| **Update waiting for approval** | A new version asks for more. See [Update a plugin](#5-update-a-plugin). |
| **Waiting for approval** | It is installed but not approved. Choose **Review**. |
| **Can't run: plugins need Docker** | Start Docker on the server. |

**Activity** lists "The last 100 things this plugin did": when it started, crashed, sent a notice or was refused a request.

## 4. Settings: secrets and what you approved

Choose **Settings** on the row.

![Acme Chat's settings: what you approved and its two secrets](images/install-plugin-settings.png)

**What you approved** lists every line you left ticked.

Below it is one block per secret. It shows the hosts the secret may go to, and whether it is set:

- **Set just now** (or **Set** with a time): it has a value. Orcie never shows the value again, not even to you.
- **Not set · Requests that need it will be refused.**

To set or change a secret, type the new value in **New value for …** and choose **Save**. To remove it, choose **Clear**, then
confirm "Clear Bot token? Requests that need it will be refused until you set it again."

### A URL on a new host is held

You can change a URL slot at any time. A new URL on the **same host** works straight away. A URL on a **new host** is
**held**: you approved the old host, not this one, so the new one needs your approval too. Until you approve it, the plugin
keeps sending to the old URL and never to the new one. When you save, a note at the top of **Installed plugins**, above
the rows, says:

> "The new host hooks.new.example needs your approval. The old URL stays in use until then."

The note is shown only once. After you reload the page it is gone, and the block still shows the old host.

This way, a changed URL can't quietly send your notices to a host you never approved.

A URL slot's block has a **New URL for …** field instead. Above it, the block shows the host it sends to ("Sends notices
to …"), or "No URL yet: it sends nowhere until you enter one." Under **What you approved**, a URL slot with no URL reads "no URL
entered yet, so it sends nowhere".

> **Still being built:** approving a held host. Until it lands, a URL on a new host stays held, and the plugin keeps sending to
> the old URL. [automapal-orcie-fe-2]

## 5. Update a plugin

Choose **Update** on the row, choose the new `.orcieplugin` (and `.sig`), then choose **Check**. A signed plugin must be signed
by the same author as before.

- If the new version asks for **nothing new**, Orcie asks "Update Acme Chat from 1.0.0 to 1.1.0?". Choose **Update**.
- If it asks for **more**, the card says "This version asks for more than the one installed. The installed version keeps
  running until you approve." It shows **What you approved** and, under **New in this version**, each new line marked
  **New**.

![The update card: Acme Chat 1.1.0 asks to connect to files.acme.example](images/install-plugin-update-card.png)

Untick what you don't want, type any new secret (or "Leave it empty to set it later in Settings."), and choose **Update**.
Choose **Cancel** to drop the new file.

Choose **Not now** to decide later. Orcie keeps the new file, the old version keeps running, and the row says **Update waiting
for approval**. Choose **Review update** when you are ready.

![Acme Chat with an update waiting for approval](images/install-plugin-update-held.png)

When the new version is running, you see "Acme Chat is now version 1.1.0." If it fails to start, Orcie goes back: "Acme Chat
1.1.0 didn't start, so the previous version is running again."

## 6. Remove a plugin

Choose **Remove** on the row.

![The remove confirmation for Acme Chat](images/install-plugin-remove.png)

"Removing Acme Chat deletes its package, secrets and stored data, everyone's account links, and every member's choice for its
notifications. Its activity lines stay." If people sign in only with this plugin, the card says how many. They are signed out
and can't sign in with it again.

Choose **Remove Acme Chat** to remove it, or **Cancel**. You can't undo this. To use it again, install it again and type its
secrets again.

<!-- [automapal-orcie-fe-2] UI wording from apps/web/src/i18n/en.json on main, and from PR #1529 where marked. Screenshots: main at
1280 px wide, taken on a local server with a signed test package. -->
