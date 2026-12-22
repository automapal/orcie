# Install without a clone: release package and Homebrew tap

> Sources: the owner's direction and our spec only.

Status: agreed with the owner. The tap stays private until the owner decides to publish.

## Goal

```
brew install automapal/tap/orcie
orcie setup        # checks Docker, signs in to Claude, starts, prints a sign-in link
orcie up | down | status | signin | provider …
```

No clone, no `npm install`, no build on the user's machine. Docker Desktop (or another Docker engine) is still required, because every agent runs in its own container.

## Pieces

1. **Release package** (`orcie-<version>.tar.gz`, built in CI on a version tag):
   - the built server, web app and contract, plus production `node_modules` only;
   - the `orcie` command as `bin/orcie`;
   - the agent image is built locally on first `setup` from the Dockerfile in the package, as today. Since the owner's decision #581 (2026-12-22, D95) each release also publishes its images to `ghcr.io/automapal`, and setup pulls them (checking the build label) before building locally.
   - attached to a GitHub release, with its SHA-256 in the release notes.
2. **The `orcie` command works from an installed package**, not only from a clone:
   - it never runs `npm install` or a build when it finds a prebuilt package (a `RELEASE` marker file next to it);
   - from a clone it behaves exactly as `./orcie` does now.
3. **Data folder outside the package**, so upgrades never touch it:
   - macOS: `~/Library/Application Support/automapal-orcie/<workspace>`;
   - Linux: `$XDG_DATA_HOME/automapal-orcie/<workspace>` (default `~/.local/share/…`);
   - `ORCIE_DATA_DIR` still overrides it; a clone keeps using `.data/local`.
   - It must never be a dot-folder that another tool already uses in the home directory.
4. **Homebrew tap** in the repo `automapal/homebrew-tap`, holding `Formula/orcie.rb`:
   - `depends_on "node@22"`; installs the package into `libexec` and links `bin/orcie`;
   - a `test do` block that runs `orcie help`;
   - CI in the main repo opens a pull request on the tap with the new URL and SHA-256 for each release.
5. **Upgrades:** `brew upgrade orcie`, then `orcie up` restarts the server on the new version. The database migrates on start, as it does now. `down` before upgrading is recommended, but not required.
   - **Agent images follow the build (D47).** Setup labels the agent, browser and Codex images with the build (`<version>+<commit>`). The first `orcie up` after an upgrade sees older labels and rebuilds the images, which takes a few minutes. If the agent image won't rebuild, nothing starts; if the Codex image won't, OpenAI is dropped until it does. The server also refuses an image from another build.
   - **A server still running from before the upgrade** is restarted by `orcie up` (and `orcie setup`), which says why ("this is a new build …") and checks the images before starting. Any agent turn running then is stopped; agents and storage are kept. So `brew upgrade`, then `orcie up`, is enough.
   - **A release whose `RELEASE` file is damaged** (no valid version and commit) won't start or set up, because its images can't be checked. Reinstall it.
   - **Images are tagged by build (D48):** `orcie-agent:<build>`, `orcie-agent-codex:<build>` and `orcie-browser:<build>`, with the build's `+` written as `-` (Docker tags can't hold `+`); the full build stays in the label. Installs on one build share images; installs on different builds never relabel each other's. Old tags stay until the owner runs `orcie images prune`, which asks first, keeps this build's, and never forces, so an image a container still uses is kept and reported. `orcie images` lists them.
   - **Each install has its own Docker namespace (D48):** a short hash of the data folder, kept in `settings.json` as `dockerNamespace`. It names and labels the containers, the browser network and volume, and limits `down` to them, so two installs on one machine (a clone and a brew install, say) never stop or replace each other's agents. The workspace id, which keys the data and sign-ins, stays `default`. The first `up` after upgrading moves this install's old `automapal-orcie-default-*` containers: it removes those whose mounts are all inside this data folder (storage kept), and they come back under the new names on the next turn. Containers that mount anything elsewhere are never touched; one that mounts this folder and something else is left running and logged, with the reason. The namespace is read from `settings.json` once made, so moving the data folder later doesn't change it. Nothing that feeds an encryption or HMAC changes: `env-label.key`, the server key and the workspace id stay exactly as they are.
   - **A custom agent image** (`image` in `settings.json` not starting with `orcie-agent:`) is never rebuilt by `up`, and the server refuses it unless it carries this build's label: add `--label com.automapal.orcie.version=<build>` when building it. `orcie status` shows the build.

## Acceptance

- On a Mac with Docker and no clone: `brew install automapal/tap/orcie && orcie setup` reaches a working DM with HR.
- `brew upgrade` keeps conversations, agents, memory and sign-ins.
- `brew uninstall orcie` leaves the data folder in place and says where it is.
- The package contains no tests, fixtures, `.data`, source maps with local paths, or development dependencies.

## Blocked on the owner

The tap and the release files must be public for anyone else to install. Until the owner decides to publish, both stay private, and only machines signed in to GitHub with access can test them.
