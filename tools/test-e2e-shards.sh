#!/usr/bin/env bash
# Tests for the shards in tools/e2e.sh [automapal-orcie-be-2] (lead #225). Run by local-ci.sh. The script runs from a copy in a
# scratch checkout with fake npx/npm on PATH, so nothing real is built or served and the real test-results are not touched.
set -uo pipefail
cd "$(dirname "$0")/.."
t="$(mktemp -d)"; trap 'rm -rf "$t"' EXIT
fail() { echo "e2e-shards test FAILED: $*" >&2; exit 1; }
r="$t/root"; mkdir -p "$r/tools" "$r/packages/e2e" "$t/bin"
cp tools/e2e.sh "$r/tools/e2e.sh"
# Each fake Playwright run writes its arguments and the env a shard depends on to calls/<n>; FAIL_SHARD makes that shard fail
# with a Playwright-style failed-test line.
cat > "$t/bin/npx" <<'EOF'
#!/usr/bin/env bash
n=$$
{ echo "args=$*"; for v in ORCIE_PORT ORCIE_EXTERNAL_PORT ORCIE_PEER_PORT ORCIE_E2E_DATA_DIR ORCIE_DATA_DIR ORCIE_DEV_NO_BUILD ORCIE_DOCKER_NAMESPACE PWTEST_CACHE_DIR; do echo "$v=${!v:-}"; done; } > "$CALLS/$n"
case "$*" in *"--shard=${FAIL_SHARD:-x}/"*) echo "  ✘  3 [desktop] › tests/peers.spec.ts:10:1 › a peer"; exit 1 ;; esac
echo "  1 passed"
EOF
printf '#!/usr/bin/env bash\necho "$*" >> "$BUILDS"\n' > "$t/bin/npm"
chmod +x "$t/bin/npx" "$t/bin/npm"
run() { rm -rf "$t/calls"; mkdir "$t/calls"; : > "$t/builds"; env PATH="$t/bin:$PATH" CALLS="$t/calls" BUILDS="$t/builds" ORCIE_E2E_NO_GUARD=1 ORCIE_E2E_PROC_LIMIT=unlimited "$@" "$r/tools/e2e.sh" > "$t/out" 2>&1; }
run_args() { rm -rf "$t/calls"; mkdir "$t/calls"; : > "$t/builds"; env PATH="$t/bin:$PATH" CALLS="$t/calls" BUILDS="$t/builds" ORCIE_E2E_NO_GUARD=1 ORCIE_E2E_PROC_LIMIT=unlimited "$r/tools/e2e.sh" "$@" > "$t/out" 2>&1; }
calls() { ls "$t/calls" | wc -l | tr -d ' '; }

# Bad settings are refused before anything runs.
run ORCIE_E2E_SHARDS=4; [ $? = 2 ] && [ "$(calls)" = 0 ] || fail "4 shards were not refused"
run ORCIE_E2E_PORT_BASE=x; [ $? = 2 ] || fail "a non-numeric port base was not refused"
run ORCIE_E2E_PORT_BASE=8088; [ $? = 2 ] && grep -q 8089 "$t/out" || fail "a port range over 8089 was not refused"
run ORCIE_E2E_PORT_BASE=8089 ORCIE_E2E_SHARDS=2; [ $? = 2 ] || fail "port base 8089 was not refused"

