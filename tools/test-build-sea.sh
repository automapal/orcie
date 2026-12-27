#!/usr/bin/env bash
# Smoke test for tools/build-sea.sh (#643) [automapal-orcie-be-4], run by tools/local-ci.sh after the build: it builds the single
# executable from the built server dist and web UI, checks --version, an unknown command, the CLI (help, __entry, __hook, upgrade),
# a darwin target without its node binary, starts the binary as the server and waits for GET /api/health and the web UI it carries,
# then runs `orcie up` / `status` / `down` from the binary in fake mode (the CLI starting the server through `__entry main`).
# ORCIE_SEA_NODE picks the Node it is made from (24, or 26 and newer: the ES module main). Linux only; elsewhere it says so and passes.
set -uo pipefail
cd "$(dirname "$0")/.."
[ "$(uname -s)" = Linux ] || { echo "test-build-sea: skipped, not Linux"; exit 0; }
t=$(mktemp -d); pid=
trap '[ -z "$pid" ] || kill "$pid" 2>/dev/null; [ -z "${upd:-}" ] || cli down >/dev/null 2>&1; rm -rf "$t"' EXIT
fails=0
no() { echo "build-sea test FAILED: $*"; fails=1; }

# The script refuses a dist without main.js.
mkdir -p "$t/nodist"
ORCIE_SEA_DIST="$t/nodist" tools/build-sea.sh "$t/out-nodist" >"$t/nodist.log" 2>&1 && no "it built from a dist without main.js"
grep -q "no $t/nodist/main.js" "$t/nodist.log" || no "a dist without main.js was not named: $(cat "$t/nodist.log")"

# A darwin binary built here needs that platform's node binary.
ORCIE_SEA_TARGET=darwin-arm64 tools/build-sea.sh "$t/out-darwin" >"$t/darwin.log" 2>&1 && no "it built a darwin binary without ORCIE_SEA_TARGET_NODE"
grep -q "needs ORCIE_SEA_TARGET_NODE" "$t/darwin.log" || no "a darwin build without its node binary was not refused: $(cat "$t/darwin.log")"
ORCIE_SEA_TARGET=darwin-arm64 ORCIE_SEA_TARGET_NODE="$(command -v "${ORCIE_SEA_NODE:-node}")" tools/build-sea.sh "$t/out-darwin" >"$t/darwin.log" 2>&1 \
  && no "it built a darwin binary from a Linux node"
grep -q "not a 64-bit Mach-O" "$t/darwin.log" || no "a Linux node as the darwin one was not refused: $(cat "$t/darwin.log")"

# From a release's dist (scripts/bundle-server.mjs, as package-release.sh makes it), whose scripts carry their own createRequire
# banner: the binary starts (#643 step 4's end-to-end check, where a Node 26 build of it failed on a doubly declared name).
mkdir -p "$t/rel"
if node scripts/bundle-server.mjs "$t/rel" >"$t/bundle.log" 2>&1; then
  if ORCIE_SEA_DIST="$t/rel/packages/server/dist" tools/build-sea.sh "$t/out-rel" >"$t/rel.log" 2>&1; then
    got=$("$t"/out-rel/orcie-server-linux-* --version 2>&1); rc=$?
    [ "$rc" = 0 ] && case "$got" in "orcie "*) true ;; *) false ;; esac || no "from a release's dist, --version gave '$got' (exit $rc)"
    "$t"/out-rel/orcie-server-linux-* help >"$t/rel-help.log" 2>&1 && grep -q "Usage" "$t/rel-help.log" \
      || no "from a release's dist, help failed: $(head -c 2000 "$t/rel-help.log")"
  else no "the build from a release's dist failed: $(cat "$t/rel.log")"; fi
else no "scripts/bundle-server.mjs failed: $(cat "$t/bundle.log")"; fi
rm -rf "$t/rel" "$t/out-rel"

tools/build-sea.sh "$t/out" >"$t/build.log" 2>&1 || { cat "$t/build.log"; echo "build-sea test FAILED: the build failed"; exit 1; }
case "$(uname -m)" in x86_64) arch=x64 ;; *) arch=arm64 ;; esac
bin="$t/out/orcie-server-linux-$arch"
noenv="$t/no-server.env"   # not a server install, whatever this host is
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
# #4857 [automapal-orcie-be-4]: --release prints the RELEASE it was built with (install.sh writes it beside the binary); a
# checkout's build has none, and says so.
got=$("$bin" --release 2>&1); rc=$?
if [ -f RELEASE ]; then
  [ "$rc" = 0 ] && [ "$got" = "$(printf '%s\n%s' "$v" "$c")" ] || no "--release gave '$got' (exit $rc), want RELEASE's '$v' and '$c'"
else
  [ "$rc" = 1 ] && [ "$got" = "orcie: this binary carries no RELEASE (not a release build)" ] || no "--release with no RELEASE gave '$got' (exit $rc)"
