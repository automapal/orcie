#!/bin/sh
# Local CI (D50): the checks GitHub Actions used to run, on this machine, before a push.
# Usage: npm run ci                  identity and content checks from origin/main to HEAD, clean install, build, typecheck,
#                                    unit tests, codegen diff, Python conformance
#        ORCIE_CI_E2E=1 npm run ci   also runs the Playwright suite, strict as the CI job was
#        ORCIE_CI_DECOY_IN_DOCKER=1  with e2e: leaves out decoy.spec.ts only, for a machine where the decoy refuses to run
#                                    (another platform's containers); the pass line then says "decoy in docker" and counts
#                                    only beside `docker CI passed <same sha>` (tools/check-pass-lines.sh, D50)
# It tests the commit, not the working tree: a dirty tree is refused, and the last line names the commit.
# The Docker and Codex jobs (decoy, hook test, Codex gate and image, release package) run in npm run ci:docker (D50, D54).
set -eu
cd "$(dirname "$0")/.."
fail() { echo "local CI FAILED: $*" >&2; exit 1; }

[ -z "$(git status --porcelain)" ] || fail "uncommitted or untracked changes; commit or stash them first"
# One run per checkout (QA, after two sessions shared one checkout and one reinstalled node_modules mid-run). The lock is a
# symlink in this worktree's own git dir; a lock whose process is gone is taken over. Use one git
# worktree per session; this only catches the case where two runs meet in the same one.
lock="$(git rev-parse --absolute-git-dir)/orcie-local-ci.lock"
# The lock is a symlink whose target is the owner's pid: `ln -s` creates it atomically with the pid already in it, so a lock
# never exists without a pid (lead on PR #35), and it works the same with GNU and BSD tools.
if ! ln -s "$$" "$lock" 2>/dev/null; then
  other=$(readlink "$lock" 2>/dev/null || true)
  case "$other" in ''|*[!0-9]*) fail "a local CI lock without a pid is at $lock; if no run is going, remove it by hand" ;; esac
  if kill -0 "$other" 2>/dev/null; then fail "another local CI run (pid $other) is using this checkout; use your own git worktree"; fi
  rm -f "$lock"; ln -s "$$" "$lock" 2>/dev/null || fail "could not take the local CI lock ($lock)"
fi
trap 'rm -f "$lock"' EXIT
trap 'exit 130' INT TERM
# Private deny list skipped for now (owner, request #15): generic checks always run; ORCIE_DENY_PATTERNS is used
# only if set. Before going public the owner runs one full scan with it (ORCIE_CI_BASE=root, which includes the first commit).
sha=$(git rev-parse HEAD)
git fetch -q origin main
base=$(git merge-base origin/main HEAD)
# ORCIE_CI_BASE=<sha> checks identity and content from an older commit (catch-up after a run without the deny list).
if [ "${ORCIE_CI_BASE:-}" = root ]; then
  base=root   # the whole history, first commit included (the owner's pre-launch scan)
elif [ -n "${ORCIE_CI_BASE:-}" ]; then
  git merge-base --is-ancestor "$ORCIE_CI_BASE" HEAD 2>/dev/null || fail "ORCIE_CI_BASE is not an ancestor of HEAD"
  base=$(git rev-parse "$ORCIE_CI_BASE")
fi
if [ "$base" != "$sha" ]; then
  sh tools/check-identity.sh "$base" HEAD
  bash tools/check-content.sh "$base" HEAD
  sh tools/check-provenance.sh "$base" HEAD || fail "provenance rule: new entries go in docs/provenance/ (see above)"
fi

npm ci --ignore-scripts --silent
npm run -s build
npm run -s typecheck
npm test -s

. tools/versions.env
# The pinned, checksum-checked protoc from tools/fetch-protoc.sh comes first when it's there (QA, PR #35).
if [ -x "$HOME/.cache/orcie-protoc-$PROTOC_VERSION/bin/protoc" ]; then PATH="$HOME/.cache/orcie-protoc-$PROTOC_VERSION/bin:$PATH"; export PATH; fi
command -v protoc >/dev/null || fail "protoc is missing; run tools/fetch-protoc.sh (pinned version and checksum in tools/versions.env)"
protoc --version | grep -qx "libprotoc ${PROTOC_VERSION}" || fail "protoc is not the pinned ${PROTOC_VERSION}; run tools/fetch-protoc.sh"
npm run -s gen
git diff --exit-code -- packages/contract/gen py/orcie_contract/gen || fail "generated code differs from what is committed"

