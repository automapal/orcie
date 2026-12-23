#!/bin/sh
# Owner #579/#581 (2026-12-22): publishes one release's prebuilt images, so `orcie setup` pulls them instead of building four
# images on the user's machine. Called by scripts/release-brew.sh after the release; a failure here never undoes that release
# (setup then builds locally, as before). [automapal-orcie-lead]
#
#   tools/publish-images.sh <version> <release package folder> <commit>
#
# - Built from the release package (the bundles, D95), never from src: the same files `orcie setup` would build from.
# - Each image carries the D47 build label "<version>+<commit>"; setup keeps a pulled image only when its label is that build.
# - Tag: the build id with + as - (imageTag in packages/server/src/cli/ops.ts), e.g. ghcr.io/automapal/orcie-agent:0.2.3-<sha>.
# - ORCIE_IMAGE_PUBLISH: the registry (default ghcr.io/automapal); `off`: nothing is published, and it says so.
# - ORCIE_IMAGE_PLATFORMS: default linux/amd64,linux/arm64 (Linux servers and Apple-silicon Macs).
# Needs `docker buildx` and a `docker login` to the registry with write access (ghcr: a token with write:packages); the
# packages must be public, as setup pulls without signing in.
set -eu
[ $# -eq 3 ] || { echo "usage: $0 <version> <package folder> <commit>" >&2; exit 2; }
ver="$1"; pkg="$2"; sha="$3"
case "$ver" in *[!0-9.]*|"") echo "not a version: $ver" >&2; exit 2 ;; esac
case "$sha" in *[!0-9a-f]*|"") echo "not a commit: $sha" >&2; exit 2 ;; esac
reg="${ORCIE_IMAGE_PUBLISH:-ghcr.io/automapal}"
[ "$reg" != off ] || { echo "note: ORCIE_IMAGE_PUBLISH=off; no prebuilt images for $ver (setup builds them)."; exit 0; }
platforms="${ORCIE_IMAGE_PLATFORMS:-linux/amd64,linux/arm64}"
label="$(sed -n 's/^export const IMAGE_BUILD_LABEL = "\(.*\)";.*/\1/p' "$(dirname "$0")/../packages/server/src/domain/agent-containers.ts")"
[ -n "$label" ] || { echo "couldn't read IMAGE_BUILD_LABEL" >&2; exit 1; }
docker buildx version >/dev/null 2>&1 || { echo "note: no docker buildx here; no prebuilt images for $ver."; exit 1; }
build="$ver+$sha"; tag="$ver-$sha"
failed=0
for x in "orcie-agent packages/agent/Dockerfile" "orcie-browser packages/browser/Dockerfile" \
         "orcie-agent-codex packages/agent/Dockerfile.codex" "orcie-agent-gemini packages/agent/Dockerfile.gemini" \
         "orcie-connectors packages/connectors/Dockerfile"; do
  name="${x%% *}"; file="${x#* }"
  [ -f "$pkg/$file" ] || { echo "no $file in the package" >&2; failed=1; continue; }
  if ( cd "$pkg" && docker buildx build --platform "$platforms" --label "$label=$build" -t "$reg/$name:$tag" -f "$file" --push . ); then
    echo "published $reg/$name:$tag"
  else echo "note: $reg/$name:$tag was not published (see above)."; failed=1; fi
done
exit "$failed"
