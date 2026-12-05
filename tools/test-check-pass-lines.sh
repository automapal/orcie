#!/usr/bin/env bash
# Tests for tools/check-pass-lines.sh, run by tools/local-ci.sh (QA's pairing tests).
set -uo pipefail
cd "$(dirname "$0")/.."
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
A=$(printf 'a%.0s' $(seq 40)); B=$(printf 'b%.0s' $(seq 40))
put() { printf 'noise\n%s\n' "$2" > "$t/$1"; }
fails=0
expect() { # expect <0|1> <name> <args...>
  local want="$1" name="$2"; shift 2
  tools/check-pass-lines.sh "$@" >/dev/null 2>&1; local got=$?; [ "$got" -ne 0 ] && got=1
  [ "$got" = "$want" ] || { echo "check-pass-lines test FAILED: $name (want $want, got $got)"; fails=1; }
}
D="(aarch64: decoy, hook-test, codex-gate, codex-image, release-package)"
put flagged "local CI passed $A (no deny list) (with e2e, decoy in docker)"
put full "local CI passed $A (with e2e)"
put noe2e "local CI passed $A (no deny list)"
put frombase "local CI passed $A (from x) (with e2e)"
put dockerA "docker CI passed $A (no deny list) $D"
put dockerB "docker CI passed $B (no deny list) $D"
put dockerfail "docker CI FAILED: a job failed"
: > "$t/empty"
expect 0 "flagged local + docker, same commit" "$A" "$t/flagged" "$t/dockerA"
expect 0 "full e2e + docker, same commit" "$A" "$t/full" "$t/dockerA"
expect 1 "flagged local + docker for another commit" "$A" "$t/flagged" "$t/dockerB"
expect 1 "flagged local + no docker line" "$A" "$t/flagged" "$t/empty"
expect 1 "flagged local + missing docker log" "$A" "$t/flagged" "$t/nonexistent"
expect 1 "flagged local + failed docker run" "$A" "$t/flagged" "$t/dockerfail"
expect 1 "local line without e2e" "$A" "$t/noe2e" "$t/dockerA"
expect 1 "local line from a base" "$A" "$t/frombase" "$t/dockerA"
expect 1 "local line for another commit" "$B" "$t/flagged" "$t/dockerB"
expect 1 "short commit id" "${A:0:7}" "$t/flagged" "$t/dockerA"
[ "$fails" = 0 ] && echo "check-pass-lines: 10 cases passed"
exit "$fails"
