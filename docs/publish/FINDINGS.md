# Publish scan findings (D92 step 3)

Author: automapal-frontend-dev. Scan: `node tools/publish-scan.mjs` on main at `2c7a7ac7` (tree, every blob reachable from any
ref, and every commit's author, committer and message: 3,316 commits). Values are masked; the fingerprint (sha256, 8 hex)
follows one value across places without showing it. Rerun on the commit that gets published; the full report is `--out`.

## In the tree (what a fresh history would publish)

| Finding | Where | What to do |
|---|---|---|
| A GitHub-token-shaped string (`a5b6981c`), random-looking, in a redaction test | `packages/server/test/tool-detail-redact.test.ts:7` | **Fixed in this branch:** it's built from two parts, so GitHub's secret scanning and push protection don't flag it. Whether it was ever a real token can't be told from the repo, so step 4 should revoke any GitHub token that may have been pasted into a test. |
| The company's commit email | `AGENTS.md`, `CONTRIBUTING.md`, `scripts/release-brew.sh` | **Owner's call:** publish it as the project's contact, or replace it. The public CONTRIBUTING draft here doesn't carry it. |
| Two `@automapal.com` addresses | `docs/ops/google-cloud-setup.md` | Leaves with `docs/ops` in D92 step 1, to the private repo. |
| The team's internal rules: agents' names, their test ports, the owner's dated rulings | `CONTRIBUTING.md`, `AGENTS.md` | Replaced by `docs/publish/CONTRIBUTING.md`; `AGENTS.md` stays private or is rewritten. |
| `token = "..."` / `api-key: "..."` assignments (5) | a URL constant in `gemini-login.ts`; fixtures in 4 tests | Not secrets: a URL and test fixtures. Kept; listed for the record. |
| Private and CGNAT addresses (27) | tests and design docs (Docker, Tailscale and address-check ranges) | Not identifying. Kept. |

Nothing else in the tree matched: no private key (the one PEM header is a stub in a redaction test), no provider key
(every other Anthropic, OpenAI and GitHub match reads as a placeholder: a fixture word or repeated characters), no public IP address apart from
example.com's in browser tests, no tailnet name apart from test fixtures, and no home path apart from test fixtures.

## Only in the history (gone with a fresh history; matters for step 4)

| Finding | Where | Note |
|---|---|---|
| Commit authors on the agents' old local domain (5 identities) | commit metadata | The agents' old identity. Not published with a fresh history. |
| A home path with a user name (2 values) | the earlier Orca code (`server/src/index.ts`, `harness/bin/desktop-app`), since removed | Gone with the history. Nothing to rotate. |
| Addresses at two real-looking organisation domains (`konakai.org`, `club.org`), 11 values | the earlier code's vault tests and `harness/entrypoint.sh`, since removed | Gone with the history. The owner should say whether these are real people's addresses, because the old repo still carries them. |
| Secret-shaped placeholders (13) | old test versions | Placeholders (`test`, `fake`, repeated characters). Nothing to rotate. |
| Tailnet names (3) | old test versions | Fixtures (`mac.tail1234.ts.net`). |

## Not covered by the scan

- Personal names in prose: a scan can't tell a real name from an example one. The docs use agents' role names; an eye-read
  of `docs/` before publishing is still worth an hour.
- Images and other binary files, and files over 2 MB, are skipped. There are no screenshots in the tree today.
- Keys that never touched the repo but were in chat or logs: step 4 lists those from the vault and the VM, not from git.

## Tooling

- `tools/publish-scan.mjs`: tree, history and commits. It exits 1 while a high finding is open. The publish gate is `--tree-only`: the history scan stays at 1 for the old token-shaped string, which only rotation (step 4) can settle.
- `tools/publish-scan.allow`: the allowed fixtures, one commented regex each. Allowed hits are still counted in the report.
- `docs/publish/README.md`, `CONTRIBUTING.md` and `SECURITY.md`: the public versions, which the publish step copies to the
  root. The licence (step 5) and the security contact are the owner's to fill in.
