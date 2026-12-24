#!/usr/bin/env bash
# Smoke test for tools/build-sea.sh (#643 step 1) [automapal-orcie-be-4], run by tools/local-ci.sh after the build: it builds the
# single executable from the built server dist, checks --version and an unknown argument, then starts the binary and waits for
# GET /api/health. Linux only (the script builds Linux binaries only); elsewhere it says so and passes.
set -uo pipefail
cd "$(dirname "$0")/.."
[ "$(uname -s)" = Linux ] || { echo "test-build-sea: skipped, not Linux"; exit 0; }
t=$(mktemp -d); pid=
trap '[ -z "$pid" ] || kill "$pid" 2>/dev/null; rm -rf "$t"' EXIT
fails=0
no() { echo "build-sea test FAILED: $*"; fails=1; }

# The script refuses a dist without main.js.
mkdir -p "$t/nodist"
ORCIE_SEA_DIST="$t/nodist" tools/build-sea.sh "$t/out-nodist" >"$t/nodist.log" 2>&1 && no "it built from a dist without main.js"
grep -q "no $t/nodist/main.js" "$t/nodist.log" || no "a dist without main.js was not named: $(cat "$t/nodist.log")"

tools/build-sea.sh "$t/out" >"$t/build.log" 2>&1 || { cat "$t/build.log"; echo "build-sea test FAILED: the build failed"; exit 1; }
case "$(uname -m)" in x86_64) arch=x64 ;; *) arch=arm64 ;; esac
bin="$t/out/orcie-server-linux-$arch"
[ -x "$bin" ] || { echo "build-sea test FAILED: no $bin"; exit 1; }

if [ -f RELEASE ]; then
  v=$(sed -n 1p RELEASE | tr -d '\r'); c=$(sed -n 2p RELEASE | tr -d '\r'); want="orcie $v${c:+ (built from ${c:0:7})}"
else
  want="orcie dev (built from $(git rev-parse --short=7 HEAD))"
fi
for a in --version -v version; do
  got=$("$bin" "$a" 2>&1); rc=$?
  [ "$rc" = 0 ] && [ "$got" = "$want" ] || no "'$a' gave '$got' (exit $rc), want '$want'"
done
"$bin" --serve >"$t/arg.log" 2>&1; rc=$?
[ "$rc" = 2 ] && grep -q "unknown argument '--serve'" "$t/arg.log" || no "an unknown argument gave exit $rc: $(cat "$t/arg.log")"

# It starts: a free port, its own data folder, nothing outward (no peer or external host, no update check), from a folder
# outside the checkout.
port=$(node -e 'const s=require("node:net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
mkdir -p "$t/run"
(cd "$t/run" && exec env ORCIE_DATA_DIR="$t/data" ORCIE_HOST=127.0.0.1 ORCIE_PORT="$port" ORCIE_PEER_HOST=off ORCIE_EXTERNAL_HOST=off \
  ORCIE_NO_UPDATE_CHECK=1 "$bin") >"$t/server.log" 2>&1 &
pid=$!
up=
for _ in $(seq 1 60); do
  kill -0 "$pid" 2>/dev/null || break
  if [ "$(curl -fsS --max-time 2 "http://127.0.0.1:$port/api/health" 2>/dev/null)" = '{"ok":true}' ]; then up=1; break; fi
  node -e 'setTimeout(()=>{},500)'
done
[ -n "$up" ] || no "the binary did not answer /api/health within 30s: $(head -c 2000 "$t/server.log")"
kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null; pid=

[ "$fails" = 0 ] && echo "build-sea tests passed ($(wc -c < "$bin" | tr -d ' ') bytes, linux-$arch)"
exit "$fails"
