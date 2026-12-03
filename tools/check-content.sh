#!/bin/sh
# D16 file-content check: check-content.sh <base> <head>
# Scans the files changed in the range for personal paths, @orcie.local and the patterns in
# ORCIE_DENY_PATTERNS (a CI secret, one extended regex per line). This script and the tests that
# build such strings on purpose are skipped by path.
set -eu
base=$1; head=$2
fail=0
files=$(git diff --name-only --diff-filter=AM "$base" "$head" | grep -v -E '^(tools/check-(content|identity)\.sh|packages/[^/]+/test/|packages/e2e/tests/)' || true)
[ -n "$files" ] || exit 0
pats='/Users/[A-Za-z0-9._-]+
/home/[A-Za-z0-9._-]+
@orcie\.local'
if [ -n "${ORCIE_DENY_PATTERNS:-}" ]; then pats="$pats
$ORCIE_DENY_PATTERNS"; fi
for f in $files; do
  [ -f "$f" ] || continue
  printf '%s\n' "$pats" | while IFS= read -r p; do
    [ -z "$p" ] && continue
    if grep -Eqi -- "$p" "$f"; then echo "$f: matches a denied pattern" >&2; exit 1; fi
  done || fail=1
done
exit $fail
