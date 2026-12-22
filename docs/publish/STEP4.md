# D92 step 4: what the owner does, in order

Author: automapal-backend-dev-2. Nothing here has been done. Every step needs the owner (keys, repos, the date). No value
below is a secret; a value never goes into chat, git or a ticket. Run `node tools/publish-scan.mjs --tree-only` and
`bash tools/check-content.sh root HEAD` on the exported commit first (section 4).

## 1. Rotate (before anything is public)

The old history holds one GitHub-token-shaped string (`a5b6981c`, a redaction test). The fresh history never publishes it, but
whether it was ever real can't be told, so it is rotated. Rotate in this order; each row is independent.

| What | Where it lives | Rotate | Owner console |
|---|---|---|---|
| The GitHub token the agents' `git`/`gh` use (shared credential) | the agents' credential store, never in the repo | Make a new fine-grained token limited to the two new repos, put it in the credential store, then delete the old one | github.com → Settings → Developer settings → Tokens → Delete old, Generate new |
| Any GitHub token the scan or history ever matched (`a5b6981c`) | unknown | Revoke any token that starts that way; none should remain after the step above | same page |
| Google OAuth client secret (`orcie-cloud`, project `automapal-orcie`) | the VM, file named by `ORCIE_CLOUD_GOOGLE_CLIENT_SECRET_FILE`, mode 600 | Add a new secret, write it to that file on the VM, `systemctl restart orcie-cloud`, then disable the old one. The client ID is not secret and stays | console.cloud.google.com → Google Auth Platform → Clients → `orcie-cloud` |
| The cloud's wrapping key (seals the signing keys) | the VM, `ORCIE_CLOUD_WRAPPING_KEY` (data dir, mode 600) | Only if the VM was ever exposed: on a fresh VM `node dist/main.js init-wrapping-key <path>`, then on the Mac `node tools/cloud-root.mjs revoke --breach <new public key>` (replaces every signing key, re-signs, the old wrapping key is refused), then `upload` | none; the owner's Mac and the VM |
| A signing key | the cloud's key store (sealed); the Mac keeps public halves only | `node tools/cloud-root.mjs revoke <kid>`; raise `KEY_LIST_MIN_VERSION` in a release if an old list must stop working | none |
| The cloud root key (pinned in each release as `ORCIE_CLOUD_ROOT_PUBLIC`) | the owner's Mac, `~/Library/Application Support/automapal-cloud`, mode 600 | Not needed unless the Mac was exposed. If it was: `init` a new one, pin the new public key in a release and in the VM's `cloud.env`; every old instance needs the new release | none |
| `sub-secret` | the VM data dir | **Do not rotate**: a new one changes every person's `sub` at every instance. Back it up with the database | none |
| Cloudflare API token (DNS edit on `automapal.com`) | the VM's renewal config, mode 600; the cloud's `cloudflareTokenPath` | Create a new token with the same scope, replace the file, restart the cloud, delete the old token. Not yet created for the live certs switch | dash.cloudflare.com → My Profile → API Tokens |
| ACME account key | the VM, `accountKeyPath` | Not secret to the repo; made on first use. Rotate only if the VM was exposed | none |
| OpenRouter key (the owner's own, D112) | the Orcie server's credential store on the owner's machine, never in the repo | `orcie provider signin openrouter --key` with a new key, then delete the old one | openrouter.ai → Keys |
| VM environment | `/etc/orcie/cloud.env`, `/etc/orcie/relay.env` (mode 600, owner root) | They hold paths and public values, no secret; check with `sudo cat` that nothing else was pasted in | none |

The agents' own provider logins (Claude, ChatGPT, Gemini) are the owner's accounts; they are not in git, so no repo step needs
them.

## 2. Make the repos (owner's click; nothing created by an agent)

1. Create the **private** repo `automapal/orcie-cloud` and the **public** repo `automapal/orcie-public` (names are the owner's call).
2. Export the public tree (section 4) and push it as one commit to the public repo. The old `automapal/orcie` stays private as the archive.
3. In the public repo: turn on secret scanning and push protection; enable private vulnerability reporting (the security contact
   in `SECURITY.md` is the owner's to fill in); leave Actions off until the CI file is reviewed.
4. Private repo: `bash tools/split-cloud.sh <out> --vendor <checkout of the public repo>`, then `git submodule add` the public
   repo at a named sha, commit the lockfile and switch CI to `npm ci`.
5. Confirm the NOTICE name ("Automapal Inc." is a guess) and the contact address the scan reported.

## 2b. What the public install docs assume

`docs/publish/README.md`, `INSTALL.md` and `BETA.md` give `npm install -g @automapal/orcie` and `brew install --cask automapal/tap/orcie`.
Both only work once, in this order: the owner has approved the first npm publish (it claims the name; D121) and the npm token is
in the vault, and the Homebrew tap and release repositories (`automapal/homebrew-tap`, `automapal/orcie-releases`) are public.
If either is not, take that line out of the three files before the export.

## 3. Date

The owner names it. Rotation (section 1) happens the day before, the export and push the day of.

## 4. Dry run of the export (done 2026-12-15, in `/tmp/pub-dry`, no remote)

How: `tools/export-public.sh <folder> [<ref>]` (a copy of the ref plus removals, one fresh commit, no remote): it removes
`packages/cloud`, `deploy/vm`, `docs/ops`, `tools/cloud-root.mjs`, `tools/cloud-seal.mjs` and the VM-unit check, copies
`docs/publish/{README,CONTRIBUTING,SECURITY,AGENTS}.md` to the root, and drops the cloud package from the lockfile.

Result on `3d58c68`-era main: `publish-scan --tree-only` exit 0 (no open high finding), `check-content.sh root HEAD` exit 0,
`npm ci --dry-run` passes. The four earlier problems (CLAUDE.md link, lockfile, `local-ci.sh:88`, Windows test paths) are
fixed on main. What is left, all the owner's call:

| Item | Note |
|---|---|
| `site/` (the official website, `privacy.html`) | What the VM serves; it names the Google sign-in. Stays public or moves to the private repo |
| The company commit email `automapal.dev@gmail.com` (CONTRIBUTING, `release-brew.sh`) | Publish as the contact or replace |
| `docs/` prose about the private cloud (ARCHITECTURE, GAPS, design/cloud-connect, provenance) and links to `docs/ops/*` | Dangling links; the design docs describe the private service |
| 2 `@github.com` addresses, 27 private IPs, 4 `token =` fixtures | Fixtures, kept (see `docs/ops/publish-findings.md`) |
| The old history | Never exported, so `--history-only` doesn't apply; the old token-shaped string is still rotated |

Not covered: personal names in prose, images, files over 2 MB.
