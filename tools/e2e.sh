#!/usr/bin/env bash
# Runs the e2e suite with a compiled-test cache of its own for this checkout (lead, 2026-12-08). Several worktrees and agents
# run e2e on one machine; a shared Playwright cache is the likely cause of "did not expect test() to be called here" load
# errors. Playwright picks its cache folder before it reads the config, so it has to be set here, before it starts.
# Usage: tools/e2e.sh [playwright test arguments]   (the usual ORCIE_* variables pass through)
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Inside the checkout, not a predictable /tmp name another user on the machine could create first (QA, 2026-12-08).
export PWTEST_CACHE_DIR="${PWTEST_CACHE_DIR:-$root/node_modules/.cache/orcie-pw}"
export PLAYWRIGHT_TRANSFORM_CACHE_DIR="${PLAYWRIGHT_TRANSFORM_CACHE_DIR:-$PWTEST_CACHE_DIR}"
# One run per checkout, and none while a release's local CI holds the machine (tools/e2e-guard.sh). The release job's pid file
# is where e2e-guard.sh says (ORCIE_RELEASE_LOCK overrides it; empty turns that check off). ORCIE_E2E_NO_GUARD=1 skips both checks.
if [ "${ORCIE_E2E_NO_GUARD:-}" != 1 ]; then
  # shellcheck source=tools/e2e-guard.sh
  . "$root/tools/e2e-guard.sh"
  e2e_guard "$(git -C "$root" rev-parse --absolute-git-dir)" "$(e2e_release_lock_default)" || exit 1
  trap 'e2e_release' EXIT
  trap 'exit 130' INT TERM
fi
cd "$root/packages/e2e"
npx playwright test "$@"