command -v python3 >/dev/null || fail "python3 is missing"
mkdir -p "$HOME/.cache"
venv=$HOME/.cache/orcie-ci-venv
if [ -x "$venv/bin/python" ] || python3 -m venv "$venv" >/dev/null 2>&1; then
  [ -O "$venv" ] || fail "$venv is not owned by you"
  "$venv/bin/python" -m pip install --quiet protobuf==7.36.2 pytest==9.0.3
  (cd py && "$venv/bin/python" -m pytest -q)
else
  # No venv module on this machine: install the same pinned packages into a private folder instead.
  rm -rf "$venv"
  pydir=$HOME/.cache/orcie-ci-py
  mkdir -p "$pydir"; [ -O "$pydir" ] || fail "$pydir is not owned by you"
  python3 -m pip install --quiet --upgrade --target "$pydir" protobuf==7.36.2 pytest==9.0.3
  (cd py && PYTHONPATH="$pydir" python3 -m pytest -q)
fi

tools/test-check-pass-lines.sh || fail "the pass-line check's own tests failed"
tools/test-check-provenance.sh || fail "the provenance check's own tests failed"
tools/test-check-content.sh || fail "the content check's own tests failed"

decoy_elsewhere=0
if [ "${ORCIE_CI_E2E:-0}" = "1" ]; then
  if [ "${ORCIE_CI_DECOY_IN_DOCKER:-0}" = "1" ]; then
    # Only decoy.spec.ts is left out (QA's condition 1): every test missing from the inverted list must be in that file,
    # and every other test stays strict.
    # Plain sh (npm runs this with sh): temp files, no process substitution.
    lists=$(mktemp -d)
    (cd packages/e2e && ORCIE_E2E_STRICT=1 ORCIE_E2E_ALLOW_SKIP=containers,browser npx playwright test --list 2>/dev/null) | grep -E '›' | sort > "$lists/full"
    (cd packages/e2e && ORCIE_E2E_STRICT=1 ORCIE_E2E_ALLOW_SKIP=containers,browser npx playwright test --list --grep-invert 'decoy\.spec\.ts' 2>/dev/null) | grep -E '›' | sort > "$lists/kept"
    gone=$(comm -23 "$lists/full" "$lists/kept"); rm -rf "$lists"
    [ -n "$gone" ] || fail "ORCIE_CI_DECOY_IN_DOCKER: no decoy tests found to leave out"
    # decoy.spec.ts's own tests, plus its strict environment check, which Playwright lists at helpers.ts.
    printf '%s\n' "$gone" | grep -vE 'decoy\.spec\.ts|› environment: decoy can run on this machine$' | grep -q . && fail "ORCIE_CI_DECOY_IN_DOCKER would leave out tests outside decoy.spec.ts"
    (cd packages/e2e && ORCIE_E2E_STRICT=1 ORCIE_E2E_ALLOW_SKIP=containers,browser npx playwright test --grep-invert 'decoy\.spec\.ts')
    decoy_elsewhere=1
  else
    (cd packages/e2e && ORCIE_E2E_STRICT=1 ORCIE_E2E_ALLOW_SKIP=containers,browser npx playwright test)
  fi
fi

[ -z "$(git status --porcelain)" ] || fail "the run changed tracked files"
[ "$(git rev-parse HEAD)" = "$sha" ] || fail "HEAD moved during the run (was $sha); nothing is proven for either commit"
echo "local CI passed ${sha}$([ -z "${ORCIE_DENY_PATTERNS:-}" ] && echo " (no deny list)")$([ -n "${ORCIE_CI_BASE:-}" ] && echo " (from ${base})")$([ "${ORCIE_CI_E2E:-0}" = "1" ] && { [ "$decoy_elsewhere" = 1 ] && echo " (with e2e, decoy in docker)" || echo " (with e2e)"; })"
