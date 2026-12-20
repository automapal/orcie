#!/usr/bin/env bash
# Tests for tools/fetch-whisper-src.sh, run by tools/local-ci.sh: a download of the wrong size, or of the right size with other
# content, is refused and nothing is left behind; the pins are well formed. The real download is checked by the image build.
# Author: automapal-orcie-be-4.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; fetch="$here/fetch-whisper-src.sh"
. "$here/versions.env"
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
fails=0
want() { # want <exit> <name> <message regex> -- args
  local code=$1 name=$2 re=$3; shift 3
  out=$("$@" 2>&1); got=$?
  [ "$got" = "$code" ] && printf '%s' "$out" | grep -Eq "$re" || { echo "fetch-whisper-src test FAILED: $name (want $code /$re/, got $got: $out)"; fails=1; }
  [ -z "$(ls -A "$t/dest" 2>/dev/null)" ] || { echo "fetch-whisper-src test FAILED: $name left a file"; fails=1; rm -rf "$t/dest"; }
}
mkdir -p "$t/a" "$t/b"
head -c "$WHISPER_CPP_SRC_SIZE" /dev/zero > "$t/a/v$WHISPER_CPP_VERSION.tar.gz"
ORCIE_WHISPER_SRC_BASE="file://$t/a" want 1 "right size, wrong content" "does not match the pin" "$fetch" "$t/dest"
printf 'short' > "$t/b/v$WHISPER_CPP_VERSION.tar.gz"
ORCIE_WHISPER_SRC_BASE="file://$t/b/" want 1 "wrong size" "the pin is $WHISPER_CPP_SRC_SIZE" "$fetch" "$t/dest"
ORCIE_WHISPER_SRC_BASE="file://$t/none" want 37 "no such file" "Couldn.t open file" "$fetch" "$t/dest"
for v in WHISPER_CPP_SRC_SHA256 WHISPER_MODEL_SHA256; do
  printf '%s' "${!v}" | grep -Eq '^[0-9a-f]{64}$' || { echo "fetch-whisper-src test FAILED: $v is not a SHA-256"; fails=1; }
done
for v in WHISPER_CPP_SRC_SIZE WHISPER_MODEL_SIZE; do
  printf '%s' "${!v}" | grep -Eq '^[1-9][0-9]*$' || { echo "fetch-whisper-src test FAILED: $v is not a size"; fails=1; }
done
printf '%s' "$WHISPER_MODEL_FILE" | grep -Eq '^ggml-[a-z0-9._-]+\.bin$' || { echo "fetch-whisper-src test FAILED: WHISPER_MODEL_FILE is odd"; fails=1; }
[ "$fails" = 0 ] && echo "fetch-whisper-src tests passed"; exit "$fails"
