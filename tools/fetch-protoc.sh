#!/bin/sh
# Fetches the pinned protoc release for this machine and checks the zip's SHA-256 against tools/versions.env (QA, PR #35),
# so a container without protoc gets exactly the reviewed build. Installs into ~/.cache/orcie-protoc-<version>, which
# tools/local-ci.sh puts first on PATH when it exists. Prints the path of the protoc binary.
# Usage: tools/fetch-protoc.sh
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
. "$here/versions.env"
case "$(uname -s)-$(uname -m)" in
  Linux-aarch64|Linux-arm64) plat=linux-aarch_64; want=$PROTOC_LINUX_AARCH64_SHA256 ;;
  Linux-x86_64) plat=linux-x86_64; want=$PROTOC_LINUX_X86_64_SHA256 ;;
  Darwin-arm64) plat=osx-aarch_64; want=$PROTOC_OSX_AARCH64_SHA256 ;;
  Darwin-x86_64) plat=osx-x86_64; want=$PROTOC_OSX_X86_64_SHA256 ;;
  *) echo "no pinned protoc for $(uname -s)-$(uname -m)" >&2; exit 2 ;;
esac
dest="$HOME/.cache/orcie-protoc-$PROTOC_VERSION"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
zip="$tmp/protoc.zip"
# ORCIE_PROTOC_BASE (D139(c)): a mirror of the GitHub releases folder; the SHA-256 pin below still decides what is accepted.
base="${ORCIE_PROTOC_BASE:-https://github.com/protocolbuffers/protobuf/releases/download}"
curl -fsSLo "$zip" "${base%/}/v${PROTOC_VERSION}/protoc-${PROTOC_VERSION}-${plat}.zip"
got="$( (sha256sum "$zip" 2>/dev/null || shasum -a 256 "$zip") | cut -d' ' -f1)"
[ "$got" = "$want" ] || { echo "protoc ${PROTOC_VERSION} ${plat}: SHA-256 $got does not match the pin $want" >&2; exit 1; }
mkdir -p "$tmp/x" && (cd "$tmp/x" && unzip -q "$zip")
rm -rf "$dest" && mkdir -p "$(dirname "$dest")" && mv "$tmp/x" "$dest" && chmod 0755 "$dest/bin/protoc"
echo "$dest/bin/protoc"
