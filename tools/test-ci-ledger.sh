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
# QA: a file looser than 600, or not owned by this user, is ignored as a whole.
good="$(printf '%s\t%s\t%s\t%s\t%s\n' "$(date +%s)" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$sha" "$(tools/ci-ledger.sh env "$sha")" "local CI passed $sha (with e2e)")"
printf '%s\n' "$good" > "$ORCIE_CI_LEDGER"; chmod 600 "$ORCIE_CI_LEDGER"
tools/ci-ledger.sh lookup "$sha" >/dev/null || fail "a well-formed line was not found"
chmod 644 "$ORCIE_CI_LEDGER"; tools/ci-ledger.sh lookup "$sha" && fail "a ledger with mode 644 was used"
chmod 600 "$ORCIE_CI_LEDGER"
ln -s "$ORCIE_CI_LEDGER" "$t/link"; ORCIE_CI_LEDGER="$t/link" tools/ci-ledger.sh lookup "$sha" && fail "a ledger reached through a symlink was used"
# Another owner: the same good mode-600 file, checked as if this user were someone else (QA: the case must fail if the
# owner check is removed, so it uses a file the mode check accepts).
ORCIE_CI_LEDGER_UID=$(( $(id -u) + 1 )) tools/ci-ledger.sh lookup "$sha" && fail "a ledger owned by another user was used"
tools/ci-ledger.sh lookup "$sha" >/dev/null || fail "the good ledger stopped working after the owner case"
# QA: a line with the right sha but not in local-ci.sh's exact format is ignored.
for bad in \
  "$(printf '%s' "$good" | sed 's/ (with e2e)$//')" \
  "$(printf '%s' "$good" | sed 's/ (with e2e)$/ (with e2e, extra)/')" \
  "$(printf '%s' "$good" | awk -F'\t' -v OFS='\t' '{ $5 = ""; print }')" \
  "$(printf '%s' "$good" | awk -F'\t' -v OFS='\t' '{ print $1, $2, $3, $4, $5, $6, $8 }')" \
  "$(printf '%s' "$good" | awk -F'\t' -v OFS='\t' '{ $1 = "soon"; print }')" \
  "$(printf '%s' "$good" | awk -F'\t' -v OFS='\t' '{ $1 = $1 + 600; print }')"; do
  printf '%s\n' "$bad" > "$ORCIE_CI_LEDGER"; chmod 600 "$ORCIE_CI_LEDGER"
  tools/ci-ledger.sh lookup "$sha" && fail "a malformed line was used: $bad"
done
echo "ci-ledger tests passed"
