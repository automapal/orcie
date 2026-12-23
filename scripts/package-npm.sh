#!/usr/bin/env bash
# D121: the npm package `@automapal/orcie` (command `orcie`), made from the release package (scripts/package-release.sh), so npm ships exactly what brew and
# the Linux installer ship. Prints the tarball's path.
#   scripts/package-npm.sh <version> <out-dir> [<source commit>]
#   scripts/package-npm.sh --from <release-dir> <version> <out-dir>   (release-brew.sh: the brew release's own build, as it is)
# The release folder becomes the package root: package.json is added and the `orcie` wrapper is the command. The server is
# already bundled (scripts/bundle-server.mjs), so the package has no dependencies and no install scripts.
# Publishing is separate (tools/npm-dry-run.sh publishes to a local registry; a real publish needs the owner's npm token).
set -euo pipefail
from=""; if [ "${1:-}" = "--from" ]; then from="${2:?release dir}"; shift 2; fi
version="${1:?version}"; out="${2:?out dir}"; commit="${3:-}"
printf '%s' "$version" | grep -Eq '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$' || { echo "version must be x.y.z, got '$version'" >&2; exit 1; }
cd "$(dirname "${BASH_SOURCE[0]}")/.."
mkdir -p "$out"; out="$(cd "$out" && pwd)"
pkg="$out/package"
if [ -n "$from" ]; then
  # The same build brew ships: copied as it is, RELEASE included, and its version must be this one.
  [ -f "$from/RELEASE" ] || { echo "not a release folder: $from" >&2; exit 1; }
  [ "$(sed -n 1p "$from/RELEASE")" = "$version" ] || { echo "the release folder is $(sed -n 1p "$from/RELEASE"), not $version" >&2; exit 1; }
  rm -rf "$pkg"; mkdir -p "$pkg"; cp -R "$from/." "$pkg/"
  [ ! -e "$pkg/package.json" ] && [ ! -e "$pkg/README.md" ] || { echo "the release folder already has a package.json or README.md" >&2; exit 1; }
else
  scripts/package-release.sh "$version" "$pkg" >/dev/null 2>"$out/build.log" || { cat "$out/build.log" >&2; exit 1; }
  rm -f "$out/build.log"
  [ -n "$commit" ] && printf '%s\n%s\n' "$version" "$commit" > "$pkg/RELEASE"
fi
# Owner #539: npm ships no source maps. The server's maps embed the full TypeScript sources (bundle-server.mjs: sourcesContent),
# so they stay in the brew/Linux release only. The `//# sourceMappingURL` comments left behind are inert (nothing runs Node
# with --enable-source-maps). check-npm-matches-release.sh compares the release minus its *.map files.
find "$pkg" -name '*.map' -type f -delete
node - "$pkg" "$version" <<'JS'
const [dir, version] = process.argv.slice(2);
const fs = require("fs"), path = require("path");
// Exactly these ship (D121: `files` is explicit, so nothing else can); the pack check below fails if the release grows a file
// that isn't covered, or a listed one is missing.
const files = ["orcie", "bin/orcie.cjs", "RELEASE", "LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md", "docs/THIRD_PARTY.md", "install.sh", "tsconfig.base.json", ".dockerignore",
  "apps/web/dist", "packages/server", "packages/agent", "packages/browser", "packages/connectors", "tools"];
