#!/bin/bash
# Release package check (lead's rule for every release): check-release-package.sh <package-dir>
# Fails if the package carries data, tokens or credentials, development or test files, content the D16 scan denies,
# or if the test controls or the fake provider would be on by default.
set -u
pkg=${1:?package dir}
[ -d "$pkg" ] && [ -f "$pkg/RELEASE" ] || { echo "not a release package: $pkg" >&2; exit 2; }
fail=0
bad() { echo "release package: $*" >&2; fail=1; }

# 1. Nothing from a data folder, no secrets, nothing for development or tests.
while IFS= read -r p; do bad "must not contain $p"; done < <(cd "$pkg" && find . \( \
  -name .data -o -name 'service-token' -o -name 'server.key' -o -name '*.key.*' -o -name 'credentials*' -o -name '*.db' -o -name '*.db-wal' -o -name '*.db-shm' \
  -o -name '.env*' -o -name '*.pem' -o -name '*.key' -o -name 'id_rsa*' -o -name '.git' -o -name '.npmrc' \
  -o \( -name '*.map' ! -path './packages/server/dist/*' \) -o -name '*.test.*' -o -name '*.spec.*' -o -name test -o -name tests -o -name e2e -o -name 'playwright*' \
  -o -name '*.log' -o -name '*.pid' -o -name 'settings.json' -o -name TEST-BUILD \) -print | sed 's|^\./||')
# Secret-shaped strings anywhere (tokens, private keys).
if grep -rIlE 'gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-ant-[A-Za-z0-9_-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----' "$pkg" >/dev/null 2>&1; then
  bad "contains a token or private key: $(grep -rIlE 'gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-ant-[A-Za-z0-9_-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----' "$pkg" | head -3 | tr '\n' ' ')"
fi

# D121: the server bundles' source maps may ship, but each source must stay inside the package: no absolute path, no URL, and
# nothing that climbs above the package root (a build outside the repo once climbed to / and back through the builder's home).
while IFS= read -r m; do
  node -e '
    const path = require("path"), [m, root] = process.argv.slice(1);
    const map = JSON.parse(require("fs").readFileSync(m, "utf8"));
    const bad = map.sourceRoot ? ["sourceRoot " + map.sourceRoot] : (map.sources || []).filter((s) =>
      typeof s !== "string" || /^([A-Za-z][A-Za-z0-9+.-]*:|[\/\\])/.test(s) || path.relative(root, path.resolve(path.dirname(m), s)).startsWith(".."));
    if (bad.length) { console.error(bad.slice(0, 2).join(", ")); process.exit(1); }' "$m" "$pkg" 2>/dev/null \
    || bad "source map with a source outside the package: ${m#$pkg/}"
done < <(find "$pkg/packages/server/dist" -name '*.map' 2>/dev/null)

# 2. The personal-path scan over every file (the clean-room deny list is gone, D64).
patterns='/Users/[A-Za-z0-9._-]+
/home/[A-Za-z0-9._-]+
@orcie\.local'
while IFS= read -r pat; do
  [ -z "$pat" ] && continue
  hits=$(grep -rIilE -- "$pat" "$pkg" 2>/dev/null | sed "s|^$pkg/||" | head -3)
  [ -n "$hits" ] && bad "content scan: a denied pattern matches in $(echo "$hits" | tr '\n' ' ')"
done <<< "$patterns"

# 3. Defaults: the test controls and the fake provider are never on unless asked for.
main="$pkg/packages/server/dist/main.js"; ops="$pkg/packages/server/dist/cli/ops.js"
# D121: in a bundled release, ops.js is inside the CLI's bundle, cli/orcie.js, and the route table inside main.js.
routes_js="$pkg/packages/server/dist/adapters/http/server.js"
[ -f "$ops" ] || ops="$pkg/packages/server/dist/cli/orcie.js"
[ -f "$routes_js" ] || routes_js="$main"
[ -f "$main" ] && [ -f "$ops" ] || bad "server build missing (main.js, cli/ops.js or the cli/orcie.js bundle)"
if [ -f "$main" ]; then
  grep -q 'ORCIE_TEST_LOGIN"\] === "1"' "$main" || bad "test login is not strictly opt-in (ORCIE_TEST_LOGIN === \"1\") in main.js"
fi
if [ -f "$ops" ]; then
  # #690: the stores (bundled into cli/orcie.js) read ORCIE_TEST_SQLITE_SYNC, honoured only with VITEST=true: that one guarded
  # read is allowed; any other ORCIE_TEST_ name in the CLI still fails.
  test_names() { grep -v 'env\["ORCIE_TEST_SQLITE_SYNC"\] === "OFF" && env\["VITEST"\] === "true"' "$1" | grep -q 'ORCIE_TEST_'; }
  test_names "$ops" && bad "orcie up/setup passes a test-only ORCIE_TEST_* setting to the server"
  launcher="$(dirname "$ops")/orcie.js"
  [ -f "$launcher" ] && test_names "$launcher" && bad "the launcher passes a test-only ORCIE_TEST_* setting to the server"
  grep -q 'prior?.mode ?? "docker"' "$ops" || bad "setup no longer defaults to Docker mode (the fake provider would be the default)"
