#!/usr/bin/env bash
# D121 dry run: publish the npm package to a local registry (Verdaccio, nothing leaves this machine), install it globally into a
# scratch prefix, then publish a newer version and check that `orcie update` moves to it with the data folder untouched.
#   tools/npm-dry-run.sh            (needs network once, for npx to fetch Verdaccio)
# Prints "npm dry run passed <version-a> -> <version-b>" at the end, or the step that failed.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
VERDACCIO="${ORCIE_VERDACCIO:-verdaccio@6.11.4}"
work="$(mktemp -d)"; vd_pid=""
trap '[ -n "$vd_pid" ] && kill "$vd_pid" 2>/dev/null; rm -rf "$work"' EXIT
# Output is captured before grep reads it: with pipefail, grep -q closing the pipe early would fail the step.
says() { local out; out="$("${@:2}" 2>&1)" || true; grep -q -- "$1" <<<"$out"; }
fail() { echo "npm dry run FAILED: $*" >&2; exit 1; }
port="$(node -e 's=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')"
reg="http://127.0.0.1:$port/"
mkdir -p "$work/vd" "$work/home" "$work/prefix" "$work/data"
cat > "$work/vd/config.yaml" <<YAML
storage: $work/vd/storage
auth: { htpasswd: { file: $work/vd/htpasswd, max_users: -1 } }
uplinks: {}
packages: { '**': { access: \$all, publish: \$all } }
listen: 127.0.0.1:$port
log: { type: stdout, format: pretty, level: warn }
YAML
# Run under a UTF-8 English locale where there is one, as on a normal Mac (a locale-aware sort once broke the file check).
for l in en_US.UTF-8 en_US.utf8 C.UTF-8 C.utf8; do if locale -a 2>/dev/null | grep -qix "$l"; then export LANG="$l" LC_ALL="$l"; break; fi; done
echo "locale: ${LC_ALL:-default}"
# Both packages are built first, with the user's normal npm settings (package-release.sh runs npm ci).
a="0.0.1"; b="0.0.2"
for v in "$a" "$b"; do tgz="$(scripts/package-npm.sh "$v" "$work/out-$v" "$(git rev-parse HEAD)")" || fail "packaging $v"; echo "$tgz" > "$work/tgz-$v"; done
# Verdaccio comes from the user's normal npm (and its cache), before the scratch settings below.
npx -y "$VERDACCIO" --config "$work/vd/config.yaml" > "$work/vd/log" 2>&1 &
vd_pid=$!
# No uplinks: the registry knows only what is published here, so nothing can come from (or go to) the public registry.
# A scratch HOME and npmrc: the user's own npm login is never read or used.
printf '//127.0.0.1:%s/:_authToken=dry-run\nregistry=%s\n' "$port" "$reg" > "$work/npmrc"
export HOME="$work/home" NPM_CONFIG_USERCONFIG="$work/npmrc" npm_config_registry="$reg" npm_config_cache="$work/npm-cache"
for _ in $(seq 1 240); do curl -fs "${reg}-/ping" >/dev/null 2>&1 && break; kill -0 "$vd_pid" 2>/dev/null || fail "Verdaccio exited: $(tail -3 "$work/vd/log")"; sleep 0.5; done
curl -fs "${reg}-/ping" >/dev/null || fail "Verdaccio did not start"

npm publish "$(cat "$work/tgz-$a")" --registry "$reg" --tag latest >/dev/null 2>&1 || fail "publish $a"
npm install --global --prefix "$work/prefix" orcie --no-audit --no-fund >/dev/null 2>&1 || fail "install $a"
orcie="$work/prefix/bin/orcie"
export ORCIE_DATA_DIR="$work/data" ORCIE_NO_UPDATE_CHECK=1
says "^orcie $a " "$orcie" version || fail "after install, 'orcie version' says: $("$orcie" version)"
echo keep > "$work/data/marker"
says "is the newest version" "$orcie" update --check || fail "update --check with nothing newer: $("$orcie" update --check)"
npm publish "$(cat "$work/tgz-$b")" --registry "$reg" --tag latest >/dev/null 2>&1 || fail "publish $b"
says "Orcie $b is available" "$orcie" update --check || fail "update --check did not see $b"
"$orcie" update >"$work/update.log" 2>&1 || fail "orcie update: $(tail -5 "$work/update.log")"
says "^orcie $b " "$orcie" version || fail "after update, 'orcie version' says: $("$orcie" version)"
[ "$(cat "$work/data/marker")" = keep ] || fail "the data folder changed during the update"
[ -f "$work/data/update-check.json" ] || fail "orcie update wrote no update-check cache"
# The daily line under `orcie status`, from a cache that names a newer version (status itself says "not set up").
printf '{"checkedAt":%s,"latest":"9.9.9"}' "$(date +%s)000" > "$work/data/update-check.json"
ORCIE_NO_UPDATE_CHECK=0 says "Orcie 9.9.9 is available (this is $b)" "$orcie" status || fail "orcie status printed no update line"
! says "is available" "$orcie" status || fail "ORCIE_NO_UPDATE_CHECK=1 did not turn the line off"
echo "npm dry run passed $a -> $b"
