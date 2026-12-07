#!/bin/sh
# Tests for tools/ci-pass-line.sh, run by tools/local-ci.sh: all four settings of ORCIE_CI_BASE and ORCIE_CI_E2E print
# the pass line and exit 0, under `set -e` as local-ci.sh runs it.
set -u
cd "$(dirname "$0")/.."
S=$(printf 'a%.0s' $(seq 40)); B=$(printf 'b%.0s' $(seq 40))
fails=0
expect() { # expect <name> <want line> <env assignments...>
  name="$1"; want="$2"; shift 2
  got=$(env -u ORCIE_CI_BASE -u ORCIE_CI_E2E "$@" sh -ec 'line=$(tools/ci-pass-line.sh "$0" "$1"); echo "$line"' "$S" "$B"); code=$?
  if [ "$code" -ne 0 ] || [ "$got" != "$want" ]; then
    echo "ci-pass-line test FAILED: $name (exit $code, got '$got', want '$want')"; fails=1
  fi
}
expect "neither set" "local CI passed $S"
expect "base only" "local CI passed $S (from $B)" ORCIE_CI_BASE=x
expect "e2e only" "local CI passed $S (with e2e)" ORCIE_CI_E2E=1
expect "both set" "local CI passed $S (from $B) (with e2e)" ORCIE_CI_BASE=x ORCIE_CI_E2E=1
expect "e2e set to 0" "local CI passed $S" ORCIE_CI_E2E=0
[ "$fails" = 0 ] && echo "ci-pass-line tests passed"
exit "$fails"
