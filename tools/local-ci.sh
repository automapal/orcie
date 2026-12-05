#!/bin/sh
# Local CI (D50): the checks GitHub Actions used to run, on this machine, before a push.
# Usage: npm run ci                  identity and content checks from origin/main to HEAD, clean install, build, typecheck,
#                                    unit tests, codegen diff, Python conformance
#        ORCIE_CI_E2E=1 npm run ci   also runs the Playwright suite, strict as the CI job was
# It tests the commit, not the working tree: a dirty tree is refused, and the last line names the commit.
# The Docker and Codex jobs (decoy, hook test, Codex gate and image, release package) are not here yet; see D50.
set -eu
cd "$(dirname "$0")/.."
fail() { echo "local CI FAILED: $*" >&2; exit 1; }

[ -z "$(git status --porcelain)" ] || fail "uncommitted or untracked changes; commit or stash them first"
printf '%s\n' "${ORCIE_DENY_PATTERNS:-}" | grep -q '[^[:space:]]' || fail "ORCIE_DENY_PATTERNS is not set (or blank), so the content check would run without the deny list"
sha=$(git rev-parse HEAD)

# The deny list (owner, request #14) lives in the vault entry "orcie-deny-patterns", shared with all agents.
# Export it for this run only, e.g. ORCIE_DENY_PATTERNS="$(<value from the vault>)" npm run ci. Never write it to a file.
if [ -z "${ORCIE_DENY_PATTERNS:-}" ] && [ "${ORCIE_CI_NO_DENYLIST:-0}" != "1" ]; then
  echo "ORCIE_DENY_PATTERNS is not set: get it from the vault entry orcie-deny-patterns (refusing to run without it)" >&2
  exit 2
fi
git fetch -q origin main
base=$(git merge-base origin/main HEAD)
# ORCIE_CI_BASE=<sha> checks identity and content from an older commit (catch-up after a run without the deny list).
if [ -n "${ORCIE_CI_BASE:-}" ]; then
  git merge-base --is-ancestor "$ORCIE_CI_BASE" HEAD 2>/dev/null || fail "ORCIE_CI_BASE is not an ancestor of HEAD"
  base=$(git rev-parse "$ORCIE_CI_BASE")
fi
if [ "$base" != "$sha" ]; then
  sh tools/check-identity.sh "$base" HEAD
  bash tools/check-content.sh "$base" HEAD
fi

npm ci --ignore-scripts --silent
npm run -s build
npm run -s typecheck
npm test -s

command -v protoc >/dev/null || fail "protoc is missing (pinned version in tools/versions.env)"
. tools/versions.env
protoc --version | grep -qx "libprotoc ${PROTOC_VERSION}" || fail "protoc is not the pinned ${PROTOC_VERSION}"
npm run -s gen
git diff --exit-code -- packages/contract/gen py/orcie_contract/gen || fail "generated code differs from what is committed"

command -v python3 >/dev/null || fail "python3 is missing"
venv=$HOME/.cache/orcie-ci-venv
mkdir -p "$HOME/.cache"
[ -x "$venv/bin/python" ] || python3 -m venv "$venv"
[ -O "$venv" ] || fail "$venv is not owned by you"
"$venv/bin/python" -m pip install --quiet protobuf==7.36.2 pytest==9.0.3
(cd py && "$venv/bin/python" -m pytest -q)

if [ "${ORCIE_CI_E2E:-0}" = "1" ]; then
  (cd packages/e2e && ORCIE_E2E_STRICT=1 ORCIE_E2E_ALLOW_SKIP=containers,browser npx playwright test)
fi

[ -z "$(git status --porcelain)" ] || fail "the run changed tracked files"
echo "local CI passed ${sha}$([ -n "${ORCIE_CI_BASE:-}" ] && echo " (from ${base})")$([ "${ORCIE_CI_E2E:-0}" = "1" ] && echo " (with e2e)")"
