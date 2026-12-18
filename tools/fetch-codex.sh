#!/usr/bin/env bash
# Fetches the pinned Codex CLI for one architecture and checks its SHA-256 against tools/versions.env (P1, row P).
# Used by CI's codex-gate job and by the Codex agent image build, so a tarball nobody reviewed can't get into either.
# Usage: tools/fetch-codex.sh <x64|arm64> <dest-dir>   Prints the path of the codex binary.
# codex-code-mode-host (D65 code mode) is in the same folder; the image installs both.
set -euo pipefail
arch="${1:?x64 or arm64}"; dest="${2:?destination directory}"
here="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=/dev/null
. "$here/versions.env"
case "$arch" in
  x64) want="$CODEX_LINUX_X64_SHA256"; triple="x86_64-unknown-linux-musl" ;;
  arm64) want="$CODEX_LINUX_ARM64_SHA256"; triple="aarch64-unknown-linux-musl" ;;
  *) echo "unknown architecture: $arch" >&2; exit 2 ;;
esac
mkdir -p "$dest"; cd "$dest"
tgz="openai-codex-${CODEX_VERSION}-linux-${arch}.tgz"
rm -f "$tgz"
npm pack "@openai/codex@${CODEX_VERSION}-linux-${arch}" --silent >/dev/null
got="$( (sha256sum "$tgz" 2>/dev/null || shasum -a 256 "$tgz") | cut -d' ' -f1)"
if [ "$got" != "$want" ]; then echo "Codex ${CODEX_VERSION} linux-${arch}: SHA-256 $got does not match the pin $want" >&2; exit 1; fi
rm -rf package && tar xzf "$tgz"
echo "$dest/package/vendor/$triple/bin/codex"
