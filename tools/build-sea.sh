#!/usr/bin/env bash
# #643 [automapal-orcie-be-4]: one Node single executable (SEA) that is a whole orcie, from the built server dist and web UI.
# Usage: npm run build && tools/build-sea.sh [out dir]      (default out dir: dist/sea; prints the binary's path and size)
#   ORCIE_SEA_DIST         the server dist to bundle (default packages/server/dist; tests point it elsewhere)
#   ORCIE_SEA_WEB          the built web UI the binary carries (default apps/web/dist)
#   ORCIE_SEA_NODE         the Node that makes the executable (default: the node running this script): 24, or 26 and newer
#   ORCIE_SEA_TARGET       linux-x64, linux-arm64, darwin-arm64 or darwin-x64 (default: this host's)
#   ORCIE_SEA_TEST_BUILD   1: a test build (a `test-build` asset), which may run fake mode; never for a release
#   ORCIE_SEA_TARGET_NODE  for a target other than this host's: that platform's `node` binary, the same version as ORCIE_SEA_NODE
#                          (from the nodejs.org tarball); the executable is a copy of it
# The binary runs the server with no arguments (the usual ORCIE_* settings), prints `--version`, and runs `setup`, `up`, `status`,
# `upgrade`, ... as the `orcie` wrapper does (tools/sea-launcher.cjs). A darwin binary is ad-hoc signed when built on a Mac; built
# elsewhere it must be signed on a Mac (codesign --sign - <binary>) before it runs. No release job builds it yet.
#
# How: esbuild bundles each script the binary runs (dist/main.js and the CLI scripts: tools/sea-launcher.cjs ENTRIES) with its
# packages, so the executable imports only node: builtins. A bundle's import.meta.url is <the executable's folder>/packages/server/
# dist/<script>.js, so that folder is the release root, as the checkout is for dist/main.js: a RELEASE file and
# packages/browser/seccomp/chromium.json are looked for there. Node 24's SEA runs only a CommonJS main and the scripts have
# top-level awaits, so there the main is tools/sea-launcher.cjs, which imports a bundle from the assets as a data: URL. Node 26's
# SEA main imports only builtins (a data: URL fails), but runs an ES module main: there the main is one bundle of the launcher and
# every script. The web UI's files are assets (web/<file>, and web-index.json), which the binary writes to a cache folder once,
# as are the agent images' build files (image/<file>, and image-index.json); install.sh is one too (stamped with this version
# for a release), which `orcie upgrade` runs.
set -euo pipefail
cd "$(dirname "$0")/.."
fail() { echo "build-sea: $*" >&2; exit 1; }

host_os=$(uname -s | tr '[:upper:]' '[:lower:]')
case "$(uname -m)" in x86_64) host_arch=x64 ;; aarch64|arm64) host_arch=arm64 ;; *) fail "no build on $(uname -m); x64 or arm64 only" ;; esac
target="${ORCIE_SEA_TARGET:-$host_os-$host_arch}"
case "$target" in linux-x64|linux-arm64|darwin-x64|darwin-arm64) ;; *) fail "no target '$target'; linux-x64, linux-arm64, darwin-arm64 or darwin-x64" ;; esac
case "$host_os" in linux|darwin) ;; *) fail "this builds on Linux or macOS (this is $(uname -s))" ;; esac
out="${1:-dist/sea}"
dist="${ORCIE_SEA_DIST:-packages/server/dist}"
web="${ORCIE_SEA_WEB:-apps/web/dist}"
node_bin="${ORCIE_SEA_NODE:-$(command -v node)}"
[ -f "$dist/main.js" ] || fail "no $dist/main.js; build the server first (npm run build)"
[ -f "$web/index.html" ] || fail "no $web/index.html; build the web UI first (npm run build)"
[ -x node_modules/.bin/esbuild ] && [ -x node_modules/.bin/postject ] || fail "esbuild or postject is missing; run npm ci"
[ -x "$node_bin" ] || fail "no Node binary at $node_bin"
"$node_bin" -e 'require("node:sea")' 2>/dev/null || fail "$node_bin has no node:sea (Node 24 or newer is needed)"
node_version=$("$node_bin" -p 'process.versions.node')
major=${node_version%%.*}
# 24: a CommonJS main (data: URL bundles). 26 and newer: an ES module main. 25 (and older than 24) has not been tried.
if [ "$major" = 24 ]; then mode=cjs; elif [ "$major" -ge 26 ]; then mode=module; else fail "Node $node_version is not supported here; use Node 24, or 26 or newer"; fi
if [ "$target" = "$host_os-$host_arch" ]; then
  target_node="${ORCIE_SEA_TARGET_NODE:-$node_bin}"
  [ "$("$target_node" -p 'process.platform+"-"+process.arch+" "+process.versions.node' 2>/dev/null)" = "$target $node_version" ] \
    || fail "$target_node is not Node $node_version for $target"
