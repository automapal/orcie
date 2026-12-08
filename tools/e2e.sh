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
cd "$root/packages/e2e"
exec npx playwright test "$@"
