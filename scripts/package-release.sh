#!/usr/bin/env bash
# Build a release package: everything `orcie` needs at run time, already built, nothing for development.
#   scripts/package-release.sh <version> <out-dir>
# The package keeps the repo's layout (the server finds the web app and the agent's Dockerfile by path).
set -euo pipefail
version="${1:?version}"; out="${2:?out dir}"
cd "$(dirname "${BASH_SOURCE[0]}")/.."

npm ci --ignore-scripts --no-audit --no-fund --loglevel=error
npm run --silent build -w @orcie/contract
npm run --silent build -w @orcie/web

rm -rf "$out"; mkdir -p "$out"
mkdir -p "$out/bin"; cp bin/orcie.cjs "$out/bin/"
cp orcie LICENSE NOTICE THIRD_PARTY_NOTICES.md tsconfig.base.json "$out/"
mkdir -p "$out/docs"; cp docs/THIRD_PARTY.md "$out/docs/" # NOTICE points readers at it
# `sudo orcie upgrade` (D117) runs the installer of the release already on the box. D139(b): stamped with this version, the
# oldest it installs from the mirror.
sed 's/^RELEASE_FLOOR=""$/RELEASE_FLOOR="'"$version"'"/' scripts/install.sh > "$out/install.sh"
grep -qx "RELEASE_FLOOR=\"$version\"" "$out/install.sh" || { echo "couldn't stamp install.sh with $version" >&2; exit 1; }
cp .dockerignore "$out/" 2>/dev/null || true
printf '%s\n' "$version" > "$out/RELEASE"

# Server (D121): one bundle per entry the wrapper and the CLI run, with the contract and the relay client inside, so the release
# carries no node_modules and npm installs no dependencies. Its package.json is only what Node reads: ESM.
node scripts/bundle-server.mjs "$out"
printf '{ "name": "@orcie/server", "private": true, "type": "module" }\n' > "$out/packages/server/package.json"
# Web app: the static build only.
mkdir -p "$out/apps/web"; cp -R apps/web/dist "$out/apps/web/dist"
# Agent image source: built into a container image on first setup.
mkdir -p "$out/packages/agent"
( cd packages/agent && tar --exclude node_modules --exclude dist --exclude test -cf - . ) | ( cd "$out/packages/agent" && tar -xf - )
# The Codex agent image (P1) fetches the pinned Codex CLI and checks its SHA-256 with these two files; docker-mirrors.sh
# points apt and npm at the owner's mirrors in every image (D139(c)).
mkdir -p "$out/tools"; cp tools/fetch-codex.sh tools/fetch-gemini.sh tools/fetch-protoc.sh tools/fetch-ffmpeg.sh tools/fetch-whisper-src.sh tools/docker-mirrors.sh tools/versions.env "$out/tools/"
# Browser sidecar image source (agent-browser B2) and its seccomp profile, which the server passes to Docker.
mkdir -p "$out/packages/browser"
# chromium-policy.json is COPY'd by the Dockerfile; apparmor/orcie-browser is the profile the owner loads on the Docker host (D58a).
( cd packages/browser && tar --exclude node_modules -cf - Dockerfile src mcp/package.json mcp/package-lock.json seccomp chromium-policy.json apparmor/orcie-browser ) | ( cd "$out/packages/browser" && tar -xf - )
# #642 slice 3: the connector sidecar image source (local MCP servers). [automapal-orcie-be-2]
mkdir -p "$out/packages/connectors"
( cd packages/connectors && tar -cf - Dockerfile src ) | ( cd "$out/packages/connectors" && tar -xf - )

# Source maps: only the server bundles' (relative paths, checked by bundle-server.mjs); any other map is dropped.
find "$out" -name '*.map' ! -path "$out/packages/server/dist/*" -delete
echo "orcie $version packaged in $out ($(du -sh "$out" | cut -f1))"
