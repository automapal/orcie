#!/bin/sh
# Prints local CI's pass line: tools/ci-pass-line.sh <sha> <base>. Reads ORCIE_CI_BASE and ORCIE_CI_E2E like local-ci.sh.
# The suffixes are set with `if`, not `$([ … ] && echo …)`: under `set -e` an assignment takes the status of its last
# command substitution, so a false test there ended the run silently before the pass line (QA on fc932ba2).
set -eu
sha="$1"; base="$2"
from=""; e2e=""
if [ -n "${ORCIE_CI_BASE:-}" ]; then from=" (from ${base})"; fi
if [ "${ORCIE_CI_E2E:-0}" = "1" ]; then e2e=" (with e2e)"; fi
echo "local CI passed ${sha}${from}${e2e}"
