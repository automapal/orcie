#!/usr/bin/env bash
# Every file NOTICE names must be in the package (a NOTICE that points at a file the package lacks tells the reader nothing).
# Usage: check-notice-refs.sh <package dir>. Author: automapal-backend-dev-2.
set -u
pkg=${1:?package dir}
[ -s "$pkg/NOTICE" ] || { echo "no NOTICE in $pkg" >&2; exit 2; }
fail=0
# A path-like word ending in .md or .txt (letters, digits, _ . / -), or a folder named with a trailing slash is left alone.
while IFS= read -r ref; do
  [ -z "$ref" ] && continue
  [ -e "$pkg/$ref" ] || { echo "NOTICE names $ref, which the package does not carry" >&2; fail=1; }
done < <(sed -E 's#https?://[^ )]+##g' "$pkg/NOTICE" | grep -oE '[A-Za-z0-9_][A-Za-z0-9_./-]*\.(md|txt)' | sort -u)
exit "$fail"
