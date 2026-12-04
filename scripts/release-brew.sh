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

gh repo clone "$REL_REPO" "$work/rel" -- -q
last_src="$(cd "$work/rel" && git log -1 --format=%s | sed -n 's/.*from [^ ]* \([0-9a-f]\{7\}\).*/\1/p')"
last_ver="$(cd "$work/rel" && git tag --list 'v*' --sort=-v:refname | head -1)"; last_ver="${last_ver#v}"

# Release the newest commit on main whose whole ci workflow run finished and passed. Pushes often land faster than CI,
# and a newer run cancels an older one, so the tip of main is rarely green itself; an older green commit still ships.
# (Per-job check runs are not enough: jobs that wait on another have no check run yet while the first are green.)
green="$(gh run list -R "$SRC_REPO" --branch main --workflow ci --status success -L 50 --json headSha --jq '.[].headSha')"
strict="$green"
# Advisory jobs: a run that finished with only these failing still counts as green. The D39 hook test guards the vault,
# which ships off (routes answer 501) until V lands, so a red hook test must not stop every other release. Once
# VAULT_ENABLED is true at the release commit, the vault gate below ignores this exception.
ADVISORY_JOBS='D39 hook test (pinned CLI, fake API)'
for id in $(gh run list -R "$SRC_REPO" --branch main --workflow ci --status failure -L 20 --json databaseId --jq '.[].databaseId'); do
  bad="$(gh run view "$id" -R "$SRC_REPO" --json jobs --jq '.jobs[] | select(.conclusion != "success" and .conclusion != "skipped") | .name')"
  if [ -n "$bad" ] && [ -z "$(grep -vxF "$ADVISORY_JOBS" <<<"$bad")" ]; then
    green="$green"$'\n'"$(gh run view "$id" -R "$SRC_REPO" --json headSha --jq .headSha)"
  fi
done
sha=""
for c in $(git rev-list --first-parent -n 50 origin/main); do
  if [ -n "$last_src" ] && [ "${c:0:7}" = "$last_src" ]; then break; fi
  if grep -qx "$c" <<<"$green"; then sha="$c"; break; fi
done
if [ -z "$sha" ] && [ "${1:-}" = "--force" ]; then sha="$(git rev-parse origin/main)"; fi
if [ -z "$sha" ]; then echo "No commit since ${last_ver:-the start} ($last_src) has a green CI run yet; not releasing."; exit 0; fi
short="${sha:0:7}"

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
