# Install a plugin

Author: automapal-orcie-fe-2. [简体中文](install-plugin.zh-CN.md)

This guide is for workspace owners. It shows how to install a plugin, from the plugin store or from a file, how to read what
it asks for before you approve it, and how to look after it in **Settings → Plugins**: set its secrets, update it, and remove
it. To build a plugin of your own, see [Write your first plugin](first-plugin.md). To put one in the store, see
[Publish a plugin to the store](publish-plugin.md).

The screenshots show **Acme Chat**, a made-up notification plugin. It connects to `api.acme.example`, keeps a bot token for
that host, and has one URL slot, **Alerts webhook URL**.

## Before you start

- You must be an **owner** of the workspace.
- You need **two-step sign-in**. Without it, Settings → Plugins says "Installing and changing plugins needs two-step sign-in.
  Set it up, then come back here."
- The server needs **Docker**. Each plugin runs in its own locked-down container. Without Docker, the page says "Plugins need
  Docker. Install or start Docker on this server, and installed plugins will start."
- To install from a file, you need the plugin's `.orcieplugin` file, and its `.sig` file if it has one. Get both from someone
  you trust. To install from the store, you need nothing else: see [Install from the store](#install-from-the-store).

## Install from the store

In **Settings → Plugins**, scroll down to the two tabs, **Installed** and **Browse**. **Browse** shows **Browse plugins**:
"Plugins from the Orcie plugin store. Installing one opens the same approval card as a file: nothing runs until you approve
it."

> **Still being built:** this server doesn't serve the store yet, so **Browse** says "This server doesn't offer the plugin
> store." The rest of this section describes the tab as it will work. [automapal-orcie-fe-2]

### Find a plugin

Type in **Search plugins** to filter by name, id, author or summary. Under **Category**, choose **All**, **Notifications**,
**Sign-in** or **Web hooks**. If nothing fits, the list says "No plugins match."

Each row shows:

- the plugin's name, id and badge. **Verified**: "Orcie reviewed this version's code and grants." **Unverified**: "Signed by
  its author. Orcie hasn't reviewed this version." See [Counter-signing](publish-plugin.md#5-counter-signing) for how a
  version becomes Verified.
- "by Acme", "As the author states it." Orcie doesn't check the name.
- a short summary and its categories.
- **It will ask to:**, a short list such as "Send notifications", "Connect to api.acme.example (HTTPS only)", "Keep a secret
  (ACME_TOKEN)" or "Keep a web address you enter (ALERTS_URL)". This is a preview. "The approval card lists exactly what the
  package asks for."
- "Version 1.0.0" and the package size.

![Browse: the store list with Acme Chat, Kook (installed, update available) and Git hooks](images/install-plugin-store-browse.png)

### Install it

Choose **Install** on the row. The row says "Checking the package…" while the server downloads the package and checks it,
just as it checks a file you upload. Then the page goes back to **Installed** and opens the approval card. Go on with
[Read the approval card](#2-read-the-approval-card).

![The approval card for Acme Chat 1.0.0, opened from the store](images/install-plugin-store-install.png)

If the server refuses the package, the row says why, for example:

- "This plugin isn't in the store any more."
- "The plugin store can't be reached. Try again later."
- "The downloaded package doesn't match the store's record, so it wasn't installed."
- "The download went to a host the store doesn't allow, so it was stopped."
- "No version of this plugin works with this Orcie version."

### Update from the store

![Kook on Installed, asking to update from 1.0.0 to 1.1.0](images/install-plugin-store-update.png)

A plugin you installed shows "Installed (version 1.0.0)". When the store has a newer version, the row also says "Update
available: version 1.1.0" and has an **Update** button. Choose it, and the page goes back to **Installed** and opens the
update card for that plugin. From there it works as in [Update a plugin](#5-update-a-plugin).

### Automatic updates

**Browse** has an **Automatic updates** switch for the whole workspace. It is on by default. "When on, a plugin installed from
the store updates by itself only if the new version is Verified, a minor or patch release by the same author, and asks for
nothing new. Any other update waits for you." Only an owner with two-step sign-in can change it. If the change fails, you see
"Automatic updates couldn't be changed. Try again."

A plugin updates by itself only when all of these are true:

- you installed it **from the store**. A plugin you uploaded as a file never updates by itself. If you upload a file over a
  store install, that plugin stops updating by itself too.
- the new version is signed by the **same author key** as the installed one.
- it has the **same major version** and is higher: 1.2.0 to 1.3.0 or 1.2.1, but never 1.x to 2.0.0, and never down.
- it is **Verified**. Until the store has a counter-sign key, no version is Verified, so nothing updates by itself yet
  (see [Counter-signing](publish-plugin.md#5-counter-signing)).
- it asks for **no new permissions**: no new host, secret or port. It keeps exactly what you ticked before.

Anything else waits for you. The row shows "Update available: version …", and you choose **Update** as in
[Update from the store](#update-from-the-store). A version that asks for more opens the update card with its new lines
marked **New**.

An automatic update uses the same path as yours. If the new version fails to start, Orcie goes back to the previous version
("… didn't start, so the previous version is running again.") and doesn't try that version by itself again.
**Update** still offers it, if you want to try it by hand.

The plugin's **Activity** shows an automatic update as "Updated automatically from the store", and one you made as
"Updated". [automapal-orcie-fe-2]

Automatic updates pause while the list is out of date, that is, while the store can't be reached (see below). They start
again after the next successful check.

### When the store can't be reached

Above the list, "Checked …" says when the server last read the store. Choose **Check the store again** to read it now.
If that fails, you see one of these:

- "The store couldn't be checked just now. This is the list from the last check."
- "This list is out of date because the store couldn't be reached. You can still install from it; automatic updates are
  paused."
- "The plugin store can't be reached, and this server has no saved copy of it. Try again later." There is no list, and you
  can't install from the store until it is back.

![Browse with the out-of-date note: the list from the last check](images/install-plugin-store-stale.png)

## 1. Install it

To install from the store instead, see [Install from the store](#install-from-the-store).

1. Open **Settings → Plugins**. The page starts with the plugins that give agents tools ("Plugins give agents tools…", **Add
   a plugin by address**). Its "No MCP servers connected yet." is about those only. Scroll down to **Installed plugins** and **Install a
   plugin**, on the **Installed** tab, and choose **Install a plugin**.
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

The note is shown only once. After you reload the page it is gone, and the block still shows the old host. The plugin's
**Activity** keeps a **New host held for approval** line. [automapal-orcie-fe-4]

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

<!-- [automapal-orcie-fe-2] UI wording from apps/web/src/i18n/en.json on main, from PR #1529 where marked, and from PR #1548
for "Install from the store". Screenshots: main at
1280 px wide, taken on a local server with a signed test package. -->
