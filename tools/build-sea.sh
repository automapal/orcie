#!/usr/bin/env bash
# #643 step 1 (spike) [automapal-orcie-be-4]: one Linux x64 Node single executable (SEA) of the server, from the built server dist.
# Usage: npm run build && tools/build-sea.sh [out dir]      (default out dir: dist/sea; prints the binary's path and size)
#   ORCIE_SEA_DIST   the server dist to bundle (default packages/server/dist; tests point it elsewhere)
#   ORCIE_SEA_NODE   the Node binary the executable is made from (default: the node running this script)
# The binary runs the server (dist/main.js) with the usual ORCIE_* settings; `--version` (or -v, version) prints the version
# and exits. Not signed, and no release job builds it yet (#643 step 1).
#
# How: esbuild bundles dist/main.js and its packages (@orcie/contract, @orcie/relay, qrcode-generator) into one ES module, which
# then imports only node: builtins. Node 24's SEA runs only a CommonJS main and the server has a top-level await, so the main is
# a small CommonJS launcher that reads the bundle from the executable's assets and imports it as a data: URL. import.meta.url in
# the bundle is <the executable's folder>/packages/server/dist/main.js, so that folder is the server's release root, as the
# checkout is for dist/main.js: a RELEASE file and packages/browser/seccomp/chromium.json are looked for there.
set -euo pipefail
cd "$(dirname "$0")/.."
fail() { echo "build-sea: $*" >&2; exit 1; }

# The target is Linux x64 (#643); the binary is built for the host's arch, so an arm64 Linux host (a dev container) builds and
# smoke-tests orcie-server-linux-arm64 the same way.
[ "$(uname -s)" = Linux ] || fail "this spike builds Linux binaries only, on Linux (this is $(uname -s))"
case "$(uname -m)" in x86_64) arch=x64 ;; aarch64|arm64) arch=arm64 ;; *) fail "no Linux $(uname -m) build; x64 or arm64 only" ;; esac
out="${1:-dist/sea}"
dist="${ORCIE_SEA_DIST:-packages/server/dist}"
node_bin="${ORCIE_SEA_NODE:-$(command -v node)}"
[ -f "$dist/main.js" ] || fail "no $dist/main.js; build the server first (npm run build)"
[ -x node_modules/.bin/esbuild ] && [ -x node_modules/.bin/postject ] || fail "esbuild or postject is missing; run npm ci"
[ -x "$node_bin" ] || fail "no Node binary at $node_bin"
"$node_bin" -e 'require("node:sea")' 2>/dev/null || fail "$node_bin has no node:sea (Node 20 or newer is needed)"
[ "$("$node_bin" -p 'process.platform+"-"+process.arch' 2>/dev/null)" = "linux-$arch" ] || fail "$node_bin is not a Linux $arch Node"

# The version, as bin/orcie.cjs prints it: "<version> (built from <commit>)" from a release's RELEASE file, else "dev" and the
# checkout's commit.
if [ -f RELEASE ]; then
  v=$(sed -n 1p RELEASE | tr -d '\r'); c=$(sed -n 2p RELEASE | tr -d '\r')
else
  v=dev; c=$(git rev-parse HEAD 2>/dev/null || true)
fi
case "$v" in ''|*[!A-Za-z0-9.+-]*) fail "the version '$v' is not a version" ;; esac
version="orcie $v${c:+ (built from ${c:0:7})}"

work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
node_modules/.bin/esbuild "$dist/main.js" --bundle --platform=node --format=esm --target=node22 --log-level=warning \
  --define:import.meta.url=globalThis.__orcieSeaUrl --metafile="$work/meta.json" --outfile="$work/server.mjs"
# Every import left in the bundle must be a builtin: a data: URL module can't load a package from disk. esbuild's metafile lists
# the imports it left external, whether import or require().
"$node_bin" -e '
  const m = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
  const bad = [...new Set(Object.values(m.outputs).flatMap((o) => o.imports).filter((i) => i.external && !i.path.startsWith("node:")).map((i) => i.path))];
  if (bad.length) { console.error(bad.join("\n")); process.exit(1); }' "$work/meta.json" \
  || fail "the bundle still imports the modules above; only node: builtins can be imported in the executable"
printf '%s\n' "$version" > "$work/version.txt"
cat > "$work/launcher.cjs" <<'EOF'
"use strict";
// The SEA main (tools/build-sea.sh, #643): --version, else the server bundle.
const sea = require("node:sea");
const args = process.argv.slice(2);
if (args.length === 1 && ["--version", "-v", "version"].includes(args[0])) {
  process.stdout.write(sea.getAsset("version.txt", "utf8"));
  process.exit(0);
}
if (args.length > 0) {
  process.stderr.write(`orcie: unknown argument '${args[0]}'; the server takes no arguments, only --version (its settings are ORCIE_* variables)\n`);
  process.exit(2);
}
const { dirname, join } = require("node:path");
globalThis.__orcieSeaUrl = require("node:url").pathToFileURL(join(dirname(process.execPath), "packages/server/dist/main.js")).href;
// The sourceURL names the bundle in stack traces; without it each frame would carry the whole data: URL.
const src = sea.getAsset("server.mjs", "utf8") + "\n//# sourceURL=orcie-server.mjs\n";
import("data:text/javascript;base64," + Buffer.from(src).toString("base64")).catch((e) => {
  process.stderr.write(`orcie: the server did not start: ${e && e.stack ? e.stack : e}\n`);
  process.exit(1);
});
EOF
cat > "$work/sea.json" <<EOF
{ "main": "$work/launcher.cjs", "output": "$work/sea.blob", "disableExperimentalSEAWarning": true, "useSnapshot": false, "useCodeCache": false,
  "assets": { "server.mjs": "$work/server.mjs", "version.txt": "$work/version.txt" } }
EOF
"$node_bin" --experimental-sea-config "$work/sea.json" >"$work/blob.log" 2>&1 || { cat "$work/blob.log" >&2; fail "the SEA blob was not made"; }
mkdir -p "$out"
bin="$out/orcie-server-linux-$arch"
rm -f "$bin"; cp "$node_bin" "$bin"; chmod u+w "$bin"
# postject prints a "Can't find string offset" warning per ELF note section of the official Node binary; the injection is fine.
node_modules/.bin/postject "$bin" NODE_SEA_BLOB "$work/sea.blob" --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2 >"$work/postject.log" 2>&1 \
  || { cat "$work/postject.log" >&2; fail "postject failed"; }
chmod 755 "$bin"
echo "build-sea: $bin, $(wc -c < "$bin" | tr -d ' ') bytes (Node $("$node_bin" -p process.version), bundle $(wc -c < "$work/server.mjs" | tr -d ' ') bytes), $version"