# Default: one build of each package, then 3 shards with nothing shared.
run; rc=$?; [ $rc = 0 ] || fail "the default run failed ($rc): $(cat "$t/out")"
[ "$(calls)" = 3 ] || fail "expected 3 Playwright runs, got $(calls)"
[ "$(grep -c '^run build -w' "$t/builds")" = 4 ] || fail "the packages were not built once each: $(cat "$t/builds")"
for i in 1 2 3; do
  f=$(grep -l -- "--shard=$i/3 " "$t/calls"/*) || fail "no run for shard $i/3"
  grep -qx "args=playwright test --shard=$i/3 --output=test-results/s$i" "$f" || fail "shard $i args: $(head -1 "$f")"
  grep -qx "ORCIE_PORT=$((8089 + i))" "$f" || fail "shard $i UI port"
  grep -qx "ORCIE_EXTERNAL_PORT=$((7781 + 10 * i))" "$f" || fail "shard $i external port"
  grep -qx "ORCIE_PEER_PORT=$((7783 + 10 * i))" "$f" || fail "shard $i peer port"
  grep -qx "ORCIE_E2E_DATA_DIR=.data/e2e-s$i" "$f" && grep -qx "ORCIE_DATA_DIR=.data/e2e-s$i" "$f" || fail "shard $i data folder"
  grep -qx "ORCIE_DEV_NO_BUILD=1" "$f" || fail "shard $i would build again"
  grep -qx "ORCIE_DOCKER_NAMESPACE=e2e-s$i" "$f" || fail "shard $i Docker namespace"
  grep -qx "PWTEST_CACHE_DIR=$r/node_modules/.cache/orcie-pw/s$i" "$f" || fail "shard $i compiled-test cache: $(grep PWTEST "$f")"
done
grep -q "3 shards in .*all passed" "$t/out" || fail "no all-passed summary"

# A failed shard fails the run, and its failed-test line is printed unprefixed so local-ci.sh can rerun that file.
run FAIL_SHARD=2; [ $? = 1 ] || fail "a failed shard did not fail the run"
grep -q "shard 2/3: FAILED" "$t/out" && grep -q "shard 1/3: passed" "$t/out" || fail "the shard results are not reported"
[ "$(sed -En 's/^ *✘ +[0-9]+ \[[^]]*\] › (tests\/[^ :]+\.spec\.ts):.*/\1/p' "$t/out")" = tests/peers.spec.ts ] || fail "local-ci.sh can't read the failed file"

# Two shards and another port base; with arguments, or one shard, or a reused server, it is one Playwright run as before.
run ORCIE_E2E_SHARDS=2 ORCIE_E2E_PORT_BASE=9000; [ $? = 0 ] && [ "$(calls)" = 2 ] && grep -qx "ORCIE_PORT=9001" "$t/calls"/* || fail "2 shards from 9000"
run ORCIE_E2E_SHARDS=2 ORCIE_E2E_PORT_BASE=8080; [ $? = 0 ] || fail "8080-8081 was refused"
for v in "" ORCIE_E2E_SHARDS=1 ORCIE_E2E_REUSE=1; do
  if [ -z "$v" ]; then run_args tests/a.spec.ts; rc=$?; want="args=playwright test tests/a.spec.ts"; else run "$v"; rc=$?; want="args=playwright test"; fi
  [ $rc = 0 ] && [ "$(calls)" = 1 ] && grep -qx "$want" "$t/calls"/* && [ ! -s "$t/builds" ] || fail "'${v:-a named file}' did not run one Playwright as before: $(cat "$t/calls"/* 2>/dev/null)"
  grep -qx "ORCIE_PORT=" "$t/calls"/* || fail "'${v:-a named file}' set a shard port"
done
# A low process limit (like this Linux box's 256-pid cgroup) runs one shard and says why; ORCIE_E2E_SHARDS still overrides, and
# a limit at the threshold keeps 3.
run ORCIE_E2E_PROC_LIMIT=256; [ $? = 0 ] && [ "$(calls)" = 1 ] && grep -qx "args=playwright test" "$t/calls"/* && grep -q "allows 256 processes" "$t/out" || fail "a 256-process limit did not fall back to 1 shard: $(cat "$t/out")"
run ORCIE_E2E_PROC_LIMIT=256 ORCIE_E2E_SHARDS=3; [ $? = 0 ] && [ "$(calls)" = 3 ] || fail "ORCIE_E2E_SHARDS=3 did not override a low limit"
run ORCIE_E2E_PROC_LIMIT=2048; [ $? = 0 ] && [ "$(calls)" = 3 ] && ! grep -q "processes" "$t/out" || fail "a 2048-process limit fell back"
# With no stand-in the limit is measured: here it must give a number or unlimited and run, with or without the fallback.
rm -rf "$t/calls"; mkdir "$t/calls"; : > "$t/builds"
env -u ORCIE_E2E_PROC_LIMIT PATH="$t/bin:$PATH" CALLS="$t/calls" BUILDS="$t/builds" ORCIE_E2E_NO_GUARD=1 "$r/tools/e2e.sh" > "$t/out" 2>&1 || fail "the measured-limit run failed: $(cat "$t/out")"
# A low process cap (a container's pids.max of 256) falls back to one shard and says why; ORCIE_E2E_SHARDS still overrides.
run ORCIE_E2E_PROC_LIMIT=256; [ $? = 0 ] && [ "$(calls)" = 1 ] && grep -qx "args=playwright test" "$t/calls"/* && [ ! -s "$t/builds" ] || fail "a 256-process cap did not fall back to one shard: $(cat "$t/out")"
grep -q "allows 256 processes.*running 1" "$t/out" || fail "the fallback did not say why: $(cat "$t/out")"
run ORCIE_E2E_PROC_LIMIT=256 ORCIE_E2E_SHARDS=3; [ $? = 0 ] && [ "$(calls)" = 3 ] || fail "ORCIE_E2E_SHARDS=3 did not override the low cap"
run ORCIE_E2E_PROC_LIMIT=4096; [ $? = 0 ] && [ "$(calls)" = 3 ] || fail "a 4096-process cap did not run 3 shards"
echo "e2e-shards tests passed"
