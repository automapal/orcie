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

# Stub npm on PATH (no registry): a failed publish that echoes the token must show ***; a view with the wrong sha512 must exit 1
# as a mismatch; a view that stays empty is "not visible yet", apart from a mismatch.
mkdir -p "$work/stub"; printf '%s\n' "$secret" > "$work/token"; chmod 600 "$work/token"
cat > "$work/stub/npm" <<STUB
#!/usr/bin/env bash
case "\$1" in
  publish) if [ "\${STUB_PUBLISH:-ok}" = fail ]; then echo "E401 bad token $secret for the registry"; exit 1; fi
    if [ "\${STUB_PUBLISH:-ok}" = e403 ]; then printf '%s\n' "npm notice Publishing to https://registry.npmjs.org/" "npm error code E403" \\
      "npm error 403 Two-factor authentication or granular access token with bypass 2fa enabled is required" \\
      "npm notice New major version of npm available!" "npm notice To update run: npm install -g npm@12.2.3" "npm notice" \\
      "npm error A complete log of this run can be found in: /tmp/x/cache/_logs/debug-0.log"; exit 1; fi; exit 0 ;;
  view) [ "\${STUB_VIEW:-}" = empty ] || echo "\${STUB_VIEW:-sha512-WRONG}" ;;
esac
STUB
chmod +x "$work/stub/npm"
out="$(PATH="$work/stub:$PATH" STUB_PUBLISH=fail scripts/npm-publish.sh "$tgz" 2>&1)" && fail "a failed stub publish passed"
grep -q '\*\*\*' <<<"$out" || fail "the failed publish did not hide the token: $out"
grep -q "$secret" <<<"$out" && fail "the token leaked in the failed publish output"
out="$(PATH="$work/stub:$PATH" STUB_PUBLISH=e403 scripts/npm-publish.sh "$tgz" 2>&1)" && fail "an E403 stub publish passed"
grep -q "E403 .*Two-factor authentication" <<<"$out" || fail "the E403 reason was not shown: $out"
grep -q -e "To update run" -e "complete log" <<<"$out" && fail "the failure showed npm's notices instead of its error: $out"
out="$(PATH="$work/stub:$PATH" scripts/npm-publish.sh "$tgz" 2>&1)" && fail "a wrong integrity passed"
grep -q "MISMATCH" <<<"$out" || fail "a wrong integrity said: $out"
out="$(PATH="$work/stub:$PATH" STUB_VIEW=empty ORCIE_NPM_VIEW_WAIT=3 scripts/npm-publish.sh "$tgz" 2>&1)" && fail "an invisible package passed"
grep -q "not visible on the registry yet" <<<"$out" || fail "an invisible package said: $out"
# Source maps in the tarball: skipped unless allowed.
mkdir -p "$work/maps/package"; printf '{"name":"orcie-map-test","version":"1.0.0"}' > "$work/maps/package/package.json"; echo '{}' > "$work/maps/package/a.js.map"
mt="$(cd "$work/maps/package" && npm pack --silent --pack-destination "$work" 2>/dev/null | tail -1)"
out="$(scripts/npm-publish.sh "$work/$mt" 2>&1)" || fail "source maps: exit $?"
grep -q "source maps" <<<"$out" || fail "source maps said: $out"
curl -fs "${reg}orcie-map-test" >/dev/null 2>&1 && fail "published a tarball with source maps"
# A large package whose map is listed first (tar -tz | grep -q would lose to SIGPIPE here): still skipped.
mkdir -p "$work/big/package"; printf '{"name":"orcie-big-test","version":"1.0.0"}' > "$work/big/package/package.json"
echo '{}' > "$work/big/package/a.js.map"
node -e 'const fs=require("fs");for(let i=0;i<20000;i++)fs.writeFileSync(process.argv[1]+"/f"+i+".js","x".repeat(50)+i)' "$work/big/package"
bt="$work/big.tgz"; tar -czf "$bt" -C "$work/big" --sort=name package/a.js.map package/package.json $(cd "$work/big" && ls package | grep '^f' | sed 's#^#package/#') 2>/dev/null || tar -czf "$bt" -C "$work/big" package
tar -tzf "$bt" | head -1 | grep -q "a.js.map" || tar -tzf "$bt" | grep -c . >/dev/null
out="$(scripts/npm-publish.sh "$bt" 2>&1)" || fail "big package: exit $?"
grep -q "source maps" <<<"$out" || fail "a large package with a map was not skipped: $out"
curl -fs "${reg}orcie-big-test" >/dev/null 2>&1 && fail "published a large tarball with source maps"
echo "npm publish test passed"
