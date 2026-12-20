#!/bin/sh
# Fetches the pinned static ffmpeg for one architecture and checks size and SHA-256 against tools/versions.env, both of the
# download and of the unpacked binary, so a build nobody reviewed can't get into the agent image. Run in the image build with its
# own curl and gzip. Prints the path of the ffmpeg binary. Author: automapal-backend-dev-2.
# Usage: tools/fetch-ffmpeg.sh <x64|arm64> <dest-dir>      (no argument for the architecture: this machine's)
# ORCIE_FFMPEG_BASE (D139(c)): a mirror of ffmpeg-static's GitHub releases folder; the size and SHA-256 pins still decide what is
# accepted. The tests point it at a local folder.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
. "$here/versions.env"
arch="${1:-}"
if [ -z "$arch" ]; then case "$(uname -m)" in x86_64|amd64) arch=x64 ;; aarch64|arm64) arch=arm64 ;; *) echo "no pinned ffmpeg for $(uname -m)" >&2; exit 2 ;; esac; fi
dest="${2:?destination directory}"
case "$arch" in
  x64) gz_size=$FFMPEG_X64_GZ_SIZE; gz_sha=$FFMPEG_X64_GZ_SHA256; size=$FFMPEG_X64_SIZE; sha=$FFMPEG_X64_SHA256 ;;
  arm64) gz_size=$FFMPEG_ARM64_GZ_SIZE; gz_sha=$FFMPEG_ARM64_GZ_SHA256; size=$FFMPEG_ARM64_SIZE; sha=$FFMPEG_ARM64_SHA256 ;;
  *) echo "unknown architecture: $arch (x64 or arm64)" >&2; exit 2 ;;
esac
sha_of() { (sha256sum "$1" 2>/dev/null || shasum -a 256 "$1") | cut -d' ' -f1; }
size_of() { wc -c < "$1" | tr -d ' '; }
base="${ORCIE_FFMPEG_BASE:-https://github.com/eugeneware/ffmpeg-static/releases/download}"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
curl -fsSLo "$tmp/ffmpeg.gz" "${base%/}/$FFMPEG_RELEASE/ffmpeg-linux-$arch.gz"
[ "$(size_of "$tmp/ffmpeg.gz")" = "$gz_size" ] || { echo "ffmpeg $arch: the download is $(size_of "$tmp/ffmpeg.gz") bytes, the pin is $gz_size" >&2; exit 1; }
got="$(sha_of "$tmp/ffmpeg.gz")"
[ "$got" = "$gz_sha" ] || { echo "ffmpeg $arch: SHA-256 $got does not match the pin $gz_sha" >&2; exit 1; }
gzip -dc "$tmp/ffmpeg.gz" > "$tmp/ffmpeg"
[ "$(size_of "$tmp/ffmpeg")" = "$size" ] || { echo "ffmpeg $arch: the unpacked binary is $(size_of "$tmp/ffmpeg") bytes, the pin is $size" >&2; exit 1; }
got="$(sha_of "$tmp/ffmpeg")"
[ "$got" = "$sha" ] || { echo "ffmpeg $arch: the unpacked binary's SHA-256 $got does not match the pin $sha" >&2; exit 1; }
mkdir -p "$dest"; mv "$tmp/ffmpeg" "$dest/ffmpeg"; chmod 0755 "$dest/ffmpeg"
echo "$dest/ffmpeg"
