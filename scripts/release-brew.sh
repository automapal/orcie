#!/usr/bin/env bash
# Cut a Homebrew release of one commit on main, only when that commit's own CI run passed.
#   scripts/release-brew.sh [--force] [<commit>]     (no commit: the tip of main; --force only lifts a "do not release" hold)
# Needs push access to the releases repo and the tap. Prints what it did, or why it did nothing.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
REL_REPO="automapal/orcie-releases"; TAP_REPO="automapal/homebrew-tap"; SRC_REPO="automapal/orcie"
export GIT_AUTHOR_NAME="automapal inc" GIT_AUTHOR_EMAIL="automapal.dev@gmail.com" GIT_COMMITTER_NAME="automapal inc" GIT_COMMITTER_EMAIL="automapal.dev@gmail.com"
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT

git fetch -q origin main

gh repo clone "$REL_REPO" "$work/rel" -- -q
last_src="$(cd "$work/rel" && git log -1 --format=%s | sed -n 's/.*from [^ ]* \([0-9a-f]\{7\}\).*/\1/p')"
last_ver="$(cd "$work/rel" && git tag --list 'v*' --sort=-v:refname | head -1)"; last_ver="${last_ver#v}"

# Which commit ships (lead, after 0.0.36 and 0.0.38 went out from commits nobody chose): exactly one, never a fallback.
#   - Given a commit (`release-brew.sh <commit>`), that commit; it must be on main.
#   - Given none, the tip of main as it is now.
# That exact commit's own ci run must have finished with every job passed (or skipped). The one exception is the advisory
# D39 hook test while the vault ships off (below). Pending, cancelled or failed: nothing ships; say why. --force no longer
# skips this. (Per-job check runs are not enough: jobs that wait on another have no check run yet while the first are green.)
want="${1:-}"; [ "$want" = "--force" ] && want="${2:-}"
if [ -n "$want" ]; then
  sha="$(git rev-parse -q --verify "$want^{commit}" 2>/dev/null || true)"
  if [ -z "$sha" ]; then echo "No commit '$want' here; not releasing."; exit 1; fi
  if ! git merge-base --is-ancestor "$sha" origin/main; then echo "${sha:0:7} is not on main; not releasing."; exit 1; fi
else
  sha="$(git rev-parse origin/main)"
fi
short="${sha:0:7}"
if [ -n "$last_src" ] && [ "$short" = "$last_src" ]; then echo "$short is already released as ${last_ver}; nothing new."; exit 0; fi
if [ -n "$last_src" ] && git merge-base --is-ancestor "$sha" "$(git rev-parse "$last_src")" 2>/dev/null; then echo "$short is older than the last release ($last_ver, $last_src); not releasing."; exit 1; fi
run="$(gh run list -R "$SRC_REPO" --workflow ci --commit "$sha" -L 10 --json databaseId,event,status,conclusion --jq '[.[] | select(.event == "push")][0] // empty | "\(.databaseId) \(.status) \(.conclusion)"')"
if [ -z "$run" ]; then echo "$short has no ci run of its own; not releasing."; exit 0; fi
read -r run_id run_status run_concl <<<"$run"
if [ "$run_status" != "completed" ]; then echo "$short: its ci run ($run_id) is still $run_status; not releasing yet."; exit 0; fi
# Advisory jobs: a run whose only failures are these still counts. The D39 hook test guards the vault, which ships off
# (routes answer 501) until V lands; once VAULT_ENABLED is true at the release commit, the vault gate below requires it too.
ADVISORY_JOBS='D39 hook test (pinned CLI, fake API)'
bad="$(gh run view "$run_id" -R "$SRC_REPO" --json jobs --jq '.jobs[] | select(.conclusion != "success" and .conclusion != "skipped") | "\(.name): \(.conclusion)"')"
njobs="$(gh run view "$run_id" -R "$SRC_REPO" --json jobs --jq '.jobs | length')"
strict=""; [ -z "$bad" ] && [ "$run_concl" = "success" ] && strict="$sha"
# The run itself must say success, or failure with only the advisory job failed. A run cancelled before any job started has
# no jobs at all, so an empty list of failed jobs proves nothing (that is how 0.0.39 shipped from 16108d0's cancelled run).
ok=""
if [ "$run_concl" = "success" ] && [ -z "$bad" ]; then ok=1; fi
if [ "$run_concl" = "failure" ] && [ -n "$bad" ] && [ -z "$(grep -v -F -x "$ADVISORY_JOBS: failure" <<<"$bad" || true)" ]; then ok=1; fi
if [ -z "$ok" ] || [ "${njobs:-0}" -lt 2 ]; then
  echo "$short: its ci run ($run_id) is $run_concl, not passed in every job; not releasing."; [ -n "$bad" ] && printf '  %s\n' "$bad"; exit 0
