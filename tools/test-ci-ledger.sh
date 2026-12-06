#!/usr/bin/env bash
# Tests for tools/ci-ledger.sh (docs/qa/ci-ledger.md). Run by local-ci.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
t="$(mktemp -d)"; trap 'rm -rf "$t"' EXIT
export ORCIE_CI_LEDGER="$t/ledger"
sha=$(git rev-parse HEAD); other=$(git rev-parse HEAD~1)
fail() { echo "ci-ledger test FAILED: $*" >&2; exit 1; }
if [ "$(uname -s)" != Darwin ]; then
  tools/ci-ledger.sh record "$sha" "local CI passed $sha (with e2e)"
  [ ! -s "$ORCIE_CI_LEDGER" ] || fail "recorded a pass off macOS"
  echo "ci-ledger tests passed (not macOS: only the no-record rule)"; exit 0
fi
tools/ci-ledger.sh lookup "$sha" && fail "found a pass in an empty ledger"
tools/ci-ledger.sh record "$sha" "local CI passed $sha (with e2e)"
[ "$(stat -f %Lp "$ORCIE_CI_LEDGER")" = 600 ] || fail "ledger is not mode 600"
out=$(tools/ci-ledger.sh lookup "$sha") || fail "no pass found for the recorded commit"
[ "${out#*$'\t'}" = "local CI passed $sha (with e2e)" ] || fail "wrong line: $out"
tools/ci-ledger.sh lookup "$other" && fail "a pass for one commit was found for another"
# Too old: rewrite the time 3 hours back.
awk -F'\t' -v OFS='\t' '{ $1 = $1 - 10800; print }' "$ORCIE_CI_LEDGER" > "$t/l2" && cat "$t/l2" > "$ORCIE_CI_LEDGER"
tools/ci-ledger.sh lookup "$sha" && fail "a pass older than 2 hours was used"
tools/ci-ledger.sh lookup "$sha" 20000 >/dev/null || fail "the window argument is ignored"
# Another environment (a different Node): never used.
printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$(date +%s)" now "$sha" "$(uname -s)-$(uname -r)-$(uname -m)" v0.0.0 x y "local CI passed $sha (with e2e)" > "$ORCIE_CI_LEDGER"
tools/ci-ledger.sh lookup "$sha" && fail "a pass from another environment was used"
echo "ci-ledger tests passed"