else
  target_node="${ORCIE_SEA_TARGET_NODE:-}"
  [ -n "$target_node" ] && [ -f "$target_node" ] || fail "a $target binary needs ORCIE_SEA_TARGET_NODE: the node binary of Node $node_version for $target"
  # It can't run here: check it is the right kind of file, and carries this version's string.
  case "$target" in
    darwin-*) magic=$(od -An -tx1 -N4 "$target_node" | tr -d ' \n'); [ "$magic" = cffaedfe ] || fail "$target_node is not a 64-bit Mach-O binary" ;;
    linux-*) [ "$(od -An -c -N4 "$target_node" | tr -d ' \n')" = 177ELF ] || fail "$target_node is not an ELF binary" ;;
  esac
  LC_ALL=C grep -aq "v$node_version" "$target_node" || fail "$target_node is not Node $node_version (ORCIE_SEA_NODE's version)"
fi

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
# Every import left in a bundle must be a builtin: the executable can't load a package from disk. esbuild's metafile lists the
# imports it left external, whether import or require().
builtins_only() {
  "$node_bin" -e '
    const m = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
    const bad = [...new Set(Object.values(m.outputs).flatMap((o) => o.imports).filter((i) => i.external && !i.path.startsWith("node:")).map((i) => i.path))];
    if (bad.length) { console.error(bad.join("\n")); process.exit(1); }' "$1" \
    || fail "the bundle of $2 still imports the modules above; only node: builtins can be imported in the executable"
}
esb() { node_modules/.bin/esbuild "$@" --bundle --platform=node --format=esm --target=node22 --log-level=warning --define:import.meta.url=globalThis.__orcieSeaUrl; }
entries=$("$node_bin" -p 'require("./tools/sea-launcher.cjs").ENTRIES.join(" ")')
for e in $entries; do [ -f "$dist/$e.js" ] || fail "no $dist/$e.js; build the server first (npm run build)"; done
assets="$work/assets.tsv"; : > "$assets"   # asset name <tab> file
total=0
if [ "$mode" = cjs ]; then
  # Each script (tools/sea-launcher.cjs ENTRIES: the server and the CLI scripts) is bundled on its own, as an asset.
  mkdir -p "$work/cli"
  for e in $entries; do
    esb "$dist/$e.js" --metafile="$work/$e.meta.json" --outfile="$work/$e.mjs"
    builtins_only "$work/$e.meta.json" "$e"
    printf '%s\t%s\n' "$e.mjs" "$work/$e.mjs" >> "$assets"
    total=$((total + $(wc -c < "$work/$e.mjs" | tr -d ' ')))
  done
  cp tools/sea-launcher.cjs "$work/main.cjs"; main="$work/main.cjs"
else
  # One ES module: a loader per script (bundled in, each run only when asked for), then the launcher. The banner gives the
  # launcher's require() (esbuild turns it into a call of the module's own require); the define does not touch the banner, so its
  # import.meta.url is the main's own. Its name is not __orcieCreateRequire: a release's dist (scripts/bundle-server.mjs) already
  # imports that one at the top of each script, and esbuild, which does not see the banner, keeps that name in the bundle.
  abs=$(cd "$dist" && pwd)
  {
    printf 'const LOADERS = {\n'
    for e in $entries; do printf '  %s: () => import(%s),\n' "\"$e\"" "\"$abs/$e.js\""; done
    printf '};\nglobalThis.__orcieSeaLoad = (e) => LOADERS[e]();\nawait import(%s);\n' "\"$PWD/tools/sea-launcher.cjs\""
  } > "$work/sea-main.mjs"
  esb "$work/sea-main.mjs" --metafile="$work/main.meta.json" --outfile="$work/main.mjs" \
    --banner:js='import { createRequire as __orcieSeaCreateRequire } from "node:module"; const require = __orcieSeaCreateRequire(import.meta.url);'
  builtins_only "$work/main.meta.json" "the main"
  total=$(wc -c < "$work/main.mjs" | tr -d ' '); main="$work/main.mjs"
fi
printf '%s\n' "$version" > "$work/version.txt"
printf '%s\t%s\n' version.txt "$work/version.txt" >> "$assets"
# A release's RELEASE ("<version>\n<commit>", full commit), which `--release` prints and install.sh writes beside the binary, so
# its buildId is the package's. [automapal-orcie-be-4]
if [ -f RELEASE ]; then printf '%s\n%s\n' "$v" "$c" > "$work/RELEASE"; printf '%s\t%s\n' RELEASE "$work/RELEASE" >> "$assets"; fi
# #643 step 5: ORCIE_SEA_TEST_BUILD=1 (from tools/release-binaries.sh's ORCIE_TEST_BUILD=1, which only tools/linux-install-e2e.sh
# sets) marks the binary a test build, the only kind that may run fake mode, as a TEST-BUILD file marks a package.
if [ "${ORCIE_SEA_TEST_BUILD:-}" = 1 ]; then
  printf 'test build\n' > "$work/test-build"; printf '%s\t%s\n' test-build "$work/test-build" >> "$assets"
