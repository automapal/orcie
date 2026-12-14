#!/usr/bin/env bash
# Build a release package: everything `orcie` needs at run time, already built, nothing for development.
#   scripts/package-release.sh <version> <out-dir>
# The package keeps the repo's layout (the server finds the web app and the agent's Dockerfile by path).
set -euo pipefail
version="${1:?version}"; out="${2:?out dir}"
cd "$(dirname "${BASH_SOURCE[0]}")/.."

npm ci --ignore-scripts --no-audit --no-fund --loglevel=error
npm run --silent build -w @orcie/contract
npm run --silent build -w @orcie/relay
npm run --silent build -w @orcie/server
npm run --silent build -w @orcie/web

rm -rf "$out"; mkdir -p "$out"
cp orcie LICENSE tsconfig.base.json "$out/"
cp scripts/install.sh "$out/install.sh" # `sudo orcie upgrade` (D117) runs the installer of the release already on the box
cp .dockerignore "$out/" 2>/dev/null || true
printf '%s\n' "$version" > "$out/RELEASE"

# Server and contract: package.json and built output only.
for w in packages/contract packages/server; do
  mkdir -p "$out/$w"; cp "$w/package.json" "$out/$w/"; cp -R "$w/dist" "$out/$w/dist"
done
# Web app: the static build only.
mkdir -p "$out/apps/web"; cp -R apps/web/dist "$out/apps/web/dist"
# Agent image source: built into a container image on first setup.
mkdir -p "$out/packages/agent"
( cd packages/agent && tar --exclude node_modules --exclude dist --exclude test -cf - . ) | ( cd "$out/packages/agent" && tar -xf - )
# The Codex agent image (P1) fetches the pinned Codex CLI and checks its SHA-256 with these two files.
mkdir -p "$out/tools"; cp tools/fetch-codex.sh tools/fetch-gemini.sh tools/fetch-protoc.sh tools/versions.env "$out/tools/"
# Browser sidecar image source (agent-browser B2) and its seccomp profile, which the server passes to Docker.
mkdir -p "$out/packages/browser"
# chromium-policy.json is COPY'd by the Dockerfile; apparmor/orcie-browser is the profile the owner loads on the Docker host (D58a).
( cd packages/browser && tar --exclude node_modules -cf - Dockerfile src mcp/package.json mcp/package-lock.json seccomp chromium-policy.json apparmor/orcie-browser ) | ( cd "$out/packages/browser" && tar -xf - )

# Run-time dependencies: the contract and the relay's tunnel client (C1) as real folders, not workspace links, and the contract's
# one dependency.
mkdir -p "$out/node_modules/@orcie/contract" "$out/node_modules/@orcie/relay" "$out/node_modules/@bufbuild"
cp packages/contract/package.json "$out/node_modules/@orcie/contract/"; cp -R packages/contract/dist "$out/node_modules/@orcie/contract/dist"
cp packages/relay/package.json "$out/node_modules/@orcie/relay/"; cp -R packages/relay/dist "$out/node_modules/@orcie/relay/dist"
cp -R node_modules/@bufbuild/protobuf "$out/node_modules/@bufbuild/protobuf"

# No source maps: they carry build paths.
find "$out" -name '*.map' -delete
echo "orcie $version packaged in $out ($(du -sh "$out" | cut -f1))"
