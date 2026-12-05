#!/bin/sh
# Local CI (D50): the checks GitHub Actions used to run, on this machine, before a push.
# Usage: npm run ci            checks commits from origin/main to HEAD, then build, typecheck and unit tests
#        ORCIE_CI_E2E=1 npm run ci   also runs the Playwright end-to-end suite
set -eu
cd "$(dirname "$0")/.."
git fetch -q origin main
base=$(git merge-base origin/main HEAD)
if [ "$base" != "$(git rev-parse HEAD)" ]; then
  sh tools/check-identity.sh "$base" HEAD
  bash tools/check-content.sh "$base" HEAD
fi
npm run -s build
npm run -s typecheck
npm test -s
if [ "${ORCIE_CI_E2E:-0}" = "1" ]; then (cd packages/e2e && npx playwright test); fi
echo "local CI passed"