fi
# The installer `orcie upgrade` runs; a release's is stamped with its version as scripts/package-release.sh stamps it, so an
# upgrade never goes below it.
if [ -f RELEASE ]; then
  sed 's/^RELEASE_FLOOR=""$/RELEASE_FLOOR="'"$v"'"/' scripts/install.sh > "$work/install.sh"
  grep -qx "RELEASE_FLOOR=\"$v\"" "$work/install.sh" || fail "couldn't stamp install.sh with $v"
else cp scripts/install.sh "$work/install.sh"; fi
printf '%s\t%s\n' install.sh "$work/install.sh" >> "$assets"
# The web UI: each file as web/<path>, and web-index.json (its files, and a hash of them that names its cache folder).
"$node_bin" -e '
  const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
  const [web, index, assets] = process.argv.slice(1);
  const files = [];
  const walk = (d) => { for (const n of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const p = path.join(d, n.name);
    if (n.isDirectory()) walk(p); else if (n.isFile()) files.push(path.relative(web, p).split(path.sep).join("/"));
  } };
  walk(web);
  const h = crypto.createHash("sha256");
  for (const f of files) { if (/[\t\n]/.test(f)) throw new Error("bad name " + f); h.update(f + "\0"); h.update(fs.readFileSync(path.join(web, f))); h.update("\0"); }
  fs.writeFileSync(index, JSON.stringify({ hash: h.digest("hex").slice(0, 16), files }));
  fs.appendFileSync(assets, files.map((f) => "web/" + f + "\t" + path.resolve(web, f) + "\n").join("") + "web-index.json\t" + index + "\n");
' "$web" "$work/web-index.json" "$assets"
# #643 [automapal-orcie-be-4]: the image build context (tools/sea-image-context.cjs: the Dockerfiles and what they COPY), each
# file as image/<path>, and image-index.json (its files, those that are runnable, and a hash of them and their modes), which
# the binary writes to a cache folder and builds the agent images from: a binary install has no checkout.
"$node_bin" -e '
  const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
  const [index, assets] = process.argv.slice(1);
  const { files, exec } = require(path.resolve("tools/sea-image-context.cjs")).imageContextFiles(".");
  const h = crypto.createHash("sha256");
  for (const f of files) { h.update(f + (exec.includes(f) ? "\0x\0" : "\0-\0")); h.update(fs.readFileSync(f)); h.update("\0"); }
  fs.writeFileSync(index, JSON.stringify({ hash: h.digest("hex").slice(0, 16), files, exec }));
  fs.appendFileSync(assets, files.map((f) => "image/" + f + "\t" + path.resolve(f) + "\n").join("") + "image-index.json\t" + index + "\n");
' "$work/image-index.json" "$assets" || fail "the image build files could not be listed"
"$node_bin" -e '
  const fs = require("node:fs");
  const [main, blob, assets, mode, out] = process.argv.slice(1);
  const a = Object.fromEntries(fs.readFileSync(assets, "utf8").split("\n").filter(Boolean).map((l) => l.split("\t")));
  fs.writeFileSync(out, JSON.stringify({ main, output: blob, disableExperimentalSEAWarning: true, useSnapshot: false, useCodeCache: false,
    ...(mode === "module" ? { mainFormat: "module" } : {}), assets: a }, null, 1));
' "$main" "$work/sea.blob" "$assets" "$mode" "$work/sea.json"
"$node_bin" --experimental-sea-config "$work/sea.json" >"$work/blob.log" 2>&1 || { cat "$work/blob.log" >&2; fail "the SEA blob was not made"; }

mkdir -p "$out"
bin="$out/orcie-server-$target"
rm -f "$bin"; cp "$target_node" "$bin"; chmod u+w "$bin"
signed=
case "$target" in
  darwin-*)
    # A Mac binary carries a signature, which injecting breaks: remove it first and sign again (ad hoc) after, on a Mac.
    if [ "$host_os" = darwin ]; then codesign --remove-signature "$bin" || fail "codesign --remove-signature failed"; fi
    node_modules/.bin/postject "$bin" NODE_SEA_BLOB "$work/sea.blob" --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2 \
      --macho-segment-name NODE_SEA >"$work/postject.log" 2>&1 || { cat "$work/postject.log" >&2; fail "postject failed"; }
    if [ "$host_os" = darwin ]; then codesign --force --sign - "$bin" || fail "codesign failed"; signed=", ad-hoc signed"
    else signed=", not signed: sign it on a Mac (codesign --sign - $(basename "$bin")) before it runs"; fi ;;
  *)
    # postject prints a "Can't find string offset" warning per ELF note section of the official Node binary; the injection is fine.
    node_modules/.bin/postject "$bin" NODE_SEA_BLOB "$work/sea.blob" --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2 \
      >"$work/postject.log" 2>&1 || { cat "$work/postject.log" >&2; fail "postject failed"; } ;;
esac
chmod 755 "$bin"
echo "build-sea: $bin, $(wc -c < "$bin" | tr -d ' ') bytes (Node $node_version, $mode main, $(echo $entries | wc -w | tr -d ' ') scripts $total bytes$signed), $version"
