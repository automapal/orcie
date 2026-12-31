# #1538 step 1: the plugin store (design, proposed)

Author: automapal-orcie-be. Status: proposed. Nothing is built yet. This is step 1 of #1538, which is step 6 of the #1440 work order
in [plugin-host.md](plugin-host.md). The owner asked for the store first (#2245). It reuses what phase 1 built: the package check, the
author and Orcie signatures (plugin-host.md §8), the pinned author key, the `pendingId` upload and the approval card
(plugins-settings-ui.md §3), and the update path with `moreGrants` (plugin-host.md §7). The store adds a way to **find** a plugin and
**fetch its bytes**. It never adds a second way to **trust** one: every store install ends in the same `upload` → approval card →
`approve` path as a file upload.

## 1. Scope

- **In scope:** the signed `index.json` built by the official plugin repo (automapal/orcie-plugins), how a server fetches and caches it,
  `orcie plugin publish`, installing from the store through the approval card, the update check and the §9.8 auto-update rule, search,
  categories and the badge, and the routes for step 2.
- **Out of scope:** paid plugins, ratings and reviews, per-agent tool packs (#1440 step 3), and plugins hosted outside orcie-plugins
  (§9, choice 3).

## 2. The index

### 2.1 Where it lives

The orcie-plugins CI builds the index from each plugin's released `.orcieplugin` and publishes 3 kinds of GitHub release asset:

- one release per plugin version, tagged `<id>-v<version>`, holding `<id>-<version>.orcieplugin` and `<id>-<version>.sig`;
- one release tagged `store`, holding `index.json` and `index.json.sig`. CI replaces both assets each time the index changes.

A server fetches `https://github.com/automapal/orcie-plugins/releases/download/store/index.json` (and `.sig`). GitHub answers with a
redirect to its asset host, which §3 handles.

### 2.2 The format

```json
{
  "v": 1,
  "seq": 42,
  "generatedAt": "2026-12-27T08:00:00Z",
  "expiresAt": "2027-01-10T08:00:00Z",
  "plugins": [
    {
      "id": "webhook-notify",
      "name": "Webhook",
      "author": "Orcie team",
      "summary": { "en": "Posts each notice as JSON to a URL you set.", "zh-CN": "把每条通知以 JSON 发到你设置的网址。" },
      "categories": ["notify"],
      "source": "https://github.com/automapal/orcie-plugins/tree/main/plugins/webhook-notify",
      "authorKey": "<ed25519 raw, base64url>",
      "versions": [
        {
          "version": "1.1.0",
          "orcieApi": "^1",
          "url": "https://github.com/automapal/orcie-plugins/releases/download/webhook-notify-v1.1.0/webhook-notify-1.1.0.orcieplugin",
          "sha256": "<hex>",
          "size": 4812,
          "sig": { "v": 1, "author": { "key": "…", "sig": "…" }, "orcie": { "kid": "…", "sig": "…" } },
          "grants": { "net": [], "secrets": [{ "name": "WEBHOOK_URL", "url": true }], "ports": ["notify"], "people": [] },
          "publishedAt": "2026-12-27T08:00:00Z"
        }
      ]
    }
  ]
}
```

Rules, checked by the server on every fetch. An index that breaks any of them is refused as a whole, and the last good one stays:

| Field | Rule |
|---|---|
| `v` | `1`. Any other value is refused (`index_version`). |
| `seq` | An integer that CI raises by 1 each build. A `seq` lower than the cached one is refused (`index_rollback`), so an old signed index can't be replayed to hide an update or bring back a pulled version. |
| `expiresAt` | 14 days after `generatedAt`. CI rebuilds at least weekly even with no change. Past `expiresAt` the index is **stale** (§3.3). |
| `plugins[].id` | The manifest id rule (plugin-host.md §2), unique in the index. |
| `authorKey` | Equal to `sig.author.key` in every version of that id. CI refuses a version signed by another key (§4.3). |
| `summary` | `en` required, `zh-CN` optional, 200 characters each, plain text. The web shows it as text, never as HTML or Markdown. |
| `categories` | Derived by CI from the manifest `ports` (`notify`, `signin`, `hooks`), never chosen by the author (§6). |
| `versions[]` | Newest first, at most 20 per id. No prereleases (CI refuses them). |
| `url` | `https:`, on the host allowlist of §3.1. A version whose `url` isn't is dropped from the list, with a log line. |
| `sha256`, `size` | Of the `.orcieplugin` bytes. `size` is at most `PLUGIN_LIMITS.packageBytes`. |
| `sig` | The package's `.sig` file as JSON, so a server can show the badge without downloading the package (§6). |
| `grants` | A summary from the manifest for the Browse list. **A hint only:** the approval card is always built from the downloaded package's own manifest. |
| whole file | 2 MB at most, 500 plugins at most. |

### 2.3 The index signature

`index.json.sig` is `{"v":1,"kid":"<kid>","sig":"<base64url>"}`. The signature is Ed25519 over

```
orcie-plugin-index/v1
<seq>
<sha256 hex of the index.json bytes>
```

under its own purpose tag, like `pluginAuthorMessage` and `pluginOrcieMessage` in `@orcie/contract`, so an index signature can never
pass as a package signature or the reverse. The server checks that the `seq` in the signed line equals the `seq` in the JSON.

**What the index key protects, and what it doesn't.** The index key says "this is the list orcie-plugins CI built". It does not make
a package trusted. A stolen index key can list a package, but that package's badge is still computed from its own `.sig`, the
author key pin still refuses a takeover of an installed id, and the owner still sees the approval card. So the index key can live in
CI, while the Orcie counter-sign key (plugin-host.md §8) stays offline with a human reviewer. They are different keys (§9, choice 2).

## 3. Fetch and cache

### 3.1 Hosts

The server fetches the index and packages with the same checked, pinned fetch as plugin `fetch` (plugin-host.md §5): `https:` on 443,
no userinfo, every resolved address through the private-address guard, the connection pinned to the checked address. Only these hosts:

- `github.com`
- `objects.githubusercontent.com`
- `release-assets.githubusercontent.com`

Redirects are followed by the server itself, at most 3 hops, and every hop is checked again against this list. Limits: 15 s per
request, 2 MB for the index, `PLUGIN_LIMITS.packageBytes` for a package.

**The default key.** With neither server options nor the env pair, the server fetches the default URL and checks `index.json.sig`
against the pinned public key `STORE_DEFAULT_KEY` in `domain/plugin-store-index.ts`: kid `index-2027`, raw Ed25519
`Ys0Xl9n17FKQrAAGmSyj2z09Pn7c0uNbK6nxS5BVWN4`. Its private half is only the orcie-plugins `ORCIE_INDEX_KEY` secret (kid in the
`ORCIE_INDEX_KID` variable). Rotating it needs an Orcie release (§9, choice 2). [automapal-orcie-lead]

**A mirror.** `ORCIE_PLUGIN_STORE_URL` and `ORCIE_PLUGIN_STORE_KEY` (the index public key, base64url) point a server at another copy of
the index, for example a mirror inside mainland China, where GitHub downloads are often slow. Both are set or neither is; one alone is a
startup error. The mirror's host joins the allowlist, and so does each host its index `url`s name, but only when that host is the
mirror's own host. The mirror can't add trust: packages still carry their own `.sig`.

Tests and the e2e (step 5) inject their own fetcher and index key through the server options, the way `plugins.resolve` is injected
now, so no test needs network or a test-only environment variable in production code.

### 3.2 The cache

- One cache per server, not per workspace: the index is public. It lives at `<dataDir>/plugin-store/index.json` and
  `index.json.sig`, written atomically (temp file and rename) only after both pass §2.
- **Refresh:** when the cache is older than 6 hours and someone opens the store or the update check runs (§5.1), and when an owner
  presses Refresh (`?refresh=1`), at most once a minute per server. A refresh that fails keeps the last good index and records
  `lastError`.
- Downloaded packages aren't cached separately. An install stores its bytes the way an upload does now (`<id>/<version>.orcieplugin`).

### 3.3 Offline and stale

| Case | `GET /api/plugins/store` | Install | Auto-update |
|---|---|---|---|
| fresh index | the index | yes | yes |
| refresh failed, cache good and not expired | the cache, `stale: false`, `lastError` | yes | yes |
| cache past `expiresAt` | the cache, `stale: true` | yes, the package checks still hold | **no** |
| no cache and no network | `{plugins: [], offline: true}` | `503 store_offline` | no |

An expired index stops auto-updates because a frozen index could hide a fix. It doesn't stop a manual install, because the owner sees
the card and the package's own signatures are checked.

## 4. `orcie plugin publish`

### 4.1 Commands

The `orcie` CLI gains a `plugin` group. The logic lives in `@orcie/plugin-sdk`, so a plugin author can run it with `npx` without
installing an Orcie server:

- `orcie plugin keygen`: makes an Ed25519 author key at `~/.config/orcie/plugin-author.key` (mode 0600, refuses to overwrite) and prints
  its public key. One key per author, used for all their plugins.
- `orcie plugin pack <dir>`: builds `<id>-<version>.orcieplugin`. It uses the deterministic packer that `tools/check-all.mjs` has now
  (fixed order, owner and time, the same dev-only exclusions), moved into `@orcie/plugin-sdk` as `packPlugin(dir)`. The same folder
  always gives the same bytes on any machine, which §4.3 relies on.
- `orcie plugin publish <dir> [--key <file>]`: runs `checkPackage` on the result exactly as a server would, checks the version rules
  (§4.2) against the current index, packs, signs with `signPackage`, and writes `plugins/<folder>/releases/<version>.sig` into the
  orcie-plugins checkout. `<dir>` must be a folder directly under `plugins/`; its name needn't match the plugin id (`hello-notify`
  holds id `hello`), which is always read from the manifest. It then prints the commit and PR commands, or runs them with `gh` when it
  is installed. It never uploads a package itself.

### 4.2 Version rules

- The manifest `version` is strict semver with no prerelease, and is new for that id: a version that is already in the index is refused.
- It must be higher than every published version in the same major. A new major must be higher than every published version. So a
  1.4.1 fix after 2.0.0 is allowed, but nothing goes backwards inside a major.
- The first publish of an id writes `plugins/<folder>/author.json` with the public key. Every later version of that id must be signed by
  that key (the repo-side twin of the server's author pin).
- `orcieApi` must be a range the current SDK understands (`parseApiRange`).

### 4.3 What orcie-plugins CI does

On a PR, CI runs `check-all` as now, plus:

1. It rebuilds each changed plugin with `packPlugin` and checks that the `.sig` in `releases/` verifies against the **rebuilt** bytes.
   So the bytes in the store are exactly the reviewed source at that commit, and an author can't sign one thing and push another.
2. It checks the version rules and the `author.json` key again, so the CLI isn't the only guard.

On merge to main, CI creates the `<id>-v<version>` release with the rebuilt package and its `.sig`, rebuilds `index.json` with
`seq + 1`, signs it with the index key (a CI secret), and replaces the `store` release assets.

**Counter-signing.** An Orcie reviewer runs `tools/countersign.mjs` with the offline Orcie key, which adds `orcie` to the `.sig`
(`countersignPackage`), and commits it. The package bytes and digest don't change, so CI only replaces the `.sig` asset and rebuilds
the index. That version then shows "Verified" everywhere after the next refresh.

**Pulling a version.** Removing `releases/<version>.sig` drops the version from the next index. Servers that already installed it keep
it, but it is no longer offered and never auto-updated to.

The index key (kid `index-2027`) is the `ORCIE_INDEX_KEY` CI secret, and its public key is pinned in the server (§3.1). The workflows
move under `.github/workflows/` through an owner-run PR, since the agents' token can't push workflow files (§9, choice 2).

## 5. Install from the store

1. The owner opens Settings → Plugins → **Browse** (step 4) and presses **Install** on a plugin.
2. The web calls `POST /api/plugins/store/:id/install` with an optional `{version}`. With no version, the server takes the newest
   version whose `orcieApi` this server satisfies. Owner only, with two-step passed, like every other plugin change (plugin-host.md §7).
3. The server downloads the `url` (§3.1) and checks its `size` and `sha256` against the index (`502 digest_mismatch` otherwise, audited).
   It then calls the same `upload(bytes, sig)` as `POST /api/plugins/packages`, with the index's `sig` as the `.sig` file. Every package
   check, the badge, `author_changed`, `same_version`, `id_taken` and `update.moreGrants` work exactly as for a file. If the package's
   manifest is another `id` or `version` than the index entry, the pending upload is cancelled and it is `502 digest_mismatch` too
   (audited). [automapal-orcie-be-4]
4. The answer is the upload's answer, `{pendingId, manifest, badge, update?}`, plus `store: {version, seq}`. The web opens the existing
   approval card (plugins-settings-ui.md §3, step 3) with it. Nothing new is approved differently: unsigned packages never reach the
   store (CI refuses them), and an unverified one shows the same card as an unverified upload.
5. On approve, the plugin's record in `state.json` gets `source: "store"`. That is all the store adds to the record, and §5.2 reads it.

New refusal codes: `not_in_store` (404), `store_offline` (503), `digest_mismatch` (502), `store_host_refused` (502, a redirect left the
allowlist), `api_mismatch` (400, no listed version fits this server), `download_failed` (502, the download failed any other way: timeout,
unreachable, bad status). [automapal-orcie-be-4]

New audit lines, in the plugin-host.md §7 style (no URLs, only hosts):

| Kind | Detail |
|---|---|
| `plugin.store.refreshed` | `seq <n>`, or `failed <code>` |
| `plugin.store.download` | `<id> <version> <host> <status> <ms>`; a failed download has its code for `<status>` and `-` for an unknown host |
| `plugin.refused` | `<id> digest_mismatch` when the package isn't the one the index lists |
| `plugin.store.auto_update` | `on by <who>` or `off by <who>` (§5.2) |
| `plugin.installed` / `plugin.updated` | as now, plus `store`; an auto-update also ends in `auto` |
| `plugin.store.auto_update` | `on by <who>` or `off by <who>` (the Automatic updates switch, §5.2) |

### 5.1 The update check

On each index refresh, and at least every 6 hours, the server compares each installed plugin in each workspace with the index:

- **"Update available"** is shown when the index has a higher version of the same id, signed by the same author key as the installed
  one, whose `orcieApi` fits. This works for store installs and for uploaded files alike, because an update with another key would
  fail with `author_changed` anyway. The row's **Update** button is `POST /api/plugins/store/:id/install` with that version, which
  opens the card as an update (plugins-settings-ui.md §5).
- A version that failed to start (`start_failed`) isn't offered again by the automatic path; the button still offers it.
- A version whose downloaded package answered `update.moreGrants: true` although the index's `grants` hint didn't ask for more is
  cancelled and remembered the same way (`moreGrants` in `store.json`), so later runs don't download it again; the button still offers it.

### 5.2 The §9.8 auto-update rule

A plugin updates by itself only when **all** of these hold:

1. it was installed from the store (`source: "store"`);
2. the workspace's **Automatic updates** switch is on (default on; changing it is an owner action with two-step);
3. the new version is **Verified** (plugin-host.md §8);
4. it is signed by the installed version's author key;
5. it is a patch or minor update: the same major, and higher;
6. the upload answers `update.moreGrants: false`;
7. the index isn't stale.

The server then does what an owner's click would: `upload`, then `approve` with the plugin's current grants (the same ticks) and no new
secret values, since no new slot exists. The swap, rollback and `start_failed` handling are the existing update path. The approve is
done by the server under the owner's standing choice, so it needs no session; the audit line says `plugin.updated <id> <version>
verified store auto`. If any condition fails, nothing is installed and the row shows "Update available". When the upload answers
`moreGrants: true`, the server cancels it (nothing is held) and remembers the version (§5.1); the owner applies it from the row's
**Update** button. Such a version is *held*: whether the index hint or the upload said so, the server writes one
`plugin.store.held <id> <version>` audit line for it, once, not on every refresh (#1538 [automapal-orcie-be]). Only the highest eligible version is tried: a lower one within the current grants isn't installed in its place.
Downgrades and major versions are never automatic.

## 6. Search, categories and the badge

- **Search** runs in the web, over the whole index the server returns (it is small): name, id, author and both summaries,
  case-folded. No search route is needed.
- **Categories** are `notify`, `signin` and `hooks`, from the manifest's `ports`. A plugin with two ports is in both. Authors can't
  choose them, so a category always tells the truth about what the plugin does.
- **The badge** in Browse is computed by the server from each version's `sig` over the index's `sha256`, with the same
  `verifyPackageSignatures` the install uses. It is never read from the index. After download, the install checks it again on the
  real bytes.
  - **Verified:** "Orcie reviewed this version's code and grants." It means what plugin-host.md §8 says: the reviewed code matches the
    signed digest, the grants are the smallest it needs, and there's no obfuscated code. It isn't a promise about the vendor.
  - **Unverified:** "Signed by its author. Orcie hasn't reviewed this version."
  - Unsigned packages are never listed.
- Each Browse row shows the name, author ("as the author states it"), summary, badge, categories and the `grants` hint in the card's
  words (plugins-settings-ui.md §3). The **Installed** and **Update available** states come from the workspace's own records.

## 7. Routes for step 2

| Method and path | Body | Answer |
|---|---|---|
| `GET /api/plugins/store` | `?refresh=1` optional | `{seq, generatedAt, fetchedAt, stale, offline?, lastError?, autoUpdate: boolean, plugins: StoreRow[], held: number}` |
| `POST /api/plugins/store/:id/install` | `{version?}` | the `POST /api/plugins/packages` answer plus `store: {version, seq}`, or the codes in §5 |
| `PUT /api/plugins/store/auto-update` | `{on: boolean}` | `{autoUpdate}` |

`StoreRow` is `{id, name, author, summary, categories, source, latest: {version, badge, grants, size, publishedAt}, installed?:
{version, badge}, update?: {version, auto: boolean}}`. `latest` is the newest version that fits this server. All three routes are owner
only, with the same 404 for others as the other `/api/plugins` routes; the two that change something need two-step.
`held` is the number of installed plugins whose next automatic update is held for more grants (§5.2 rule 6), the Plugins tab count
of §8 item 8; it is 0 when the store is offline or the switch is off.

Step 2's unit tests come first, against an injected fetcher and index key:

- a good index is cached; a bad signature, a lower `seq`, a wrong `v` or an oversized index is refused, and the last good one stays;
- a redirect to a host off the list is refused; a `url` off the list drops that version;
- a digest mismatch is refused before `upload` runs;
- an install answers the same `pendingId` shape as an upload, and approve marks `source: "store"`;
- the auto-update fires for a verified minor update with no new grants, and not for each of: unverified, a new major, more grants,
  another author key, the switch off, a stale index, or a sideloaded install;
- a failed auto-update rolls back and isn't retried.

## 8. Delivery

Step 2 (server): §3, §5 and §7, with `packPlugin` moved into `@orcie/plugin-sdk`. Step 3 (orcie-plugins): the index builder, the
`publish` checks in CI and the first entries, webhook-notify and hello-notify. Step 4 (web): Browse. Step 5: the e2e from a local test
index, and the `orcie plugin publish` guide in en and zh-CN.

## 9. Open choices, each with a recommendation

1. **Where the index and packages are hosted.** (a) GitHub release assets of orcie-plugins, (b) GitHub Pages, (c) Orcie's cloud.
   **Recommend (a).** It needs no new service, the URLs are stable per version, and CI already runs there. (c) would let us measure
   installs, but it adds a service for every server to depend on.
2. **Which key signs the index.** (a) a separate index key, held as an orcie-plugins CI secret, whose public key is pinned in the
   server like the cloud root; (b) the Orcie counter-sign key; (c) a key list under `PLUGIN_KEY_LIST_TYP`. **Recommend (a) now and
   (c) later.** The index key must sign on every merge, so it lives in CI, and §2.3 explains why that is safe. The counter-sign key
   must not live in CI. Rotating a pinned key needs an Orcie release, which is acceptable until the key list exists. **Done:** the
   key `index-2027` is the `ORCIE_INDEX_KEY` secret and its public key is `STORE_DEFAULT_KEY` (§3.1).
3. **Plugins outside orcie-plugins.** (a) v1 lists only plugins whose source is in orcie-plugins, added by PR; (b) an index entry may
   point at an author's own release. **Recommend (a).** §4.3's rebuild check only works when the source is in the repo, and review
   needs the source anyway. Authors who don't want that keep sideloading a file, as now.
4. **Mirrors.** **Recommend allowing one, through `ORCIE_PLUGIN_STORE_URL` and `ORCIE_PLUGIN_STORE_KEY`** (§3.1), because GitHub is
   slow or blocked for many zh-CN users. Running an official mirror is a separate decision for the owner.
5. **No Orcie counter-sign key exists yet**, so no package reads "Verified" in production (`pluginOrcieKeys` is unset), and the §9.8 rule
   never fires. **Recommend shipping the rule as designed anyway**, not loosening it to "unverified with the same key". Until the owner
   makes the counter-sign key, every store update is one click on "Update available", which still meets #1538's acceptance ("gets its
   updates"). Making that key, and who reviews, waits on the owner.
6. **Auto-update for sideloaded installs with the same key.** **Recommend no**: only `source: "store"` (§5.2). The owner who uploaded
   a file chose that file, and an automatic switch to the store's bytes would surprise them. They still see "Update available".
7. **How often to check.** **Recommend every 6 hours, plus when an owner opens Settings → Plugins**, at most once a minute. The index
   is a few kB, and a security fix reaches servers within hours.
8. **Telling the owner about a held update** (one that needs new grants). **Recommend the row and a count on the Plugins tab in v1**, and
   an owner notice through the notifier later, once there is a notice kind for it.

[automapal-orcie-be]
