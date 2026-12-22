#!/usr/bin/env bash
# D121: the npm tarball carries exactly the brew release, byte for byte, plus only its own package.json and README.md, minus the
# release's source maps (owner #539: npm ships no *.map, see package-npm.sh).
#   tools/check-npm-matches-release.sh <release-dir> <orcie-x.y.z.tgz>
# Prints "npm matches release <version>" or each difference; exits 1 on any.
set -euo pipefail
rel="${1:?release dir}"; tgz="${2:?tarball}"
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
tar -xzf "$tgz" -C "$work"
npm="$work/package"
[ -d "$npm" ] || { echo "npm tarball has no package/ folder" >&2; exit 1; }
# One line per file: its sha256 and path, byte-order sorted (LC_ALL=C: a locale-aware sort differs on a Mac).
list() { ( cd "$1" && find . -type f ! -path ./package.json ! -path ./README.md ! -name '*.map' -print0 | LC_ALL=C sort -z | xargs -0 shasum -a 256 ); }
list "$rel" > "$work/rel.txt"; list "$npm" > "$work/npm.txt"
if ! diff -u "$work/rel.txt" "$work/npm.txt" > "$work/diff.txt"; then
  echo "the npm tarball differs from the release:" >&2; grep -E '^[-+][0-9a-f]' "$work/diff.txt" | head -20 >&2; exit 1
fi
maps="$(cd "$npm" && find . -type f -name '*.map' | head -3)"
[ -z "$maps" ] || { echo "npm tarball carries source maps: $maps" >&2; exit 1; }
[ -f "$npm/package.json" ] && [ -f "$npm/README.md" ] || { echo "npm tarball: package.json or README.md is missing" >&2; exit 1; }
v="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).version)' "$npm/package.json")"
[ "$v" = "$(sed -n 1p "$rel/RELEASE")" ] || { echo "npm version $v is not the release's $(sed -n 1p "$rel/RELEASE")" >&2; exit 1; }
echo "npm matches release $v ($(wc -l < "$work/rel.txt" | tr -d ' ') files)"
