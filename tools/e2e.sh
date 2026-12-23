#!/usr/bin/env bash
# Runs the e2e suite with a compiled-test cache of its own for this checkout (lead, 2026-12-08). Several worktrees and agents
# run e2e on one machine; a shared Playwright cache is the likely cause of "did not expect test() to be called here" load
# errors. Playwright picks its cache folder before it reads the config, so it has to be set here, before it starts.
# Usage: tools/e2e.sh [playwright test arguments]   (the usual ORCIE_* variables pass through)
#
# Shards [automapal-orcie-be-2] (lead #225, owner ask in #3303: release e2e well under 15 min). With no arguments the whole
# suite runs as ORCIE_E2E_SHARDS (default 3, or 1 under a low process limit; at most 3) Playwright shards at once, each niced, with its own server, data folder
# (.data/e2e-s<i>), ports, Docker namespace, test-results folder and compiled-test cache, so no two shards share anything a
# test writes. The web client and server are built once first. Every spec file still runs (Playwright splits them across the
# shards) and the run fails when any shard fails. Each shard's output is printed whole when it is done, so a failed test's
# "✘ ... › tests/<file>.spec.ts" line reads as before (local-ci.sh reruns those files). Ports: UI ORCIE_E2E_PORT_BASE+i-1
# (default 8090, 8091, 8092; 8089 is someone else's on the release Mac), external 7791/7801/7811, peer 7793/7803/7813.
# With arguments (named spec files, -c another config, --grep ...), or ORCIE_E2E_SHARDS=1, or ORCIE_E2E_REUSE=1, it runs one
# Playwright as before.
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

# Each shard runs a server and Chromium, a few hundred processes and threads, so with no ORCIE_E2E_SHARDS a box with a low
# limit (`ulimit -u`, or a cgroup pids.max as on Linux CI hosts with 256) runs one shard and says why (lead review, #3303).
# ORCIE_E2E_PROC_LIMIT stands in for the measured limit (tests).
proc_limit() {
  local lim best=unlimited f
  for lim in "$(ulimit -u 2>/dev/null)" $(for f in /sys/fs/cgroup/pids.max /sys/fs/cgroup/pids/pids.max; do [ -r "$f" ] && cat "$f"; done); do
    case "$lim" in ''|*[!0-9]*) continue ;; esac
    if [ "$best" = unlimited ] || [ "$lim" -lt "$best" ]; then best=$lim; fi
  done
  echo "$best"
}
min_procs=2048
if [ -n "${ORCIE_E2E_SHARDS:-}" ]; then shards=$ORCIE_E2E_SHARDS; else
  shards=3; lim="${ORCIE_E2E_PROC_LIMIT:-$(proc_limit)}"
  if [ "$#" -eq 0 ] && [ "${ORCIE_E2E_REUSE:-}" != 1 ] && [ "$lim" != unlimited ] && [ "$lim" -lt "$min_procs" ]; then
    echo "e2e: this machine allows $lim processes (under $min_procs), too few for 3 shards; running 1 (set ORCIE_E2E_SHARDS to override)"
    shards=1
  fi
fi
case "$shards" in 1|2|3) ;; *) echo "e2e: ORCIE_E2E_SHARDS must be 1, 2 or 3 (at most 3 at once on one machine), not '$shards'" >&2; exit 2 ;; esac
if [ "$#" -gt 0 ] || [ "$shards" = 1 ] || [ "${ORCIE_E2E_REUSE:-}" = 1 ]; then
  npx playwright test "$@"
  exit
fi

base="${ORCIE_E2E_PORT_BASE:-8090}"
case "$base" in ''|*[!0-9]*) echo "e2e: ORCIE_E2E_PORT_BASE must be a port number" >&2; exit 2 ;; esac
if [ "$base" -le 8089 ] && [ $((base + shards - 1)) -ge 8089 ]; then echo "e2e: the shard ports would take 8089, which is in use on the release Mac; pick another ORCIE_E2E_PORT_BASE" >&2; exit 2; fi

echo "e2e: building once for $shards shards"
for w in @orcie/contract @orcie/relay @orcie/web @orcie/server; do
  (cd "$root" && nice -n 10 npm run build -w "$w" >/dev/null) || { echo "e2e: the build of $w failed" >&2; exit 1; }
done

logs="$root/packages/e2e/test-results/shards"
rm -rf "$logs" && mkdir -p "$logs"
pids=""
stop_shards() { for p in $pids; do kill "$p" 2>/dev/null || true; done; }
trap 'stop_shards; exit 130' INT TERM
start=$(date +%s)
i=1
while [ "$i" -le "$shards" ]; do
  (
    export ORCIE_PORT=$((base + i - 1)) ORCIE_EXTERNAL_PORT=$((7791 + 10 * (i - 1))) ORCIE_PEER_PORT=$((7793 + 10 * (i - 1)))
    # The config deletes and serves ORCIE_E2E_DATA_DIR; the specs read the same folder as ORCIE_DATA_DIR.
    export ORCIE_E2E_DATA_DIR=".data/e2e-s$i" ORCIE_DATA_DIR=".data/e2e-s$i" ORCIE_DEV_NO_BUILD=1
    export ORCIE_DOCKER_NAMESPACE="${ORCIE_DOCKER_NAMESPACE:-e2e}-s$i"
    export PWTEST_CACHE_DIR="$PWTEST_CACHE_DIR/s$i" PLAYWRIGHT_TRANSFORM_CACHE_DIR="$PLAYWRIGHT_TRANSFORM_CACHE_DIR/s$i"
    exec nice -n 10 npx playwright test --shard="$i/$shards" --output="test-results/s$i"
  ) > "$logs/shard-$i.log" 2>&1 &
  pids="$pids $!"
  i=$((i + 1))
done

failed=0; i=1
for p in $pids; do
  if wait "$p"; then rc=0; else rc=$?; failed=1; fi
  echo "===== e2e shard $i/$shards ====="
  cat "$logs/shard-$i.log"
  echo "===== e2e shard $i/$shards: $([ "$rc" = 0 ] && echo passed || echo "FAILED (exit $rc)") after $(( $(date +%s) - start ))s ====="
  i=$((i + 1))
done
echo "e2e: $shards shards in $(( $(date +%s) - start ))s: $([ "$failed" = 0 ] && echo all passed || echo "a shard FAILED")"
exit "$failed"
