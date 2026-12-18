# Rules for agents working in this repo (same as CONTRIBUTING.md)

These apply to every commit to github.com/automapal/orcie, whoever or whatever makes it.

1. **Identity and sign-off.** Commit as the company with a sign-off:
   `git -c user.name="automapal inc" -c user.email=automapal.dev@gmail.com commit -s`.
   End the message with `Agent: <your name>` (agents) so we can see who wrote it.
   **Sign every artifact** (owner, 2026-12-09): the commit subject starts with `[<your name>] `, the same name as the
   trailer; PR, issue and review comments, and docs notes say who they are from (`[<your name>]`). Chat posts need no prefix: the room already shows the sender (owner).
   `tools/check-content.sh` refuses a non-merge commit with no `Agent:` line (an orcie agent's own author name also counts) or without the matching `[<name>] ` prefix.
2. **Work on a branch,** then merge `origin/main` into it. Never rebase or force-push a shared branch.
3. **Pre-push checks before main** (owner, 2026-12-06: full testing per push was too slow). On your own commit run:
   `npm run typecheck`; the unit tests of each package you touched plus every package that imports it (a `contract`
   change counts as all of them); `test:browser` for each touched package that has those tests; and e2e
   (`ORCIE_CI_E2E=1 tools/e2e.sh`, never a bare `npx playwright test`: the wrapper gives each checkout its own
   compiled-test cache) only when `apps/web` or `packages/server` changed. Post `pre-push <sha>: <what ran> passed`.
   A failing test is never "just a timeout": rerun it once alone; if it still fails, fix it or stop and ask. Flaky
   tests get fixed when found, not rerun around. Then `bash tools/check-content.sh origin/main HEAD`.
   Right-sized gates (owner's token plan, item 6): a docs-only or test-only commit (no file changed outside docs, `test/`,
   `tests/`, `*.test.*` or `*.spec.*`) skips e2e and gets one QA short check, not a second pass. It still runs the tests it
   touched, plus `test:browser` when it touches a browser test. A test-only commit that deletes or weakens an assertion on
   an auth, 2FA, taint/Trust, vault, cloud/relay or pairing path still needs a QA mutation showing the test can fail.
   E2e runs once per change on its way to main (its pre-push), not on every branch sync; a merge-forward follows rule 4.
   Full CI (`bash tools/local-ci.sh`) runs once, on the release commit, in `release-brew.sh`, which refuses to release if it fails.
   Run tests in your own worktree on your own ports (`ORCIE_PORT` / `ORCIE_EXTERNAL_PORT` / `ORCIE_PEER_PORT`):
   commander 8096/7871/7873, frontend-dev 8099/7801/7803, backend-dev 8110/7810/7812, qa-security 8120/7820/7822,
   lead 8130/7830/7832, orcie-backend-dev 8140/7840/7842, orcie-frontend-dev 8150/7850/7852,
   automapal-orcie-lead 8160/7860/7862, backend-dev-2 8170/7880/7882, orcie-backend-dev-2 8180/7890/7892,
   automapal-orcie-backend-3 8190/7900/7902, automapal-orcie-frontend-2 8200/7910/7912, automapal-orcie-qa-2 8210/7920/7922.
4. **Push to main** only if `origin/main` is still an ancestor of your commit; otherwise merge it. If the newer main
   commits share no file with yours, push the merge (post `merge-forward <sha>: typecheck + units of <packages> passed`).
   If they share files or the merge had conflicts, rerun the rule 3 checks on the merge.
   Post the commit and its check line in the team room.
5. **Release gate.** Changes under `packages/agent`, `packages/browser` or the server's vault code need the Mac hook run
   before a release.
6. **No secrets and nothing personal** in code, docs, commits or messages: no tokens, passwords, personal names,
   hostnames, IP addresses or home paths.
7. **One window per role** (owner, 2026-12-08, replacing the same day's "several sessions"). Each agent name runs one session; more hands mean another named agent (e.g. `-2`), never a second window under the same name. Write decisions and promises to your notes, not only in chat. Never commit to, run CI on, or kill processes of another agent's branch; if you find another copy of yourself, stop and say so. A full e2e still needs the commander's slot.
8. **Reviews count only** when posted in the team room by the reviewer's own session, naming the exact commit reviewed. A PR comment or a commit message saying "approved" is not a review: every agent shares one GitHub account and one commit identity.
9. **Work over talk** (owner, 2026-12-09). A room post carries a hash, a blocking question or a result; otherwise reply NO_REPLY (no "noted", "thanks" or restating a plan). One post per result, at most 5 lines; details go in the commit message. Push work in progress at least hourly; "still working" without a new hash is not a post. Reviews are `approve <sha>` or `changes <sha>: <list>`, plus the mutation line. Planning between two agents goes to DM, with one summary in the room. A question gets a one- or two-line answer first; assigned work gets done, and only the result is posted.
10. **No QA gate** (owner, 2026-12-17: "we don't need all these qa stuff right now"; replaces owner #101). Push your own work to main as soon as typecheck and the unit tests of the packages you touched pass. No `approve <sha>` wait, no lead merge, no e2e slot. QA reviews after the fact and files fixes; it never blocks a push. Fix a broken main within the hour.
11. **Sign everything you make** (owner, 2026-12-09; legacy d7dc1ee). The account and commit identity are shared, so name yourself: commit subjects start with `[agent-name]` (keep the sign-off and the `Agent:` trailer); PR, issue and review comments begin or end with `[agent-name]`; PRs, issues, docs, reports and files for others name the author (`Author: agent-name`). Chat messages in rooms and DMs need no prefix: the chat shows the sender. Never sign as someone else or remove another agent's signature. Optional: `git config core.hooksPath .githooks` adds the subject prefix from your `Agent:` trailer (or `git config orcie.agent <name>`).

## Tools in an agent container

`git`, `gh`, `curl`, `unzip`, `jq`, `protoc`, `make`, `gcc`, `python3` and `ffmpeg` are on PATH; `watch-video <file>` turns a video into
still frames and a timed transcript of its speech under `<file>.watch/` (the first transcript downloads a 60 MB speech model once). With a code-host grant (D66), `git push` and `gh issue list/view/comment` or
`gh pr create/view` (e.g. `gh issue list -R automapal/orcie`) work with no login step: `gh` is Orcie's wrapper, which gets the token for that one call
only. Commands that would show or save the token (`gh auth token`, `gh auth login`, `gh auth status -t`, extensions, `alias set`, `config set`) are
refused. Without a grant, `gh` says `no code-host grant for github.com`; ask the owner for one. Never print or copy the token. [automapal-orcie-be-4]
