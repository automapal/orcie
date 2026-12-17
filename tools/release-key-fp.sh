#!/bin/sh
# D139(b): the release key's fingerprint, as install.sh prints it first and the install docs list it, so a person can check
# that the install.sh they run pins the real key. SHA256: then the base64 (no padding) of SHA-256 over the public key's
# DER, the form ssh uses. Prints nothing secret: it reads only the public key. Author: automapal-backend-dev.
# Usage: tools/release-key-fp.sh [base64 public key]   (default: the RELEASE_PUBKEY pinned in scripts/install.sh)
set -eu
here="$(cd "$(dirname "$0")/.." && pwd)"
pub="${1:-$(sed -n 's/^RELEASE_PUBKEY="\([A-Za-z0-9+/=]*\)".*/\1/p' "$here/scripts/install.sh")}"
[ -n "$pub" ] || { echo "no release key pinned in scripts/install.sh" >&2; exit 1; }
case "$pub" in *[!A-Za-z0-9+/=]*) echo "not a base64 key" >&2; exit 2 ;; esac
if command -v node >/dev/null 2>&1; then
  node -e 'process.stdout.write("SHA256:"+require("crypto").createHash("sha256").update(Buffer.from(process.argv[1],"base64")).digest("base64").replace(/=+$/,"")+"\n")' "$pub"
else
  printf 'SHA256:%s\n' "$(printf '%s' "$pub" | openssl base64 -d -A | openssl dgst -sha256 -binary | openssl base64 -A | tr -d '=')"
fi
