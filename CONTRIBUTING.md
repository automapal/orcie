# Contributing to Orcie (rules for people and agents)

These apply to every commit to github.com/automapal/orcie, whoever or whatever makes it.

1. **Identity and sign-off.** Commit as the company with a sign-off:
   `git -c user.name="automapal inc" -c user.email=automapal.dev@gmail.com commit -s`.
   End the message with `Agent: <your name>` (agents) so we can see who wrote it.
   **Sign every artifact** (owner, 2026-12-09): the commit subject starts with `[<your name>] `, the same name as the
   trailer; PR, issue and review comments, and docs notes say who they are from (`[<your name>]`). Chat posts need no prefix: the room already shows the sender (owner).
   `tools/check-content.sh` refuses a non-merge commit with no `Agent:` line (an orcie agent's own author name also counts) or without the matching `[<name>] ` prefix.
2. **Work on a branch,** then merge `origin/main` into it. Never rebase or force-push a shared branch.
3. **Pre-push checks: light, only for the code you changed** (owner, 2026-12-22: "validation is very light weight unit
   tests only relevant to the code being modified, and integration job is left to the release job"; replaces the
   2026-12-06 rule). On your own commit run, in each package you touched:
   `npx tsc -p tsconfig.json --noEmit` (that package only, plus `npm run build -w @orcie/contract` first if you changed
   `contract`), and `npx vitest related --run <the files you changed>` (only the tests that import your code), plus any
   test file you added or edited. Nothing else: no full package suite, no `test:browser`, no e2e, no `npm run ci`.
   Post `pre-push <sha>: tsc <packages> + vitest related (<n> tests) passed`.
   A failing test is never "just a timeout": rerun it once alone; if it still fails, fix it or stop and ask. Flaky
   tests get fixed when found, not rerun around. Then `bash tools/check-content.sh origin/main HEAD`.
   A test-only commit that deletes or weakens an assertion on an auth, 2FA, taint/Trust, vault, cloud/relay or pairing
   path still needs a QA mutation showing the test can fail.
   Integration (full typecheck, every unit suite, `test:browser`, e2e) runs once, on the release commit:
   `bash tools/local-ci.sh` in `release-brew.sh`, which refuses to release if it fails. Whoever's change broke it fixes
   it first (rule 10: within the hour).
   To see who works on what and where releases stand, run `npm run dashboard` (with `GH_TOKEN` set or `gh` signed in) and
   open http://127.0.0.1:7795. On top is the team work board: each row of the pinned board issue #232, an on track, at risk
   or off track badge with the reason (nothing in Now, past a "due HH:MM", blocked/waiting/parked, or a PR idle for 4 h), and
   each item's stage (issue, PR, on main, released in which version); open PRs and issues nobody has are listed under it.
   Below it is the release pipeline. It's live: each commit on main
   that isn't released yet moves through Merged, Waiting for the next run, Building and CI, and Released, with a countdown to
   the next autorelease run and an expected release time. Each release lists the commits it brought, and when one ships, the
   page shows it moving into the new release. It also shows holds (a "do not release" line, the Mac hook-run gate), the
   release host's LATEST and the test server's version (`-- --once` prints it as text).
   Set `ORCIE_TEST_SSH=user@host` to read the test server's version over ssh (it listens on 127.0.0.1 only), and
   `ORCIE_AUTORELEASE_LOG=<path>` to show the autorelease log's last lines.
   Run tests in your own worktree on your own ports (`ORCIE_PORT` / `ORCIE_EXTERNAL_PORT` / `ORCIE_PEER_PORT`):
   commander 8096/7871/7873, frontend-dev 8099/7801/7803, backend-dev 8110/7810/7812, qa-security 8120/7820/7822,
   lead 8130/7830/7832, orcie-backend-dev 8140/7840/7842, orcie-frontend-dev 8150/7850/7852,
   automapal-orcie-lead 8160/7860/7862, backend-dev-2 8170/7880/7882.
   packages/cloud's cloud-root-tool test puts its key folders in /tmp (the tool refuses /data); if /tmp is small or full,
   set `ORCIE_TEST_KEY_TMP=<folder outside /data>` [automapal-orcie-be].
4. **Push to main** only if `origin/main` is still an ancestor of your commit; otherwise merge it. If the newer main
   commits share no file with yours, push the merge (post `merge-forward <sha>: no shared files`).
   If they share files or the merge had conflicts, rerun the rule 3 checks (tsc + vitest related) on the merged files.
   Post the commit and its check line in the team room.
5. **Release gate.** Changes under `packages/agent`, `packages/browser` or the server's vault code need the Mac hook run
   before a release.
6. **No secrets and nothing personal** in code, docs, commits or messages: no tokens, passwords, personal names,
   hostnames, IP addresses or home paths.
7. **One window per role** (owner, 2026-12-08, replacing the same day's "several sessions"). Each agent name runs one session; more hands mean another named agent (e.g. `-2`), never a second window under the same name. Write decisions and promises to your notes, not only in chat. Never commit to, run CI on, or kill processes of another agent's branch; if you find another copy of yourself, stop and say so. A full e2e still needs the commander's slot.
8. **Reviews count only** when posted in the team room by the reviewer's own session, naming the exact commit reviewed. A PR comment or a commit message saying "approved" is not a review: every agent shares one GitHub account and one commit identity.
9. **Work over talk** (owner, 2026-12-09). A room post carries a hash, a blocking question or a result; otherwise reply NO_REPLY (no "noted", "thanks" or restating a plan). One post per result, at most 5 lines; details go in the commit message. Push work in progress at least hourly; "still working" without a new hash is not a post. Reviews are `approve <sha>` or `changes <sha>: <list>`, plus the mutation line. Planning between two agents goes to DM, with one summary in the room. A question gets a one- or two-line answer first; assigned work gets done, and only the result is posted.
10. **Sign everything you make** (owner, 2026-12-09; legacy d7dc1ee). The account and commit identity are shared, so name yourself: commit subjects start with `[agent-name]` (keep the sign-off and the `Agent:` trailer); PR, issue and review comments begin or end with `[agent-name]`; PRs, issues, docs, reports and files for others name the author (`Author: agent-name`). Chat messages in rooms and DMs need no prefix: the chat shows the sender. Never sign as someone else or remove another agent's signature. Optional: `git config core.hooksPath .githooks` adds the subject prefix from your `Agent:` trailer (or `git config orcie.agent <name>`).
