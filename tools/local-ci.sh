#!/bin/sh
# Local CI (D50): the checks GitHub Actions used to run, on this machine, before a push.
# Usage: npm run ci                  safety scan (secrets, invisible characters, personal paths, licenses) from origin/main
#                                    to HEAD, clean install, build, typecheck,
#                                    unit tests, codegen diff, Python conformance
#        ORCIE_CI_E2E=1 npm run ci   also runs the Playwright suite, strict as the CI job was
# It tests the commit, not the working tree: a dirty tree is refused, and the last line names the commit.
# The Docker and Codex jobs (hook test, Codex gate and image, release package) run in npm run ci:docker (D50, D54).
set -eu
cd "$(dirname "$0")/.."
fail() { echo "local CI FAILED: $*" >&2; exit 1; }

# The release Node (.nvmrc) is the one the tests must pass on: a different major fails here (the release gate), so a Node-version
# difference shows up before a release, not in it. ORCIE_CI_ANY_NODE=1 lets a container on another Node run the rest of the checks.
want=$(tr -d 'v\r\n ' < .nvmrc); have=$(node -p 'process.versions.node.split(".")[0]')
if [ "$have" != "$want" ]; then
  [ "${ORCIE_CI_ANY_NODE:-}" = 1 ] && echo "warning: Node $have, the release uses $want (.nvmrc); ORCIE_CI_ANY_NODE=1" >&2 || fail "Node $have, but the release Node is $want (.nvmrc); use it, or ORCIE_CI_ANY_NODE=1 for a dev run"
fi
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
# The clean-room gates (identity, provenance, deny list) are gone (owner, 2026-12-05, D64). The safety scan stays.
sha=$(git rev-parse HEAD)
# Two runs in worktrees of one clone share the ref store; a fetch at the same moment fails on the ref lock, so retry once.
git fetch -q origin main 2>/dev/null || { sleep 2; git fetch -q origin main; }
base=$(git merge-base origin/main HEAD)
# ORCIE_CI_BASE=<sha> runs the safety scan from an older commit; ORCIE_CI_BASE=root scans the whole history.
if [ "${ORCIE_CI_BASE:-}" = root ]; then
  base=root   # the whole history, first commit included (the owner's pre-launch scan)
elif [ -n "${ORCIE_CI_BASE:-}" ]; then
  git merge-base --is-ancestor "$ORCIE_CI_BASE" HEAD 2>/dev/null || fail "ORCIE_CI_BASE is not an ancestor of HEAD"
  base=$(git rev-parse "$ORCIE_CI_BASE")
fi
if [ "$base" != "$sha" ]; then
  bash tools/check-content.sh "$base" HEAD
fi

npm ci --ignore-scripts --silent
# #1717: the HR agent's "What Orcie can do now" list comes from docs/guide; a guide doc without its line, or a committed list
# the docs no longer give, fails here (the build below regenerates the file, so this check runs first).
node tools/gen-capabilities.mjs --check || fail "the HR capabilities list is stale or a guide doc has no hr-capability line"
node --test tools/gen-capabilities.test.mjs > /dev/null || fail "the capabilities generator's own tests failed"
node --test tools/orcie-external.test.mjs > /dev/null || fail "the external runner's session tests (tools/orcie-external.test.mjs) failed"
# Build from nothing: a stale dist/ left in this checkout (contract's, say) hides a missing build order or import that a clean
# checkout and a release build would hit. dist/ is untracked, so nothing of the commit is lost.
rm -rf packages/*/dist apps/*/dist
npm run -s build
npm run -s typecheck
# Owner 2026-12-22: with ORCIE_CI_RERUN_FAILED=1 (the autorelease sets it), a unit or e2e run that fails only in whole test files
# reruns those files alone, once (at most 5 files per step), and goes on only if every one passes. The files go on a
# "local CI reran alone and passed: ..." line before the pass line, for the release note, and such a run is not recorded in the
# CI ledger (docs/qa/ci-ledger.md), which keeps full passes only. A failure outside a test file (a crash, a build error) still fails.
rerun="${ORCIE_CI_RERUN_FAILED:-0}"; reran=""; tmp_ci=$(mktemp -d); trap 'rm -f "$lock"; rm -rf "$tmp_ci"' EXIT
if [ "$rerun" != 1 ]; then
  npm test -s
