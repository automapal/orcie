#!/bin/bash
# D16 file-content check: check-content.sh <base> <head>
# Scans every file added, modified, renamed or copied in the range. The deny patterns from
# ORCIE_DENY_PATTERNS (a CI secret, one extended regex per line) apply to every file. The built-in
# patterns (personal paths, @orcie.local) skip the check scripts and test folders, which build such
# strings on purpose.
set -eu
base=$1; head=$2
builtin='/Users/[A-Za-z0-9._-]+
/home/[A-Za-z0-9._-]+
@orcie\.local'
exempt='^(tools/check-(content|identity)\.sh|packages/[^/]+/test/|packages/e2e/tests/)'
list=$(mktemp); trap 'rm -f "$list"' EXIT
git diff -z --name-only --diff-filter=AMRC "$base" "$head" > "$list"
fail=0
scan() { # file, patterns
  printf '%s\n' "$2" | while IFS= read -r p; do
    [ -z "$p" ] && continue
    if grep -Eqi -- "$p" "$1"; then printf '%s: matches a denied pattern\n' "$1" >&2; exit 1; fi
  done
}
while IFS= read -r -d '' f; do
  [ -f "$f" ] || continue
  if [ -n "${ORCIE_DENY_PATTERNS:-}" ]; then scan "$f" "$ORCIE_DENY_PATTERNS" || fail=1; fi
  printf '%s' "$f" | grep -Eq "$exempt" && continue
  scan "$f" "$builtin" || fail=1
done < "$list"
exit $fail
