#!/bin/bash
# Closed-source package check (owner 2026-12-07: anyone can brew install, nobody sees the source; D95):
#   check-closed-source.sh <package-dir>
# Fails if the package carries our source: TypeScript (.ts, .tsx, .d.ts, .mts, .cts), C (.c, .h, .cc, .cpp, .hpp), source maps, a src/ folder of ours,
# a Dockerfile that copies a src/ path, or the Apache licence text in our own LICENSE files. Third-party dependencies
# under node_modules are exempt (their own licences and typings are theirs), except our own @orcie packages.
set -u
pkg=${1:?package dir}
[ -d "$pkg" ] || { echo "not a directory: $pkg" >&2; exit 2; }
fail=0
bad() { echo "closed-source check: $*" >&2; fail=1; }

# Our files: everything outside node_modules, plus node_modules/@orcie. Symlinks are followed so a workspace link
# into packages/ is seen the same as a copy.
ours() { (cd "$pkg" && { find -L . -path ./node_modules -prune -o -type f -print; [ -d node_modules/@orcie ] && find -L node_modules/@orcie -type f -print; } | sed 's|^\./||'); }
ourdirs() { (cd "$pkg" && { find -L . -path ./node_modules -prune -o -type d -name src -print; [ -d node_modules/@orcie ] && find -L node_modules/@orcie -type d -name src -print; } | sed 's|^\./||'); }

list="$(ours)"
hits="$(grep -E '\.(ts|tsx|mts|cts)$' <<<"$list" | head -5)"
[ -n "$hits" ] && bad "TypeScript source or typings: $(tr '\n' ' ' <<<"$hits")($(grep -cE '\.(ts|tsx|mts|cts)$' <<<"$list") in all)"
hits="$(grep -E '\.(c|h|cc|cpp|hpp)$' <<<"$list" | head -5)"
[ -n "$hits" ] && bad "C source: $(tr '\n' ' ' <<<"$hits")"
hits="$(grep -E '\.map$' <<<"$list" | head -5)"
[ -n "$hits" ] && bad "source maps: $(tr '\n' ' ' <<<"$hits")"
hits="$(grep -E '\.(js|mjs|cjs)$' <<<"$list" | while IFS= read -r f; do tail -c 300 "$pkg/$f" 2>/dev/null | grep -q 'sourceMappingURL=' && echo "$f"; done | head -5)"
[ -n "$hits" ] && bad "a sourceMappingURL comment points at a map: $(tr '\n' ' ' <<<"$hits")"
hits="$(ourdirs | head -5)"
[ -n "$hits" ] && bad "a src/ folder: $(tr '\n' ' ' <<<"$hits")"

# A Dockerfile that builds from source would need src/ in the package: check the package paths each COPY/ADD takes
# (every argument but the last; COPY --from=<stage> copies inside the image and is skipped).
dsrc=""
for df in $(grep -E '(^|/)Dockerfile[^/]*$' <<<"$list"); do
  while IFS= read -r l; do
    for a in $(sed -E 's/^(COPY|ADD) +//; s/--[a-z]+=[^ ]+ +//g' <<<"$l" | awk '{ for (i = 1; i < NF; i++) print $i }'); do
      grep -qE '(^|/)src(/|$)' <<<"$a" && dsrc="$dsrc $df:$a"
    done
  done < <(grep -E '^(COPY|ADD) ' "$pkg/$df" | grep -v -- '--from=')
done
[ -n "$dsrc" ] && bad "a Dockerfile copies a src/ path:$dsrc"

# Our licence files must not grant Apache-2.0 (the package licence is the owner's proprietary one).
for lic in $(grep -iE '(^|/)(LICENSE|LICENCE|COPYING)[^/]*$' <<<"$list" | grep -v '/third-party/'); do
  grep -qi 'Apache License' "$pkg/$lic" && bad "$lic is the Apache licence"
done

[ "$fail" = 0 ] && echo "closed-source check passed: $pkg"
exit $fail