fi
"$bin" --serve >"$t/arg.log" 2>&1; rc=$?
[ "$rc" = 2 ] && grep -q "unknown command '--serve'" "$t/arg.log" || no "an unknown argument gave exit $rc: $(cat "$t/arg.log")"
"$bin" __entry nope >"$t/arg.log" 2>&1; rc=$?
[ "$rc" = 2 ] && grep -q "no bundle 'nope'" "$t/arg.log" || no "__entry nope gave exit $rc: $(cat "$t/arg.log")"
"$bin" help >"$t/help.log" 2>&1; rc=$?
[ "$rc" = 0 ] && grep -q "Usage" "$t/help.log" || no "help gave exit $rc: $(head -c 2000 "$t/help.log")"
"$bin" __hook rel.cjs >"$t/arg.log" 2>&1; rc=$?
[ "$rc" = 2 ] && grep -q "absolute path" "$t/arg.log" || no "__hook with a relative path gave exit $rc: $(cat "$t/arg.log")"
# A host agent's Claude Code hook: a CommonJS file from disk, with its arguments and stdin, as under node.
printf 'let i="";process.stdin.on("data",(d)=>i+=d).on("end",()=>{console.log(JSON.stringify([process.argv.slice(2),i,require("node:path").basename(__filename)]));process.exit(3)});\n' > "$t/hook.cjs"
got=$(echo in | "$bin" __hook "$t/hook.cjs" a b 2>&1); rc=$?
[ "$rc" = 3 ] && [ "$got" = '[["a","b"],"in\n","hook.cjs"]' ] || no "__hook gave '$got' (exit $rc)"
ORCIE_SERVER_ENV_FILE="$noenv" "$bin" upgrade >"$t/arg.log" 2>&1; rc=$?
[ "$rc" = 1 ] && grep -q "is for a server install" "$t/arg.log" || no "upgrade gave exit $rc: $(cat "$t/arg.log")"
# A CLI script by its bundle name, as Orcie starts its own scripts: the update check, which with no data folder does nothing.
"$bin" __entry cli/update-check >"$t/uc.log" 2>&1; rc=$?
[ "$rc" = 0 ] || no "__entry cli/update-check gave exit $rc: $(head -c 2000 "$t/uc.log")"

# It starts: a free port, its own data folder, nothing outward (no peer or external host, no update check), from a folder
# outside the checkout.
port=$(node -e 'const s=require("node:net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
mkdir -p "$t/run"
(cd "$t/run" && exec env ORCIE_DATA_DIR="$t/data" ORCIE_HOST=127.0.0.1 ORCIE_PORT="$port" ORCIE_PEER_HOST=off ORCIE_EXTERNAL_HOST=off \
  ORCIE_NO_UPDATE_CHECK=1 ORCIE_SERVER_ENV_FILE="$noenv" XDG_CACHE_HOME="$t/cache" "$bin") >"$t/server.log" 2>&1 &
pid=$!
up=
for _ in $(seq 1 60); do
  kill -0 "$pid" 2>/dev/null || break
  if [ "$(curl -fsS --max-time 5 "http://127.0.0.1:$port/api/health" 2>/dev/null)" = '{"ok":true}' ]; then up=1; break; fi
  node -e 'setTimeout(()=>{},500)'
done
[ -n "$up" ] || no "the binary did not answer /api/health within 30s: $(head -c 2000 "$t/server.log")"
# The web UI it carries, written to the cache folder once and served.
curl -fsS --max-time 10 "http://127.0.0.1:$port/" 2>/dev/null | cmp -s - apps/web/dist/index.html || no "GET / is not the web UI's index.html: $(head -c 2000 "$t/server.log")"
ls "$t"/cache/automapal-orcie/web/*/.complete >/dev/null 2>&1 || no "the web UI was not written to the cache folder"
kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null; pid=

# The CLI in the binary: `up` in fake mode (no Docker) starts the server from the binary itself, `status` sees it, `down` stops it.
port2=$(node -e 'const s=require("node:net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
mkdir -p "$t/data2" "$t/home" "$t/config" && chmod 700 "$t/data2"
printf '{"version":1,"port":%s,"mode":"fake","image":"orcie-agent:1","model":"m"}' "$port2" > "$t/data2/settings.json"
cli() { (cd "$t/run" && exec env -i PATH="$PATH" HOME="$t/home" XDG_CONFIG_HOME="$t/config" TMPDIR="${TMPDIR:-/tmp}" ORCIE_DATA_DIR="$t/data2" \
  XDG_CACHE_HOME="$t/cache2" ORCIE_SERVER_ENV_FILE="$noenv" ORCIE_WORKSPACE=default ORCIE_NO_UPDATE_CHECK=1 ORCIE_PEER_HOST=off ORCIE_EXTERNAL_HOST=off "$bin" "$@"); }
upd=1; cli up >"$t/up.log" 2>&1 || no "orcie up from the binary failed: $(head -c 2000 "$t/up.log")"
# health: the first answer of a few tries (10s each), as the first start's check; gone: no answer within a few tries after down.
health() { for _ in 1 2 3 4 5 6; do
  [ "$(curl -fsS --max-time 10 "http://127.0.0.1:$1/api/health" 2>/dev/null)" = '{"ok":true}' ] && return 0; node -e 'setTimeout(()=>{},500)'; done; return 1; }
gone() { for _ in 1 2 3 4 5 6; do
  curl -fsS --max-time 10 "http://127.0.0.1:$1/api/health" >/dev/null 2>&1 || return 0; node -e 'setTimeout(()=>{},500)'; done; return 1; }
health "$port2" || no "after up, nothing answered on $port2: $(head -c 2000 "$t/up.log")"
curl -fsS --max-time 10 "http://127.0.0.1:$port2/" 2>/dev/null | cmp -s - apps/web/dist/index.html || no "after up, GET / is not the web UI"
cli status >"$t/status.log" 2>&1 || no "orcie status from the binary failed: $(head -c 2000 "$t/status.log")"
cli down >"$t/down.log" 2>&1 || no "orcie down from the binary failed: $(head -c 2000 "$t/down.log")"
gone "$port2" || { no "the server still answers after down"; cli down >/dev/null 2>&1; }

[ "$fails" = 0 ] && echo "build-sea tests passed ($(wc -c < "$bin" | tr -d ' ') bytes, linux-$arch)"
exit "$fails"
