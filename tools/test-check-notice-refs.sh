#!/usr/bin/env bash
# Tests for tools/check-notice-refs.sh, run by tools/local-ci.sh. Author: automapal-backend-dev-2.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
fails=0
case_() { # case_ <want exit> <name> <NOTICE text> [files to create...]
  local want=$1 name=$2 notice=$3; shift 3
  rm -rf "$t/p"; mkdir -p "$t/p/docs"; printf '%b' "$notice" > "$t/p/NOTICE"
  for f in "$@"; do mkdir -p "$t/p/$(dirname "$f")"; : > "$t/p/$f"; done
  "$here/check-notice-refs.sh" "$t/p" >/dev/null 2>&1; local got=$?
  [ "$got" = "$want" ] || { echo "check-notice-refs test FAILED: $name (want $want, got $got)"; fails=1; }
}
case_ 0 "no file named"                      'Orcie\nCopyright 2026\n'
case_ 0 "a named file that is there"         'see docs/THIRD_PARTY.md\n' docs/THIRD_PARTY.md
case_ 1 "a named file that is missing"       'see docs/THIRD_PARTY.md\n'
case_ 0 "two files, both there"              'THIRD_PARTY_NOTICES.md and docs/THIRD_PARTY.md\n' THIRD_PARTY_NOTICES.md docs/THIRD_PARTY.md
case_ 1 "one of two missing"                 'THIRD_PARTY_NOTICES.md and docs/THIRD_PARTY.md\n' THIRD_PARTY_NOTICES.md
case_ 0 "a web address is not a file"        'see https://example.org/readme.md\n'
case_ 1 "a .txt file that is missing"        'licence texts in third-party/NOTICE.txt\n'
[ "$fails" = 0 ] && echo "check-notice-refs tests passed"; exit "$fails"
