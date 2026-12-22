#!/usr/bin/env bash
# D121: the brew release and the npm tarball release-brew.sh makes from it carry the same files, byte for byte. Builds one
# release, packs npm from it the way release-brew.sh does, checks they match, then checks that the match check and
# package-npm.sh catch each way they could differ.
#   tools/test-npm-release-match.sh
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
fails=0; ok() { echo "ok: $*"; }; no() { echo "FAIL: $*" >&2; fails=1; }
export LC_ALL="${LC_ALL:-}"; for l in en_US.UTF-8 en_US.utf8 C.UTF-8 C.utf8; do if locale -a 2>/dev/null | grep -qix "$l"; then export LANG="$l" LC_ALL="$l"; break; fi; done
v=0.0.7
scripts/package-release.sh "$v" "$work/rel" >/dev/null 2>&1 || { echo "package-release failed" >&2; exit 1; }
printf '%s\n%s\n' "$v" "$(git rev-parse HEAD)" > "$work/rel/RELEASE"   # as release-brew.sh writes it
tgz="$(scripts/package-npm.sh --from "$work/rel" "$v" "$work/npm")"
if out="$(tools/check-npm-matches-release.sh "$work/rel" "$tgz" 2>&1)"; then ok "$out"; else no "a fresh pack doesn't match: $out"; fi
if [ -n "$(find "$work/rel" -name '*.map' | head -1)" ]; then ok "the release has source maps"; else no "the release has no source maps (the strip below tests nothing)"; fi
if tar -tzf "$tgz" | grep -q '\.map$'; then no "the npm tarball carries source maps"; else ok "the npm tarball carries no source maps"; fi
cmp -s <(tar -xOzf "$tgz" package/RELEASE) "$work/rel/RELEASE" && ok "RELEASE (version and commit) is the same" || no "RELEASE differs"

# Each difference must be caught.
repack() { # <name> <command run inside the unpacked package>
  rm -rf "$work/m" && mkdir -p "$work/m" && tar -xzf "$tgz" -C "$work/m" && ( cd "$work/m/package" && eval "$2" ) && tar -czf "$work/m.tgz" -C "$work/m" package
  if tools/check-npm-matches-release.sh "$work/rel" "$work/m.tgz" >/dev/null 2>&1; then no "not caught: $1"; else ok "caught: $1"; fi
}
repack "a changed file" 'echo x >> packages/server/dist/main.js'
repack "a missing file" 'rm LICENSE'
repack "an extra file" 'echo x > extra.txt'
repack "another version in package.json" 'sed -i.bak "s/\"version\": \"$v\"/\"version\": \"9.9.9\"/" package.json && rm package.json.bak'
repack "no README" 'rm README.md'
repack "a source map" 'echo "{}" > packages/server/dist/main.js.map'
if scripts/package-npm.sh --from "$work/rel" 0.0.8 "$work/npm2" >/dev/null 2>&1; then no "package-npm accepted a release of another version"; else ok "package-npm refuses a release of another version"; fi
[ "$fails" = 0 ] && echo "npm/release match test passed" || { echo "npm/release match test FAILED" >&2; exit 1; }
