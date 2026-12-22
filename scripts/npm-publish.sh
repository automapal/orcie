#!/usr/bin/env bash
# Publishes a release's npm tarball, only when the owner has put a token file in place (D121). Author: automapal-backend-dev-2.
#   scripts/npm-publish.sh <orcie-X.Y.Z.tgz>
# The token is read from ~/.orcie/secrets/npm-publish.token (ORCIE_NPM_TOKEN_FILE overrides; the file must be mode 600). With no
# file it prints one "skipped" line and exits 0: nothing is published without the owner's token. The token goes only into a
# temporary npmrc (mode 600, removed on exit) and is never printed. After the publish it reads `dist.integrity` back from the
# registry and compares it with the sha512 of the local tarball. Prints one line; exit 1 when a publish or the check fails.
# ORCIE_NPM_REGISTRY (default https://registry.npmjs.org/) is for the local-registry test (tools/test-npm-publish.sh).
set -euo pipefail
tgz="${1:-}"; [ -f "$tgz" ] || { echo "npm publish: usage: $0 <tarball.tgz>" >&2; exit 2; }
file="${ORCIE_NPM_TOKEN_FILE:-$HOME/.orcie/secrets/npm-publish.token}"
if [ ! -f "$file" ]; then echo "npm publish skipped: no token file (the owner adds one to publish)."; exit 0; fi
mode="$(stat -c %a "$file" 2>/dev/null || stat -f %Lp "$file")"
if [ "$mode" != 600 ]; then echo "npm publish skipped: the token file is mode $mode, not 600."; exit 0; fi
token="$(tr -d '\r\n ' < "$file")"
[ -n "$token" ] || { echo "npm publish skipped: the token file is empty."; exit 0; }
reg="${ORCIE_NPM_REGISTRY:-https://registry.npmjs.org/}"; reg="${reg%/}/"
# Source maps would publish the sources: refused unless the owner answered the strip question (ORCIE_NPM_ALLOW_MAPS=1).
# The list is read whole first: `tar | grep -q` under pipefail takes tar's SIGPIPE when grep stops at the first match, and the
# guard would then read as "no maps" on a large package.
files="$(tar -tzf "$tgz")"
if [ "${ORCIE_NPM_ALLOW_MAPS:-0}" != 1 ] && grep '\.map$' <<<"$files" >/dev/null; then echo "npm publish skipped: the tarball contains source maps (*.map); strip them or set ORCIE_NPM_ALLOW_MAPS=1." >&2; exit 0; fi
meta="$(tar -xOzf "$tgz" package/package.json)"
name="$(node -e 'const p=JSON.parse(require("fs").readFileSync(0,"utf8"));process.stdout.write(p.name)' <<<"$meta")"
ver="$(node -e 'const p=JSON.parse(require("fs").readFileSync(0,"utf8"));process.stdout.write(p.version)' <<<"$meta")"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
( umask 077; printf '//%s:_authToken=%s\nregistry=%s\n' "${reg#*://}" "$token" "$reg" > "$tmp/npmrc" )
export HOME="$tmp" NPM_CONFIG_USERCONFIG="$tmp/npmrc" npm_config_cache="$tmp/cache"
# npm's own output can echo the registry URL but not the token; it is still kept out of the release log except on failure, and
# then with the token replaced.
if ! out="$(npm publish "$tgz" --access public --registry "$reg" 2>&1)"; then
  # Show npm's own error lines (E403, E401, the 2FA/OTP ask): the last lines are only the update notice and the debug-log path,
  # and that log goes with $tmp. Output without "npm error" lines (an older npm, a stub) falls back to its last lines.
  out="${out//$token/***}"
  why="$(grep -v -e 'A complete log of this run' -e '^npm notice' <<<"$out" | grep -E '^npm (error|ERR!)' | head -8 || true)"
  [ -n "$why" ] || why="$(grep -v '^npm notice' <<<"$out" | tail -3 || true)"
  echo "npm publish FAILED for $name@$ver: $(tr '\n' ' ' <<<"$why")" >&2; exit 1
fi
want="sha512-$(openssl dgst -sha512 -binary "$tgz" | openssl base64 -A)"
# The registry can lag a few seconds behind a publish: read it back for up to ORCIE_NPM_VIEW_WAIT seconds (default 30) and say
# "not visible yet" apart from a real mismatch.
wait_s="${ORCIE_NPM_VIEW_WAIT:-30}"; got=""; waited=0
while :; do
  got="$(npm view "$name@$ver" dist.integrity --registry "$reg" 2>/dev/null || true)"
  [ -n "$got" ] && break
  [ "$waited" -ge "$wait_s" ] && break
  sleep 3; waited=$((waited + 3))
done
if [ -z "$got" ]; then echo "npm publish: $name@$ver was published but is not visible on the registry yet (waited ${waited}s); check it with: npm view $name@$ver dist.integrity" >&2; exit 1; fi
if [ "$got" != "$want" ]; then echo "npm publish: $name@$ver integrity MISMATCH: the registry has $got, the local tarball is $want." >&2; exit 1; fi
echo "npm published $name@$ver (integrity matches the local tarball)."