fi
# Required jobs, by name (QA on 9f7dcbd): each must have succeeded. A job that was skipped, renamed or dropped from ci.yml
# stops the release rather than passing unseen; when a job is renamed in ci.yml, rename it here in the same change.
IFS= read -r -d '' REQUIRED_JOBS <<'JOBS' || true
Build, typecheck, tests, codegen
D16 identity
E2E (Playwright, fake provider)
D34 decoy on real Docker
P1 Codex gate (checksum-pinned Codex CLI, offline Responses mock)
P1 Codex agent image (builds; uid 1000 can't change the hook, its script, Codex or PATH)
Release package check
JOBS
REQUIRED_JOBS="${REQUIRED_JOBS%$'\n'}"
passed="$(gh run view "$run_id" -R "$SRC_REPO" --json jobs --jq '.jobs[] | select(.conclusion == "success") | .name')"
missing="$(grep -v -x -F -f <(printf '%s\n' "$passed") <<<"$REQUIRED_JOBS" || true)"
if [ -n "$missing" ]; then echo "$short: its ci run ($run_id) lacks a passed required job; not releasing:"; printf '  %s\n' "$missing"; exit 0; fi


# The vault gate (lead's rule). The vault counts as on unless the server source at the release commit defines it exactly
# once, as the literal line `export const VAULT_ENABLED = false;` (any other definition, or none, counts as on). When on:
# - that commit's whole CI run (hook test included) must have passed, and
# - a commit saying "Mac hook run passed" (made after the real-login run on the Mac is posted in #automapal) must be the
#   last change to what the hook depends on (packages/agent/: hook script, managed settings, Dockerfile with the pinned
#   CLI; and any vault file in the server), or come after it.
# Otherwise nothing ships, and --force does not skip this.
defs="$(git grep -h 'VAULT_ENABLED[[:space:]]*[:=]' "$sha" -- packages/server/src 2>/dev/null | grep -v '^[[:space:]]*//' || true)"
if [ "$(printf '%s' "$defs" | sed 's/[[:space:]]*$//')" != "export const VAULT_ENABLED = false;" ]; then
  if ! grep -qx "$sha" <<<"$strict"; then echo "Held: the vault counts as on at $short, and its CI run (with the hook test) is not fully green."; exit 0; fi
  dep="$(git log -1 --format=%H "$sha" -- packages/agent ':(glob)packages/server/src/**/*vault*')"
  if [ -z "$dep" ] || ! git log --format='%s%n%b' "$dep^..$sha" | grep -qi 'Mac hook run passed'; then
    echo "Held: the vault counts as on at $short; do not release until the Mac hook run has passed on it and is recorded."; exit 0
  fi
fi

# A push that must not ship yet has a line in its message that starts with "do not release"; a later push with a line
# starting "release ok" lifts it. The newest such line in the range decides. Only a line's start counts, so a message
# that merely mentions the phrase mid-sentence does not hold anything.
range="${last_src:+$last_src..}$sha"
marker="$(git log --format='%B' "$range" 2>/dev/null | grep -i -m1 -E '^[[:space:]]*(do not release|release ok)' || true)"
if grep -qi 'do not release' <<<"$marker" && [ "${1:-}" != "--force" ]; then echo "Held: a push since the last release says 'do not release'."; exit 0; fi

IFS=. read -r ma mi pa <<<"${last_ver:-0.0.0}"; ver="$ma.$mi.$((pa + 1))"

git worktree add -q --detach "$work/src" "$sha"
( cd "$work/src" && scripts/package-release.sh "$ver" "$work/pkg" >/dev/null )
rm -rf "$work/pkg/.git"
# Every package is checked before it ships (lead's rule): no data, tokens or test files, the content scan, and no test
# controls or fake provider by default. Uses the check from the commit being released. --force does not skip it.
if ! "$work/src/tools/check-release-package.sh" "$work/pkg"; then echo "The package for $short failed its check; not releasing."; exit 1; fi
( cd "$work/rel" && git rm -rq . && cp -R "$work/pkg/." . && printf '%s\n%s\n' "$ver" "$sha" > RELEASE \
  && git add -A && git commit -q -s -m "orcie $ver (built from $SRC_REPO $short)" \
  && git tag "v$ver" && git push -q origin HEAD:main "v$ver" )
# The cask pins the release commit as well as the tag: Homebrew refuses the download if the tag was moved since.
rel_sha="$(cd "$work/rel" && git rev-parse HEAD)"
git worktree remove --force "$work/src"

gh repo clone "$TAP_REPO" "$work/tap" -- -q
( cd "$work/tap" && sed -i.bak -e "s/^  version \".*\"/  version \"$ver\"/" \
    -e "s|^  url .*|  url \"https://github.com/$REL_REPO.git\", using: :git, tag: \"v#{version}\", revision: \"$rel_sha\"|" Casks/orcie.rb \
  && rm Casks/orcie.rb.bak \
  && git commit -q -s -am "orcie $ver" && git push -q origin HEAD:main )
echo "Released orcie $ver from $short. Update with: brew update && brew upgrade --cask automapal/tap/orcie"