for (const f of files) if (!fs.existsSync(path.join(dir, f))) { console.error(`the release has no ${f}`); process.exit(1); }
const pkg = {
  name: "@automapal/orcie", version,
  description: "Orcie: a team chat where AI agents work alongside people, run on your own machine.",
  license: "Apache-2.0",
  author: "Automapal Inc.",
  repository: { type: "git", url: "git+https://github.com/automapal/orcie.git" },
  // A Node script, so the command works on Windows too (no bash there); on macOS and Linux it runs the bash wrapper.
  bin: { orcie: "bin/orcie.cjs" },
  // The entry point itself refuses Node older than 22.13.
  engines: { node: ">=22.13" },
  os: ["darwin", "linux", "win32"],
  files,
  // No dependencies and no scripts: installing fetches nothing else and runs none of our code.
};
fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
fs.writeFileSync(path.join(dir, "README.md"), [
  "# orcie", "",
  "Orcie is a team chat where AI agents work alongside people, run on your own machine.", "",
  "## What you need", "",
  "- Node.js 22.13 or newer.",
  "- A container engine, installed and running (see your system below). Every agent runs in its own container.",
  "- An AI account: Claude, ChatGPT or Gemini, or an OpenRouter key. To try Orcie without Docker or an AI account, run `orcie setup --fake`.", "",
  "## Install", "",
  "```sh",
  "npm install -g @automapal/orcie",
  "orcie setup",
  "```", "",
  "Setup asks for a port (8088 by default), signs you in to your AI provider, builds the agent image, starts the server and prints a one-time sign-in link. `orcie version` shows the installed release.", "",
  "### macOS", "",
  "1. Install and start Docker Desktop (Colima or OrbStack work too).",
  "2. Run `npm install -g @automapal/orcie` (or `brew install --cask automapal/tap/orcie`), then `orcie setup`.",
  "3. Optional: `orcie autostart on` starts Orcie when you log in (a LaunchAgent).", "",
  "### Linux", "",
  "1. Install Docker Engine, start it, and make sure your user can run `docker` without sudo.",
  "2. Run `npm install -g @automapal/orcie`, then `orcie setup`.",
  "3. Optional: `orcie autostart on` adds a systemd user unit. To keep Orcie running while you are logged out, Orcie prints the `loginctl enable-linger` command to run yourself.",
  "4. For a shared team server, run `sudo orcie setup --server`.", "",
  "### Windows 10 and 11", "",
  "1. Install Docker Desktop with the WSL 2 backend and start it.",
  "2. In PowerShell, run `npm install -g @automapal/orcie`, then `orcie setup`.",
  "3. Optional: `orcie autostart on` adds a Task Scheduler task.",
  "4. Your data is in `%LOCALAPPDATA%\\Orcie\\data`. If you choose your own data folder, keep its path short or turn on Windows long paths.", "",
  "## Update", "",
  "Run `orcie update`. Orcie also tells you once a day when a newer version is out; `ORCIE_NO_UPDATE_CHECK=1` turns that off.",
  "Your data is kept outside the package, so updating or reinstalling never touches it.", "",
  "## Licence", "",
  "Copyright 2026 Automapal Inc.", "",
  "Licensed under the Apache License 2.0 (LICENSE); third-party notices are in NOTICE and THIRD_PARTY_NOTICES.md.", "",
].join("\n"));
JS
# The same check every brew release passes (no data, tokens or test files; test controls off by default).
tools/check-release-package.sh "$pkg" >/dev/null
# What the package must never be: the private cloud, a licence other than the repo's Apache-2.0 text, missing notices.
[ ! -e "$pkg/packages/cloud" ] || { echo "the package contains packages/cloud" >&2; exit 1; }
cmp -s LICENSE "$pkg/LICENSE" && grep -q "Apache License" "$pkg/LICENSE" || { echo "the package's LICENSE is not the repo's Apache-2.0 text" >&2; exit 1; }
[ -s "$pkg/NOTICE" ] && [ -s "$pkg/THIRD_PARTY_NOTICES.md" ] || { echo "NOTICE or THIRD_PARTY_NOTICES.md is missing" >&2; exit 1; }
tools/check-notice-refs.sh "$pkg" || exit 1
[ ! -d "$pkg/node_modules" ] || { echo "the package carries node_modules" >&2; exit 1; }
# Every file of the release must reach the tarball (npm drops some names by default): compare the two lists.
# Both lists go through the same byte-order sort (LC_ALL=C): a locale-aware sort ordered them differently on a Mac.
( cd "$pkg" && find . -type f | sed 's|^\./||' | LC_ALL=C sort ) > "$out/files.want"
# npm 10/11 print an array of packs, npm 12 an object keyed by package name.
( cd "$pkg" && npm pack --dry-run --json --ignore-scripts 2>/dev/null ) | node -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8"));const p=Array.isArray(j)?j[0]:Object.values(j)[0];console.log(p.files.map(f=>f.path).join("\n"))' | LC_ALL=C sort > "$out/files.got"
if ! diff -q <(grep -vx 'package.json' "$out/files.want") <(grep -vx 'package.json' "$out/files.got") >/dev/null; then echo "npm pack would not ship the release as it is:" >&2; diff "$out/files.want" "$out/files.got" | head -20 >&2; exit 1; fi
rm -f "$out/files.want" "$out/files.got"
tgz="$(cd "$pkg" && npm pack --ignore-scripts --pack-destination "$out" 2>/dev/null | tail -1)"
echo "$out/$tgz"
