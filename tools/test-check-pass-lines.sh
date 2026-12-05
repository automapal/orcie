#!/usr/bin/env bash
# Tests for tools/check-pass-lines.sh, run by tools/local-ci.sh (QA's pairing tests).
set -uo pipefail
cd "$(dirname "$0")/.."
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
A=$(printf 'a%.0s' $(seq 40)); B=$(printf 'b%.0s' $(seq 40))
put() { printf 'noise\n%s\n' "$2" > "$t/$1"; }
fails=0
expect() { # expect <exit code> <name> <args...>; any refusal other than 3 counts as 1
  local want="$1" name="$2"; shift 2
  tools/check-pass-lines.sh "$@" >/dev/null 2>&1; local got=$?; [ "$got" -ne 0 ] && [ "$got" -ne 3 ] && got=1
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
expect 3 "flagged local line, no docker log given: not accepted alone" "$A" "$t/flagged"
expect 0 "full e2e line, no docker log given" "$A" "$t/full"
expect 1 "line without e2e, no docker log given" "$A" "$t/noe2e"
# A real commit that has the live-view spec (this one, once committed) needs browser-live in its docker line.
n=13
H=$(git rev-parse HEAD 2>/dev/null || true)
if [ -n "$H" ] && git cat-file -e "$H:packages/e2e/live/photo.spec.ts" 2>/dev/null; then
  put liveflag "local CI passed $H (no deny list) (with e2e, decoy in docker)"
  put livewith "docker CI passed $H (no deny list) (aarch64: decoy, browser-live, hook-test, codex-gate, codex-image, release-package)"
  put livewithout "docker CI passed $H (no deny list) $D"
  put livehost "docker CI passed $H (no deny list) (aarch64: decoy, hook-test, codex-gate, codex-image, release-package) (browser-live: host only)"
  put livehostmid "docker CI passed $H (no deny list) (browser-live: host only) (aarch64: decoy, hook-test, codex-gate, codex-image, release-package)"
  expect 0 "commit with the live-view spec + docker line with browser-live" "$H" "$t/liveflag" "$t/livewith"
  expect 1 "commit with the live-view spec + docker line without browser-live" "$H" "$t/liveflag" "$t/livewithout"
  expect 0 "commit with the live-view spec + docker line ending (browser-live: host only) (D60)" "$H" "$t/liveflag" "$t/livehost"
  expect 1 "commit with the live-view spec + host-only tag not at the end" "$H" "$t/liveflag" "$t/livehostmid"
  # New-form lines (D64): no "(no deny list)" (QA on #114).
  put newlocal "local CI passed $H (with e2e, decoy in docker)"
  put newhost "docker CI passed $H (aarch64: decoy, hook-test, codex-gate, codex-image, release-package) (browser-live: host only)"
  put newlive "docker CI passed $H (aarch64: decoy, browser-live, hook-test, codex-gate, codex-image, release-package)"
  expect 0 "new-form local + new-form docker line ending (browser-live: host only)" "$H" "$t/newlocal" "$t/newhost"
  expect 0 "new-form local + new-form docker line with browser-live" "$H" "$t/newlocal" "$t/newlive"
  n=19
fi
[ "$fails" = 0 ] && echo "check-pass-lines: $n cases passed"
exit "$fails"
