#!/usr/bin/env bash
# Inside the runner (tools/local-ci-docker.sh): the five jobs ci.yml ran on real Docker, step for step, with the same
# "must run, never skip" checks. DOCKER_HOST is a throwaway engine of its own (docker-in-docker), never the owner's.
set -euo pipefail
cd /work/src
export TMPDIR=/work/tmp RUNNER_TEMP=/work/tmp
mkdir -p "$TMPDIR"
arch=$(uname -m); case "$arch" in x86_64) carch=x64 ;; aarch64) carch=arm64 ;; *) echo "unsupported architecture $arch" >&2; exit 1 ;; esac
other=$([ "$carch" = x64 ] && echo arm64 || echo x64)
step() { printf '\n==== %s\n' "$*"; }
fail() { echo "docker CI FAILED: $*" >&2; exit 1; }

step "install and build"
npm ci --ignore-scripts --silent
npm run -s build

step "docker-decoy (D34 decoy on real Docker)"
docker pull -q alpine:3.20@sha256:d9e853e87e55526f6b2917df91a2115c36dd7c696a35be12163d44e6e2a4b6bc >/dev/null
(cd packages/e2e && ORCIE_E2E_REUSE=1 ORCIE_E2E_STRICT=1 npx playwright test decoy.spec.ts --project=desktop --reporter=list 2>&1 | tee /tmp/decoy.log; test "${PIPESTATUS[0]}" -eq 0) || fail "decoy run failed"
grep -q "2 passed" /tmp/decoy.log && ! grep -qE "skipped|failed" /tmp/decoy.log || fail "decoy test did not run and pass"

step "hook-test (D39, pinned CLI, fake API)"
node --test --test-reporter=tap packages/agent/hook-ci/run.mjs 2>&1 | tee /tmp/hook.log || true
# Every case that isn't a todo passes (7 before the ToolSearch case, 8 with it): no case may be skipped.
tests=$(sed -n 's/^# tests \([0-9]*\)$/\1/p' /tmp/hook.log); todo=$(sed -n 's/^# todo \([0-9]*\)$/\1/p' /tmp/hook.log)
grep -q "^# pass $((tests - todo))$" /tmp/hook.log && [ "$((tests - todo))" -ge 7 ] || fail "expected every non-todo hook case to pass (at least 7)"
grep -q "^# fail 0$" /tmp/hook.log || fail "hook cases failed"

step "codex-gate (P1: pinned Codex CLI, offline Responses mock)"
. tools/versions.env
bin=$(tools/fetch-codex.sh "$carch" "$RUNNER_TEMP/codex")
tools/fetch-codex.sh "$other" "$RUNNER_TEMP/codex-$other" >/dev/null   # the other architecture's pin is checked too
"$bin" --version | grep -qx "codex-cli ${CODEX_VERSION}" || fail "unexpected Codex version"
export CODEX_BIN="$bin"
(cd packages/agent && CODEX_REQUIRED=1 npx vitest run test/codex-mock --reporter=verbose 2>&1 | tee /tmp/codex-gate.log; test "${PIPESTATUS[0]}" -eq 0) || fail "Codex entry cases failed"
grep -qiE "skipped|todo" /tmp/codex-gate.log && fail "a Codex gate case was skipped"
(cd packages/agent && CODEX_STRACE="$(command -v strace)" npx vitest run test/codex.test.ts --reporter=verbose 2>&1 | sed 's/\x1b\[[0-9;]*m//g' | tee /tmp/codex-runner.log; test "${PIPESTATUS[0]}" -eq 0) || fail "Codex runner cases failed"
grep -q "with the real Codex CLI against the mock" /tmp/codex-runner.log || fail "the real-CLI case did not run"
grep -q "✓.*connects nowhere but loopback" /tmp/codex-runner.log || fail "the outbound-connection case did not run and pass"
grep -q "✓.*memories are off" /tmp/codex-runner.log || fail "the memories case did not run and pass"
grep -qiE "skipped" /tmp/codex-runner.log && fail "a Codex runner case was skipped"
gcc -O2 -Wall -Wextra -Werror -o "$RUNNER_TEMP/exec-reaper" packages/agent/reaper/reaper.c
(cd packages/agent && EXEC_REAPER="$RUNNER_TEMP/exec-reaper" npx vitest run test/exec.test.ts --reporter=verbose 2>&1 | tee /tmp/exec-reaper.log; test "${PIPESTATUS[0]}" -eq 0) || fail "exec-reaper cases failed"
grep -qiE "skipped|todo" /tmp/exec-reaper.log && fail "an exec-reaper case was skipped"
out=$(docker run --rm --user 1000:1000 --cap-drop ALL --security-opt no-new-privileges --read-only \
  alpine:3.20@sha256:d9e853e87e55526f6b2917df91a2115c36dd7c696a35be12163d44e6e2a4b6bc unshare -U true 2>&1) \
  && fail "user namespaces are now allowed in the hardened container: re-check Codex's sandbox (row P)"
echo "$out" | grep -q "Operation not permitted" || fail "unshare failed for another reason: $out"
npm run -s build
sudo tools/install-codex-requirements.sh "$PWD/packages/agent/dist"
(cd packages/agent && CODEX_SYSTEM_HOOK=1 npx vitest run test/codex-system-hook.test.ts --reporter=verbose 2>&1 | tee /tmp/codex-syshook.raw; test "${PIPESTATUS[0]}" -eq 0) || fail "system-hook cases failed"
sed 's/\x1b\[[0-9;]*m//g' /tmp/codex-syshook.raw > /tmp/codex-syshook.log
grep -qE "Tests +3 passed" /tmp/codex-syshook.log || fail "expected exactly 3 passing system-hook cases"
grep -qiE "skipped" /tmp/codex-syshook.log && fail "a system-hook case was skipped"

step "codex-image (builds; uid 1000 can't change the hook, its script, Codex or PATH)"
docker build -q -f packages/agent/Dockerfile.codex -t orcie-agent-codex:ci . >/dev/null
packages/agent/test/codex-image-check.sh orcie-agent-codex:ci

step "release-package"
scripts/package-release.sh 0.0.0-ci "$RUNNER_TEMP/pkg"
tools/check-release-package.sh "$RUNNER_TEMP/pkg"

echo "JOBS PASSED ($carch)"
