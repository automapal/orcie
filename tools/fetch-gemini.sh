#!/usr/bin/env bash
# Fetches the pinned Gemini CLI and checks its SHA-256 against tools/versions.env (D103).
# Used by the Gemini agent image build and CI, so a tarball nobody reviewed can't get into either.
# Usage: tools/fetch-gemini.sh <dest-dir>   Prints the path of the CLI's entry script (run it with node).
set -euo pipefail
dest="${1:?destination directory}"
here="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=/dev/null
. "$here/versions.env"
mkdir -p "$dest"; cd "$dest"
tgz="google-gemini-cli-${GEMINI_CLI_VERSION}.tgz"
rm -f "$tgz"
npm pack "@google/gemini-cli@${GEMINI_CLI_VERSION}" --silent >/dev/null
got="$( (sha256sum "$tgz" 2>/dev/null || shasum -a 256 "$tgz") | cut -d' ' -f1)"
if [ "$got" != "$GEMINI_CLI_SHA256" ]; then echo "Gemini CLI ${GEMINI_CLI_VERSION}: SHA-256 $got does not match the pin $GEMINI_CLI_SHA256" >&2; exit 1; fi
rm -rf package && tar xzf "$tgz"
echo "$dest/package/bundle/gemini.js"
