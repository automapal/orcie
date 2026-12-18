#!/usr/bin/env bash
# Tests for tools/fetch-ffmpeg.sh (the pinned static ffmpeg of the agent image), run by tools/local-ci.sh: a download of the
# wrong size, or of the right size with other content, is refused and nothing is installed. The real download is checked by the
# image build itself. Author: automapal-backend-dev-2.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; fetch="$here/fetch-ffmpeg.sh"
. "$here/versions.env"
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
fails=0
want() { # want <exit> <name> <message regex> -- args
  local code=$1 name=$2 re=$3; shift 3
  out=$("$@" 2>&1); got=$?
  [ "$got" = "$code" ] && printf '%s' "$out" | grep -Eq "$re" || { echo "fetch-ffmpeg test FAILED: $name (want $code /$re/, got $got: $out)"; fails=1; }
  [ ! -e "$t/dest/ffmpeg" ] || { echo "fetch-ffmpeg test FAILED: $name installed a binary"; fails=1; rm -rf "$t/dest"; }
}
mkdir -p "$t/base/$FFMPEG_RELEASE"
# the right size, the wrong bytes
head -c "$FFMPEG_X64_GZ_SIZE" /dev/zero > "$t/base/$FFMPEG_RELEASE/ffmpeg-linux-x64.gz"
ORCIE_FFMPEG_BASE="file://$t/base" want 1 "right size, wrong content" "does not match the pin" "$fetch" x64 "$t/dest"
# the wrong size
printf 'short' > "$t/base/$FFMPEG_RELEASE/ffmpeg-linux-arm64.gz"
ORCIE_FFMPEG_BASE="file://$t/base" want 1 "wrong size" "the pin is $FFMPEG_ARM64_GZ_SIZE" "$fetch" arm64 "$t/dest"
# nothing to download
ORCIE_FFMPEG_BASE="file://$t/none" want 37 "no such file" "Couldn.t open file" "$fetch" x64 "$t/dest"
# an unknown architecture
want 2 "unknown architecture" "unknown architecture" "$fetch" riscv "$t/dest"
# the pins are well formed
for v in FFMPEG_X64_GZ_SHA256 FFMPEG_X64_SHA256 FFMPEG_ARM64_GZ_SHA256 FFMPEG_ARM64_SHA256; do
  printf '%s' "${!v}" | grep -Eq '^[0-9a-f]{64}$' || { echo "fetch-ffmpeg test FAILED: $v is not a SHA-256"; fails=1; }
done
[ "$fails" = 0 ] && echo "fetch-ffmpeg tests passed"; exit "$fails"