else
  { if npm test -s 2>&1; then rc=0; else rc=$?; fi; echo "$rc" > "$tmp_ci/units.rc"; } | tee "$tmp_ci/units.out"   # `if`: set -e would end the group at the failure
  if [ "$(cat "$tmp_ci/units.rc")" != 0 ]; then
    # " FAIL  test/x.test.ts > a > b" (or " FAIL  test/x.test.ts [ ... ]"): the file, relative to its package. npm -s prints no
    # package header, so the file reruns in every package that has it (a few test names repeat across packages).
    sed 's/\x1b\[[0-9;]*m//g' "$tmp_ci/units.out" | sed -En 's/^ FAIL  ([^ ]+\.(test|spec)\.[a-z]+).*/\1/p' | sort -u > "$tmp_ci/units.files"
    n=$(wc -l < "$tmp_ci/units.files" | tr -d ' ')
    { [ "$n" -ge 1 ] && [ "$n" -le 5 ]; } || fail "unit tests failed ($n failed files to rerun; 1 to 5 are rerun)"
    while read -r f; do
      found=0
      for ws in packages/* apps/*; do
        [ -f "$ws/$f" ] || continue; found=1
        echo "local CI: rerunning $ws/$f alone"
        (cd "$ws" && npx vitest run "$f" </dev/null) || fail "$ws/$f failed again when run alone"   # </dev/null: it must not read the rest of the list
        reran="$reran $ws/$f"
      done
      [ "$found" = 1 ] || fail "unit tests failed in $f, which no package has"
    done < "$tmp_ci/units.files"
  fi
fi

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
tools/test-check-content.sh || fail "the content check's own tests failed"
tools/test-ci-ledger.sh || fail "the CI ledger's own tests failed"
tools/test-e2e-guard.sh || fail "the e2e guard's own tests failed"
tools/test-e2e-shards.sh || fail "the e2e shard script's own tests failed"
tools/test-check-case-collisions.sh || fail "the case-collision check's own tests failed"
tools/check-case-collisions.sh || fail "two tracked files collide on a case-insensitive disk (a Mac); rename one"
# git status skips ignored files, so a stale src/x.js from a stray tsc run passes the dirty-tree check while vitest imports it
# instead of src/x.ts (lead #294). The vitest configs refuse it too.
node --test tools/stray-js.test.mjs > /dev/null || fail "the stale compiled file check's own tests failed"
node --test tools/test-tmp-guard.test.mjs > /dev/null || fail "the leftover temp folder guard's own tests failed (lead #428)"
node tools/stray-js.mjs || fail "stale compiled .js/.d.ts files sit next to their .ts sources; run node tools/stray-js.mjs --fix"
tools/test-check-test-imports.sh || fail "the test-import check's own tests failed"
tools/check-test-imports.sh || fail "a server test imports from outside its folder (#680); see the lines above"
tools/test-check-test-resolve.sh || fail "the test-resolve check's own tests failed"
node tools/check-test-resolve.mjs || fail "a test import does not resolve to one tracked file (QA-1 #916); see the lines above"
# byo-agents §9.8 [automapal-orcie-be-3]: core code names no agent vendor, and every /x/v1 route is in both protocol pages.
node --test tools/check-no-vendor.test.mjs > /dev/null || fail "the vendor-name check's own tests failed"
node tools/check-no-vendor.mjs || fail "core code names an agent vendor (byo-agents §9.8); see the lines above"
node --test tools/check-protocol-docs.test.mjs > /dev/null || fail "the protocol-docs check's own tests failed"
node tools/check-protocol-docs.mjs || fail "a /x/v1 route is missing from the protocol pages (byo-agents §9.8); see the lines above"
# #1631 gap 14 [automapal-orcie-frontend]: an agent connects from docs/ops/external-agents-protocol.md alone; its "Connect
# yourself" steps run as written (sh, curl, jq) against a test server from the build above: me, inbox, claim, working, progress, reply.
node --test tools/check-connect-from-docs.test.mjs > /dev/null || fail "the docs-alone connect check's own tests failed"
node tools/check-connect-from-docs.mjs || fail "an agent cannot connect from docs/ops/external-agents-protocol.md alone (#1631 gap 14); see the lines above"
[ ! -e tools/test-check-vm-units.sh ] || tools/test-check-vm-units.sh || fail "the VM unit check or its tests failed"
tools/test-check-links.sh || fail "the link check's own tests failed"
tools/test-check-notice-refs.sh || fail "the NOTICE reference check's own tests failed"
tools/test-fetch-ffmpeg.sh || fail "the ffmpeg fetch script's own tests failed"
tools/test-fetch-whisper-src.sh || fail "the whisper.cpp source fetch script's own tests failed"
tools/test-workflows.sh || fail "the workflows must stay workflow_dispatch only, pinned, and the templates must point to SECURITY.md"
tools/test-ci-pass-line.sh || fail "the pass-line builder's own tests failed"
tools/test-walk-226.sh || fail "the #226 walk script's own tests failed"
tools/test-build-sea.sh || fail "the server's single executable (tools/build-sea.sh, #643) did not build, print its version or start"
node --test tools/release-status.test.mjs > /dev/null || fail "the release-status tool's own tests failed"
node --test tools/site-downloads.test.mjs > /dev/null || fail "the site-downloads tool's own tests failed (#643)"
tools/test-release-site.sh || fail "the release site step's own tests failed (#845)"
node --test tools/test-changed.test.mjs > /dev/null || fail "the changed-code test picker's own tests failed"

if [ "${ORCIE_CI_E2E:-0}" = "1" ]; then
  if [ "$rerun" != 1 ]; then
    (ORCIE_E2E_STRICT=1 ORCIE_E2E_ALLOW_SKIP=containers,browser tools/e2e.sh)
  else
    { if (ORCIE_E2E_STRICT=1 ORCIE_E2E_ALLOW_SKIP=containers,browser tools/e2e.sh) 2>&1; then rc=0; else rc=$?; fi; echo "$rc" > "$tmp_ci/e2e.rc"; } | tee "$tmp_ci/e2e.out"
    if [ "$(cat "$tmp_ci/e2e.rc")" != 0 ]; then
      # "  ✘  704 [desktop] › tests/ui-live.spec.ts:113:3 › ...": the spec files. Each whole file reruns, not --last-failed: a serial
      # file's later tests need the earlier ones (3729c48: --last-failed ran ui-live's 113 and then 157 without its setup).
      sed 's/\x1b\[[0-9;]*m//g' "$tmp_ci/e2e.out" | sed -En 's/^ *✘ +[0-9]+ \[[^]]*\] › (tests\/[^ :]+\.spec\.ts):.*/\1/p' | sort -u > "$tmp_ci/e2e.files"
      n=$(wc -l < "$tmp_ci/e2e.files" | tr -d ' ')
      { [ "$n" -ge 1 ] && [ "$n" -le 5 ]; } || fail "e2e failed ($n failed spec files to rerun; 1 to 5 are rerun)"
      echo "local CI: rerunning the failed e2e spec files alone: $(tr '\n' ' ' < "$tmp_ci/e2e.files")"
      # shellcheck disable=SC2046 # the spec paths have no spaces
      (ORCIE_E2E_STRICT=1 ORCIE_E2E_ALLOW_SKIP=containers,browser tools/e2e.sh $(cat "$tmp_ci/e2e.files")) || fail "e2e failed again when the failed spec files ran alone"
      reran="$reran $(sed 's#^#packages/e2e/#' "$tmp_ci/e2e.files" | tr '\n' ' ')"
    fi
  fi
  npm run -s test:browser -w @orcie/cloud   # the cloud's pages in a real Chromium (form-action and Origin rules fetch ignores)
fi

[ -z "$(git status --porcelain)" ] || fail "the run changed tracked files"
[ "$(git rev-parse HEAD)" = "$sha" ] || fail "HEAD moved during the run (was $sha); nothing is proven for either commit"
line=$(tools/ci-pass-line.sh "$sha" "$base")
# A full Mac run with e2e goes into the CI ledger (docs/qa/ci-ledger.md); the pass line stays the last line printed.
if [ -z "$reran" ] && [ "${ORCIE_CI_E2E:-0}" = "1" ] && [ -z "${ORCIE_CI_BASE:-}" ] && [ -x tools/ci-ledger.sh ]; then tools/ci-ledger.sh record "$sha" "$line" || true; fi
if [ -n "$reran" ]; then echo "local CI reran alone and passed:$reran"; fi
echo "$line"
