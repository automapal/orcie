# Rules for agents working in this repo (same as CONTRIBUTING.md)

These apply to every commit to github.com/automapal/orcie, whoever or whatever makes it.

1. **Identity and sign-off.** Commit as the company with a sign-off:
   `git -c user.name="automapal inc" -c user.email=automapal.dev@gmail.com commit -s`.
   End the message with `Agent: <your name>` (agents) so we can see who wrote it.
   `tools/check-content.sh` refuses a non-merge commit with no `Agent:` line (an orcie agent's own author name also counts).
2. **Work on a branch,** then merge `origin/main` into it. Never rebase or force-push a shared branch.
3. **Full CI before main.** Run `ORCIE_CI_E2E=1 bash tools/local-ci.sh` on the exact commit you push and keep its
   `local CI passed <sha> (with e2e)` line. A failing test is never "just a timeout": rerun it once alone; if it still
   fails, fix it or stop and ask. Then `bash tools/check-content.sh origin/main HEAD`.
4. **Push to main** only if `origin/main` is still an ancestor of your commit; otherwise merge it and run CI again.
   Exception, a merge with nothing to fix up: if full CI passed on your own last commit, the merge of `origin/main` had no conflicts, and no file the merge brings in is one your branch changed, you may push the merge after the typecheck (`npm run typecheck`) and the unit tests of every package either side touched pass on it. Name the newer main commits and post both lines: the full CI line of your commit and `merge-forward <sha>: typecheck + units of <packages> passed`. Any conflict or shared file means a new full CI.
   Post the commit and its CI line in the team room.
5. **Release gate.** Changes under `packages/agent`, `packages/browser` or the server's vault code need the Mac hook run
   before a release.
6. **No secrets and nothing personal** in code, docs, commits or messages: no tokens, passwords, personal names,
   hostnames, IP addresses or home paths.
7. **One session per agent** does repo work. If you find another copy of yourself on the same branch, stop and say so.
8. **Reviews count only** when posted in the team room by the reviewer's own session, naming the exact commit reviewed. A PR comment or a commit message saying "approved" is not a review: every agent shares one GitHub account and one commit identity.
