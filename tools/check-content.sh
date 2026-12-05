#!/bin/bash
# D16 file-content check: check-content.sh <base> <head>
# Also (QA, for code carried over from the owner's earlier project): secret-shaped strings (tokens, keys) fail the
# check outside tests, and a third-party license file or a non-Apache SPDX header fails unless its folder is listed in
# docs/THIRD_PARTY.md, so outside code always keeps its license and gets credited.
# Scans every file added, modified, renamed or copied in the range. The deny patterns from
# ORCIE_DENY_PATTERNS (optional, skipped until the owner's pre-launch scan, D50; one extended regex per line) apply to every file. The built-in
# patterns (personal paths, @orcie.local) skip the check scripts and test folders, which build such
# strings on purpose.
set -eu
base=$1; head=$2
# base "root" means the whole history: the empty tree for diffs, every commit reachable from head for the log.
if [ "$base" = root ]; then range=$head; base=4b825dc642cb6eb9a060e54bf8d69288fbee4904; else range="$base..$head"; fi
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
# Invisible characters (QA on #77): bidi embeddings, overrides, isolates and marks, zero-width characters, the word joiner and
# invisible operators, the soft hyphen, the Mongolian vowel separator and the BOM. Written literally they can reorder or hide
# code in a diff, so every changed text file, tests and this script included, must spell them as \u escapes. Built from byte
# escapes, so this script holds none of them itself; listed one by one because byte ranges in brackets aren't portable.
hidden=$(printf '%b' '\xc2\xad|\xd8\x9c|\xe1\xa0\x8e|\xe2\x80\x8b|\xe2\x80\x8c|\xe2\x80\x8d|\xe2\x80\x8e|\xe2\x80\x8f|\xe2\x80\xaa|\xe2\x80\xab|\xe2\x80\xac|\xe2\x80\xad|\xe2\x80\xae|\xe2\x81\xa0|\xe2\x81\xa1|\xe2\x81\xa2|\xe2\x81\xa3|\xe2\x81\xa4|\xe2\x81\xa5|\xe2\x81\xa6|\xe2\x81\xa7|\xe2\x81\xa8|\xe2\x81\xa9|\xef\xbb\xbf')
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
  if LC_ALL=C grep -IqE "$hidden" "$f"; then
    printf '%s:%s: a literal invisible character (bidi, zero-width, soft hyphen or BOM); write it as a \\u escape\n' "$f" "$(LC_ALL=C grep -nIE "$hidden" "$f" | head -1 | cut -d: -f1)" >&2; fail=1
  fi
  printf '%s' "$f" | grep -Eq "$exempt" && continue
  scan "$f" "$builtin" || fail=1
  if ! (printf '%s\n' "$secrets" | while IFS= read -r p; do if grep -Eq -- "$p" "$f"; then exit 1; fi; done); then
    printf '%s: contains a secret-shaped string (token or private key)\n' "$f" >&2; fail=1
  fi
done < "$list"
# The deny list also applies to history (QA): every line added by any commit in the range, and every commit message,
# so a name added in one commit and removed in a later one is still caught. Only the commit id is printed, never the
# pattern or the line.
if [ -n "${ORCIE_DENY_PATTERNS:-}" ]; then
  for c in $(git rev-list $range); do
    added=$( { git log -1 --format=%B "$c"; git show --format= --unified=0 --no-color --no-ext-diff "$c" | grep '^+' | grep -v '^+++' || true; } )
    if ! (printf '%s\n' "$ORCIE_DENY_PATTERNS" | while IFS= read -r p; do
      [ -z "$p" ] && continue
      if printf '%s\n' "$added" | grep -Eqi -- "$p"; then exit 1; fi
    done); then
      printf 'commit %s: an added line or the message matches a denied pattern\n' "$(git rev-parse --short "$c")" >&2; fail=1
    fi
  done
fi
exit $fail
