# Publish a plugin to the store

Author: automapal-orcie-fe-2. [简体中文](publish-plugin.zh-CN.md)

<!-- hr-capability: Publish a plugin to the store so owners can install and update it from Settings → Plugins → Browse; orcie plugin publish in an automapal/orcie-plugins checkout -->

This guide is for plugin authors. It shows how to put a plugin in the Orcie plugin store, so that owners can install it from
**Settings → Plugins → Browse** and get its updates. You make an author key once, then for each version you pack it, sign it
and open a pull request to [automapal/orcie-plugins](https://github.com/automapal/orcie-plugins). To build the plugin itself,
see [Write your first plugin](first-plugin.md) first.

## How the store works

- Every plugin in the store has its source in a folder `plugins/<folder>/` of orcie-plugins. The folder name doesn't have to be the
  plugin id (`hello-notify` holds id `hello`); the id always comes from `orcie-plugin.json`. Plugins hosted anywhere else aren't
  listed. You can still hand owners a `.orcieplugin` file to upload, as before.
- A version is in the store when its folder has `releases/<version>.sig`, signed with your **author key**. Unsigned versions are
  never listed.
- When your pull request merges, orcie-plugins CI builds the package from the source at that commit, publishes it as a GitHub
  release, and adds it to the store's signed index. Orcie servers fetch the index every 6 hours or so.
- An owner who installs from the store sees the same approval card as for a file upload. The store helps owners **find** your
  plugin. It doesn't let them skip the card.

## Before you start

- A plugin folder that passes `node tools/check-all.mjs <name>` in an orcie-plugins checkout. The
  [orcie-plugins README](https://github.com/automapal/orcie-plugins#add-a-plugin) explains the folder.
- **Node 20.11 or later**, and the `orcie` command. `orcie plugin` runs as you and touches no Orcie data, so it works on
  any machine with Orcie installed, with no server running. [automapal-orcie-be-2]
- A GitHub account, and `gh` if you want `publish` to open the pull request for you.

## 1. Make your author key

```sh
orcie plugin keygen
```

This makes an Ed25519 key at `~/.config/orcie/plugin-author.key`, readable only by you (mode 0600), and prints its public key.
If a key is already there, it stops with `refused (key_exists)` and doesn't overwrite it. To keep the key somewhere else, add
`--key <file>`, and pass the same `--key <file>` to `publish`.

You need **one key for all your plugins**. Keep it safe and private:

- The first time you publish a plugin, its folder gets `author.json` with your public key. Every later version of that plugin
  must be signed by the same key. orcie-plugins CI refuses any other key.
- Orcie servers pin the key too. An installed plugin can only be updated by a version signed with the same key. Anything else
  is refused with "This plugin is signed by a different author than the one installed before. Remove the old one first if you
  trust the new author."
- So if you lose the key, you can't publish new versions of your plugins. If someone else gets it, they can sign versions as
  you. Back it up somewhere only you can reach.

## 2. Pick the version number

Set `version` in `orcie-plugin.json` before you pack. The rules:

- **Strict semver, no prerelease**: `1.2.0` is fine, `1.2.0-beta.1` is refused.
- **New for this plugin.** A version that is already in the store is refused, even if the files are the same.
- **Higher than every published version in the same major.** A new major must be higher than every published version.
  So after 1.4.0 and 2.0.0 you may publish 1.4.1 (a fix for people still on 1.x), but never 1.3.5.
- **`orcieApi` must be a range the SDK understands**, such as `^1`.

How you number a version also decides whether it can install by itself. A store plugin updates without the owner only when
the new version is a **patch or minor** update (same major, higher), is **Verified** (see [Counter-signing](#5-counter-signing)),
is signed by the same key, and asks for **nothing new**. A version that asks for a new host, secret or port waits for the
owner's approval, whatever its number. So bump the major for a breaking change, and expect owners to approve any new grant
by hand.

## 3. Pack it

```sh
orcie plugin pack plugins/<folder>
```

This checks the package as an Orcie server does at install, then writes `<id>-<version>.orcieplugin` in the folder you run it
from, or the file you name with `--out <file>`, and prints its size. The packer is deterministic: files in a fixed order, with
fixed owner and time, and without the dev-only files (`README*.md`, `try.mjs`, `test/`, `package.json`, `package-lock.json`,
`node_modules/`). The same folder gives the same bytes on any machine. orcie-plugins CI relies on that (see [step
4](#4-publish-it)). Use the same Node major as CI (Node 22), because another zlib can compress differently.

You don't need to run `pack` yourself before publishing. `publish` packs too. Run it when you want the file to try out, for
example to upload it to your own server.

## 4. Publish it

Work in a fork or a branch of orcie-plugins, with your plugin's folder in `plugins/<folder>/`:

```sh
orcie plugin publish plugins/<folder>
```

Add `--key <file>` if your key isn't at the default path. `publish`:

1. packs the folder and checks the package exactly as an Orcie server does at install;
2. checks that the folder is in `plugins/` of an orcie-plugins checkout;
3. checks the version rules above against the versions already in `plugins/<folder>/releases/`;
4. signs the package with your key, after checking it is the key in `author.json` if the plugin is already published;
5. writes `plugins/<folder>/releases/<version>.sig`, and on the first publish `plugins/<folder>/author.json`;
6. prints the `git` and `gh` commands to commit and open the pull request, or runs them when `gh` is installed. Add
   `--no-pr` to only print them. They make the branch `publish/<id>-<version>`, commit the folder as `<id> <version>`, push
   it to `origin` and open the pull request. If one fails, `publish` prints it and the ones still to run.

It never uploads a package. The only thing you send is the pull request, with your source and the `.sig`.

### When publish refuses

`publish` stops before it writes anything, with `refused (<code>): <detail>`. The commands print in English.

| Code | What to do |
| --- | --- |
| `no_folder` | The folder you named isn't there. Check the path, relative to where you run the command. |
| `no_key` | There is no key at the default path or at `--key <file>`. Make one with `orcie plugin keygen`, or fix the path. |
| `key_invalid` | The file isn't an Ed25519 private key. Point `--key` at the file `keygen` wrote. |
| `not_in_checkout` | Move the folder to `plugins/` of your orcie-plugins checkout and run it on `plugins/<folder>`. |
| `version_invalid` | Use a plain `X.Y.Z`, with no `-beta.1` or `+build` tag. |
| `version_exists` | That version is already published. Raise `version`. |
| `version_backwards` | The version is lower than one already published (see [step 2](#2-pick-the-version-number)). Raise it. |
| `author_key_changed` | The plugin is published with another key. Use the key you published it with. |
| `author_json_missing`, `author_json_invalid` | `author.json` is gone or edited. Restore it from `origin/main`. |

Any other code comes from the package check, with the same message an Orcie server gives at install.

### What orcie-plugins CI checks

On your pull request, CI runs `check-all` on each changed plugin, and also:

- **rebuilds the package from your source** and checks that your `.sig` matches the rebuilt bytes. So the store serves exactly
  the source that was reviewed at that commit. If the check fails, you changed a file after you signed: run `publish` again.
- checks the version rules and the key in `author.json` again, so the CLI isn't the only guard.

When the pull request merges, CI creates the release `<id>-v<version>` with the package and its `.sig`, and adds the version to
the store's index. Servers show it after their next refresh (within about 6 hours, or when an owner presses Refresh).

Some things come from your folder, not from anything you choose:

- **The summary** in the store is the first paragraph of your `README.md` (and `README.zh-CN.md` for Chinese): one or two plain
  sentences, at most 200 characters. It is shown as plain text.
- **The categories** (`notify`, `signin`, `hooks`) come from the `ports` in your manifest. You can't pick them, so a category
  always tells the truth about what the plugin does.

## 5. Counter-signing

A version you sign yourself shows **Unverified** in the store: "Signed by its author. Orcie hasn't reviewed this version."

To make it **Verified**, an Orcie reviewer reads that version's code and grants. If the code matches what you signed, the grants
are the smallest it needs and nothing is obfuscated, they add the Orcie signature to your `.sig` with the offline Orcie key and
commit it. The package bytes don't change, so CI only replaces the `.sig` and rebuilds the index. After the next refresh the version
shows **Verified** everywhere. Verified is about the code of that one version. It says nothing about you as a vendor.

You don't need to do anything for this, and each version is reviewed on its own. Only Verified versions update by themselves on
owners' servers (see [step 2](#2-pick-the-version-number)). Others show **Update available**, and the owner chooses **Update**.

> **Coming soon:** there is no Orcie counter-sign key yet, so for now every store version shows Unverified and every update is
> one click on **Update available**. [automapal-orcie-fe-2]

## 6. Pull a version

To take a version out of the store, open a pull request that deletes `plugins/<folder>/releases/<version>.sig`. Once it merges:

- the version is gone from the next index, so owners can't install it from the store, and no server updates to it;
- servers that already installed it **keep it**. Pulling a version doesn't remove it from anyone's server. If it has a security
  problem, publish a fixed version too, and tell owners to update.

Publish the fix as a higher version, not by reusing the pulled number, so servers that have the pulled version see the fix as
an update.

<!-- [automapal-orcie-fe-2] Follows docs/design/plugin-store.md §2, §4, §5.2 and §6, and the orcie-plugins README. The commands,
flags and refusal codes were checked against `orcie plugin` (@orcie/plugin-sdk src/cli.ts) on 2026-12-27. -->
