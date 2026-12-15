#!/usr/bin/env bash
# Tests for tools/check-links.mjs (D92 step 4), run by tools/local-ci.sh. Each case builds a throwaway folder.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
fails=0
case_() { # case_ <want exit> <name> <file content> [extra args...]
  local want=$1 name=$2 content=$3; shift 3
  rm -rf "$t/r"; mkdir -p "$t/r/docs" "$t/r/src"; printf 'x\n' > "$t/r/docs/there.md"; printf '%b' "$content" > "$t/r/README.md"
  node "$here/check-links.mjs" "$t/r" "$@" >/dev/null 2>&1; local got=$?
  [ "$got" = "$want" ] || { echo "check-links test FAILED: $name (want $want, got $got)"; fails=1; }
}
case_ 0 "a link to an existing file"            'See [it](docs/there.md#top).\n'
case_ 0 "a link to a folder"                    '[src](src/)\n'
case_ 0 "web, mail and anchor links"            '[a](https://x.org/a.md) [b](mailto:a@b.c) [c](#here)\n'
case_ 1 "a dangling inline link"                'See [it](docs/ops/gone.md).\n'
case_ 1 "a dangling link with an anchor"        '[it](docs/gone.md#top)\n'
case_ 1 "a dangling reference-style link"       '[it][1]\n\n[1]: docs/gone.md\n'
case_ 1 "a link that leaves the repository"     '[it](../outside.md)\n'
case_ 0 "a dangling link inside a code fence"   '```\n[it](docs/gone.md)\n```\n'
case_ 1 "a forbidden mention"                   'Setup is in `docs/ops/cloud-vm.md`.\n' --forbid 'docs/ops/'
case_ 0 "no forbidden mention"                  'Nothing private here.\n' --forbid 'docs/ops/'
[ "$fails" = 0 ] && echo "check-links tests passed"; exit "$fails"
