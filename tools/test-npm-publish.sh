#!/usr/bin/env bash
# Tests scripts/npm-publish.sh against a local Verdaccio (nothing leaves this machine): no token file and a loose token file skip
# without publishing; a mode-600 token publishes, the integrity check passes, and the token is never printed; a second publish of
# the same version fails with the token hidden. Author: automapal-backend-dev-2. Needs network once, for npx to fetch Verdaccio.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
VERDACCIO="${ORCIE_VERDACCIO:-verdaccio@6.11.4}"
work="$(mktemp -d)"; vd_pid=""
trap '[ -n "$vd_pid" ] && kill "$vd_pid" 2>/dev/null; rm -rf "$work"' EXIT
fail() { echo "npm publish test FAILED: $*" >&2; exit 1; }
port="$(node -e 's=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')"
reg="http://127.0.0.1:$port/"
mkdir -p "$work/vd" "$work/pkg/package" "$work/home"
cat > "$work/vd/config.yaml" <<YAML
storage: $work/vd/storage
auth: { htpasswd: { file: $work/vd/htpasswd, max_users: -1 } }
uplinks: {}
packages: { '**': { access: \$all, publish: \$all } }
listen: 127.0.0.1:$port
log: { type: stdout, format: pretty, level: warn }
YAML
printf '{"name":"orcie-publish-test","version":"1.2.3","description":"test"}' > "$work/pkg/package/package.json"
tgz="$(cd "$work/pkg/package" && npm pack --silent --pack-destination "$work" 2>/dev/null | tail -1)"; tgz="$work/$tgz"
npx -y "$VERDACCIO" --config "$work/vd/config.yaml" > "$work/vd/log" 2>&1 &
vd_pid=$!
for _ in $(seq 1 240); do curl -fs "${reg}-/ping" >/dev/null 2>&1 && break; kill -0 "$vd_pid" 2>/dev/null || fail "Verdaccio exited"; sleep 0.5; done
curl -fs "${reg}-/ping" >/dev/null || fail "Verdaccio did not start"
export ORCIE_NPM_REGISTRY="$reg" ORCIE_NPM_TOKEN_FILE="$work/token"
secret="s3cret-test-token-$RANDOM$RANDOM"
published() { curl -fs "${reg}orcie-publish-test" >/dev/null 2>&1; }

out="$(scripts/npm-publish.sh "$tgz" 2>&1)" || fail "no token file: exit $?"
grep -q "npm publish skipped: no token file" <<<"$out" || fail "no token file said: $out"
published && fail "published with no token file"
printf '%s\n' "$secret" > "$work/token"; chmod 644 "$work/token"
out="$(scripts/npm-publish.sh "$tgz" 2>&1)" || fail "loose token file: exit $?"
grep -q "not 600" <<<"$out" || fail "loose token file said: $out"
published && fail "published with a mode 644 token file"
chmod 600 "$work/token"
out="$(scripts/npm-publish.sh "$tgz" 2>&1)" || fail "publish: $out"
grep -q "npm published orcie-publish-test@1.2.3 (integrity matches" <<<"$out" || fail "publish said: $out"
grep -q "$secret" <<<"$out" && fail "the token was printed"
published || fail "not in the registry after publish"
out="$(scripts/npm-publish.sh "$tgz" 2>&1)" && fail "a second publish of the same version passed"
grep -q "FAILED" <<<"$out" || fail "second publish said: $out"
grep -q "$secret" <<<"$out" && fail "the token was printed on failure"
: > "$work/token"; chmod 600 "$work/token"
out="$(scripts/npm-publish.sh "$tgz" 2>&1)" || fail "empty token file: exit $?"
grep -q "empty" <<<"$out" || fail "empty token file said: $out"
echo "npm publish test passed"
