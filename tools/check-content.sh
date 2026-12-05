#!/bin/bash
# D16 file-content check: check-content.sh <base> <head>
# Also (QA, for code carried over from the owner's earlier project): secret-shaped strings (tokens, keys) fail the
# check outside tests, and a third-party license file or a non-Apache SPDX header fails unless its folder is listed in
# docs/THIRD_PARTY.md, so outside code always keeps its license and gets credited.
# Scans every file added, modified, renamed or copied in the range. The deny patterns from
# ORCIE_DENY_PATTERNS (from the vault entry orcie-deny-patterns, D50; one extended regex per line) apply to every file. The built-in
# patterns (personal paths, @orcie.local) skip the check scripts and test folders, which build such
# strings on purpose.
set -eu
base=$1; head=$2
builtin='/Users/[A-Za-z0-9._-]+
/home/[A-Za-z0-9._-]+
@orcie\.local'
exempt='^(tools/check-(content|identity)\.sh|packages/[^/]+/test/|packages/e2e/tests/)'
secrets='gh[pousr]_[A-Za-z0-9]{36}
github_pat_[A-Za-z0-9_]{22,}
sk-ant-[A-Za-z0-9_-]{20,}
AKIA[0-9A-Z]{16}
-----BEGIN [A-Z ]*PRIVATE KEY-----
xox[baprs]-[A-Za-z0-9-]{10,}
AIza[0-9A-Za-z_-]{35}'
third=$(git show "$head:docs/THIRD_PARTY.md" 2>/dev/null | sed -n 's/^- `\([^`]*\)`.*/\1/p' || true)
credited() { # path: is it under a folder listed in docs/THIRD_PARTY.md?
  printf '%s\n' "$third" | while IFS= read -r d; do [ -n "$d" ] && case "$1" in "$d"*) exit 0;; esac; done
}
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
  # Third-party licenses: a license file other than the repo's own, or a non-Apache SPDX header, must be credited.
  if [ "$f" != LICENSE ] && printf '%s' "${f##*/}" | grep -Eqi '^(licen[cs]e|copying|notice)(\.(txt|md))?$'; then
    credited "$f" || { printf '%s: a third-party license file; list its folder in docs/THIRD_PARTY.md\n' "$f" >&2; fail=1; }
  fi
  if [ "${f#tools/check-}" = "$f" ] && grep -Eq 'SPDX-License-Identifier:' "$f" && ! grep -Eq 'SPDX-License-Identifier: *Apache-2\.0' "$f"; then
    credited "$f" || { printf '%s: a non-Apache SPDX license; list its folder in docs/THIRD_PARTY.md\n' "$f" >&2; fail=1; }
  fi
  printf '%s' "$f" | grep -Eq "$exempt" && continue
  scan "$f" "$builtin" || fail=1
  if ! (printf '%s\n' "$secrets" | while IFS= read -r p; do if grep -Eq -- "$p" "$f"; then exit 1; fi; done); then
    printf '%s: contains a secret-shaped string (token or private key)\n' "$f" >&2; fail=1
  fi
done < "$list"
exit $fail
