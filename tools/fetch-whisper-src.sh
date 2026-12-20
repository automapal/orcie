#!/bin/sh
# Fetches the pinned whisper.cpp source tarball and checks its size and SHA-256 against tools/versions.env, so only the reviewed
# source is built into the agent image's whisper-cli (#196). Prints the tarball's path. Author: automapal-orcie-be-4.
# Usage: tools/fetch-whisper-src.sh <dest-dir>
# ORCIE_WHISPER_SRC_BASE (D139(c)): a mirror of github.com/ggml-org/whisper.cpp/archive/refs/tags; the pins still decide.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
. "$here/versions.env"
dest="${1:?destination directory}"
base="${ORCIE_WHISPER_SRC_BASE:-https://github.com/ggml-org/whisper.cpp/archive/refs/tags}"
sha_of() { (sha256sum "$1" 2>/dev/null || shasum -a 256 "$1") | cut -d' ' -f1; }
size_of() { wc -c < "$1" | tr -d ' '; }
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
curl -fsSLo "$tmp/src.tar.gz" "${base%/}/v$WHISPER_CPP_VERSION.tar.gz"
[ "$(size_of "$tmp/src.tar.gz")" = "$WHISPER_CPP_SRC_SIZE" ] || { echo "whisper.cpp source: the download is $(size_of "$tmp/src.tar.gz") bytes, the pin is $WHISPER_CPP_SRC_SIZE" >&2; exit 1; }
got="$(sha_of "$tmp/src.tar.gz")"
[ "$got" = "$WHISPER_CPP_SRC_SHA256" ] || { echo "whisper.cpp source: SHA-256 $got does not match the pin $WHISPER_CPP_SRC_SHA256" >&2; exit 1; }
mkdir -p "$dest"; mv "$tmp/src.tar.gz" "$dest/whisper.cpp-$WHISPER_CPP_VERSION.tar.gz"
echo "$dest/whisper.cpp-$WHISPER_CPP_VERSION.tar.gz"
