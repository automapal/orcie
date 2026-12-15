#!/usr/bin/env bash
# D121: the npm package `orcie`, made from the release package (scripts/package-release.sh), so npm ships exactly what brew and
# the Linux installer ship. Prints the tarball's path.
#   scripts/package-npm.sh <version> <out-dir> [<source commit>]
# The release folder becomes the package root: package.json is added, the `orcie` wrapper is the command, and the run-time
# dependencies the release already carries in node_modules are bundled as they are (npm installs nothing from the registry).
# Publishing is separate (tools/npm-dry-run.sh publishes to a local registry; a real publish needs the owner's npm token).
set -euo pipefail
version="${1:?version}"; out="${2:?out dir}"; commit="${3:-}"
printf '%s' "$version" | grep -Eq '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$' || { echo "version must be x.y.z, got '$version'" >&2; exit 1; }
cd "$(dirname "${BASH_SOURCE[0]}")/.."
mkdir -p "$out"; out="$(cd "$out" && pwd)"
pkg="$out/package"
scripts/package-release.sh "$version" "$pkg" >/dev/null 2>"$out/build.log" || { cat "$out/build.log" >&2; exit 1; }
rm -f "$out/build.log"
[ -n "$commit" ] && printf '%s\n%s\n' "$version" "$commit" > "$pkg/RELEASE"
node - "$pkg" "$version" <<'JS'
const [dir, version] = process.argv.slice(2);
const fs = require("fs"), path = require("path");
const bundled = ["@orcie/contract", "@orcie/relay", "@bufbuild/protobuf"];
const dependencies = Object.fromEntries(bundled.map((n) => [n, JSON.parse(fs.readFileSync(path.join(dir, "node_modules", n, "package.json"), "utf8")).version ?? "*"]));
const pkg = {
  name: "orcie", version,
  description: "Orcie: a team chat where AI agents work alongside people, run on your own machine.",
  license: "SEE LICENSE IN LICENSE",
  bin: { orcie: "orcie" },
  engines: { node: ">=22.13" },
  os: ["darwin", "linux", "win32"],
  dependencies, bundleDependencies: bundled,
};
fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
fs.writeFileSync(path.join(dir, "README.md"), [
  "# orcie", "",
  "Install: `npm i -g orcie`, then `orcie setup`.",
  "Update: `orcie update` (Orcie also tells you once a day when a newer version is out; `ORCIE_NO_UPDATE_CHECK=1` turns that off).",
  "Your data is kept outside the package, so updating or reinstalling never touches it.", "",
  "Needs Node.js 22.13 or newer and a container runtime (Docker Desktop on Windows and macOS).", "",
].join("\n"));
JS
# The same check every brew release passes (no data, tokens or test files; test controls off by default).
tools/check-release-package.sh "$pkg" >/dev/null
# Every file of the release must reach the tarball (npm drops some names by default): compare the two lists.
( cd "$pkg" && find . -type f | sed 's|^\./||' | sort ) > "$out/files.want"
( cd "$pkg" && npm pack --dry-run --json --ignore-scripts 2>/dev/null ) | node -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(j[0].files.map(f=>f.path).sort().join("\n"))' > "$out/files.got"
if ! diff -q "$out/files.want" "$out/files.got" >/dev/null; then echo "npm pack would not ship the release as it is:" >&2; diff "$out/files.want" "$out/files.got" | head -20 >&2; exit 1; fi
rm -f "$out/files.want" "$out/files.got"
tgz="$(cd "$pkg" && npm pack --ignore-scripts --pack-destination "$out" 2>/dev/null | tail -1)"
echo "$out/$tgz"
