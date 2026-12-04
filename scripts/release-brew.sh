#!/usr/bin/env bash
# Cut a Homebrew release from origin/main when it has new work and CI passed on it.
#   scripts/release-brew.sh [--force]
# Needs push access to the releases repo and the tap. Prints what it did, or why it did nothing.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
REL_REPO="automapal/orcie-releases"; TAP_REPO="automapal/homebrew-tap"; SRC_REPO="automapal/orcie"
export GIT_AUTHOR_NAME="automapal inc" GIT_AUTHOR_EMAIL="automapal.dev@gmail.com" GIT_COMMITTER_NAME="automapal inc" GIT_COMMITTER_EMAIL="automapal.dev@gmail.com"
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT

git fetch -q origin main
sha="$(git rev-parse origin/main)"; short="${sha:0:7}"

gh repo clone "$REL_REPO" "$work/rel" -- -q
last_src="$(cd "$work/rel" && git log -1 --format=%s | sed -n 's/.*from [^ ]* \([0-9a-f]\{7\}\).*/\1/p')"
last_ver="$(cd "$work/rel" && git tag --list 'v*' --sort=-v:refname | head -1)"; last_ver="${last_ver#v}"
if [ "$last_src" = "$short" ] && [ "${1:-}" != "--force" ]; then echo "No new work on main since $last_ver ($short)."; exit 0; fi

# Only release a commit whose CI passed.
# The whole ci workflow run must have finished and passed: per-job check runs are not enough, because jobs that wait on
# another (e2e and the Docker decoy need build-test) have no check run yet while the first jobs are already green.
ci="$(gh run list -R "$SRC_REPO" --commit "$sha" --workflow ci --json status,conclusion --jq 'if length == 0 then "none" elif any(.[]; .status == "completed" and .conclusion == "success") then "green" elif any(.[]; .status != "completed") then "running" else "red" end')"
if [ "$ci" != "green" ] && [ "${1:-}" != "--force" ]; then echo "CI on $short is $ci; not releasing."; exit 0; fi

# A push that must not ship yet says "do not release" in its message; that holds every release after it until a later push lifts it.
range="${last_src:+$last_src..}$sha"
held="$(git log --format='%h %s%n%b' "$range" 2>/dev/null | grep -i -m1 'do not release' || true)"
lifted="$(git log --format='%b%s' "$range" 2>/dev/null | grep -i -m1 'release ok' || true)"
if [ -n "$held" ] && [ -z "$lifted" ] && [ "${1:-}" != "--force" ]; then echo "Held: a push since the last release says 'do not release'."; exit 0; fi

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
git worktree remove --force "$work/src"

gh repo clone "$TAP_REPO" "$work/tap" -- -q
( cd "$work/tap" && sed -i.bak "s/^  version \".*\"/  version \"$ver\"/" Casks/orcie.rb && rm Casks/orcie.rb.bak \
  && git commit -q -s -am "orcie $ver" && git push -q origin HEAD:main )
echo "Released orcie $ver from $short. Update with: brew update && brew upgrade --cask automapal/tap/orcie"