fi
# Behaviour: start the packaged server exactly as \`orcie up\` does in fake mode and confirm the test routes stay shut.
if [ -f "$main" ] && command -v node >/dev/null; then
  data=$(mktemp -d); port=$(node -e 's=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
  # A HOME of its own, apart from the data folder: the server refuses a 2FA key file inside the data folder.
  mkdir -p "$data/userhome" "$data/data"
  # exec: $! is then node itself, so the kill below stops the server (without it the subshell died and node lived on: 147
  # orphaned servers from earlier releases).
  ( cd "$pkg" && exec env -i PATH="$PATH" HOME="$data/userhome" XDG_CONFIG_HOME="$data/userhome/.config" ORCIE_PORT="$port" ORCIE_HOST=127.0.0.1 ORCIE_DATA_DIR="$data/data" ORCIE_WORKSPACE=pkgcheck \
      ORCIE_WEB_DIR="$pkg/apps/web/dist" ORCIE_HR=1 node --no-warnings packages/server/dist/main.js >"$data/log" 2>&1 ) &
  srv=$!
  trap 'kill "$srv" "${tst:-}" 2>/dev/null' EXIT
  for _ in $(seq 1 50); do curl -fs "http://127.0.0.1:$port/api/health" >/dev/null 2>&1 && break; sleep 0.2; done
  if ! curl -fs "http://127.0.0.1:$port/api/health" >/dev/null 2>&1; then bad "the packaged server did not start: $(grep -m1 -E 'Error|refus' "$data/log" || tail -3 "$data/log")"
  else
    tok=$(cat "$data/data/service-token" 2>/dev/null)
    # Every /api/test route the packaged server declares, read from its own route table, so a new one can't be missed.
    routes=$(grep -ohE 'method: *"[A-Z]+", *pattern: *"/api/test/[^"]*"' "$routes_js" 2>/dev/null \
      | sed -E 's/method: *"([A-Z]+)", *pattern: *"([^"]*)"/\1 \2/' | sed 's|^GET /api/test/google/authorize$|&?state=x\&sub=x\&email=x@example.com\&verified=true|')
    [ "$(printf '%s\n' "$routes" | grep -c /api/test/)" -ge 5 ] || bad "could not read the /api/test routes from the packaged server's route table"
    while IFS= read -r route; do [ -n "$route" ] || continue
      code=$(curl -s -o /dev/null -w '%{http_code}' -X "${route%% *}" -H "authorization: Bearer $tok" -H 'content-type: application/json' --data-raw '{"as":"owner"}' "http://127.0.0.1:$port${route#* }")
      case "$code" in 2*) bad "$route answers $code with the service token: test controls are on by default";; esac
    done <<<"$routes"
  fi
  kill "$srv" 2>/dev/null; wait "$srv" 2>/dev/null
  # Nothing this check started may outlive it: the port must stop answering.
  for _ in $(seq 1 25); do curl -fs "http://127.0.0.1:$port/api/health" >/dev/null 2>&1 || break; sleep 0.2; done
  if curl -fs "http://127.0.0.1:$port/api/health" >/dev/null 2>&1; then
    bad "the packaged server outlived the check (still answering on port $port)"
    for p in $(lsof -ti "tcp:$port" -sTCP:LISTEN 2>/dev/null); do kill "$p" 2>/dev/null; done
  fi
  # A release refuses to start with any ORCIE_TEST_* set, however it is started.
  ( cd "$pkg" && exec env -i PATH="$PATH" HOME="$data/userhome" ORCIE_PORT="$port" ORCIE_HOST=127.0.0.1 ORCIE_DATA_DIR="$data/data" ORCIE_TEST_LOGIN=1 \
      node --no-warnings packages/server/dist/main.js >"$data/test-log" 2>&1 ) &
  tst=$!
  for _ in $(seq 1 50); do kill -0 "$tst" 2>/dev/null || break; sleep 0.2; done
  if kill -0 "$tst" 2>/dev/null; then bad "the packaged server started with ORCIE_TEST_LOGIN=1"; kill "$tst" 2>/dev/null; fi
  wait "$tst" 2>/dev/null
  trap - EXIT
  grep -q "ORCIE_TEST_LOGIN is a test-only setting" "$data/test-log" || bad "the packaged server did not name ORCIE_TEST_LOGIN when refusing: $(head -c 300 "$data/test-log")"
  rm -rf "$data"
fi

# 4. Every file a packaged Dockerfile COPYs (context: the package root, as setup builds it) is in the package. 0.0.65-0.0.67
#    shipped without packages/browser/chromium-policy.json, so the browser image could not build on the owner's machine.
for df in "$pkg"/packages/*/Dockerfile*; do
  [ -f "$df" ] || continue
  while IFS= read -r src; do
    [ -e "$pkg/$src" ] || bad "${df#"$pkg"/} COPYs $src, which is not in the package"
  done < <(grep -E '^COPY ' "$df" | grep -v -- '--from=' | sed -E 's/^COPY +(--[a-z]+=[^ ]+ +)*//' | awk '{ for (i = 1; i < NF; i++) print $i }')
done

[ "$fail" = 0 ] && echo "release package check passed: $pkg"
exit $fail
