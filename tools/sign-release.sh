#!/bin/sh
# D139(b): signs what a release publishes, for installs through the mirror (orcie.automapal.com/releases), where install.sh
# can't get checksums from GitHub. Writes SHA256SUMS (each single binary orcie-<version>-<platform>-<arch> in the folder, #643)
# and SHA256SUMS.sig (ed25519 over SHA256SUMS) into the folder. #643 step 5 [automapal-orcie-be-4]: the binaries are the
# release, so a folder with none is refused; Node's tarballs are no longer listed (install.sh doesn't fetch them). #1207
# [automapal-orcie-be-4]: the package orcie-<version>.tar.gz is listed when it is in the folder: an installer from 0.1.302 or
# older refuses a release whose signed list doesn't name it, before it looks for the binary (it then installs the binary).
# Refuses a key whose public half isn't the one pinned in scripts/install.sh, so nothing is signed that installs
# would refuse. The private key comes from the vault for this run only; this script never prints or copies it.
# Author: automapal-backend-dev.
# Usage: tools/sign-release.sh <version> <folder with orcie-<version>-<platform>-<arch>> <private-key.pem>
set -eu
[ $# -eq 3 ] || { echo "usage: $0 <version> <folder> <private-key.pem>" >&2; exit 2; }
version="$1"; dir="$2"; key="$3"
here="$(cd "$(dirname "$0")/.." && pwd)"
case "$version" in *[!0-9.]*|"") echo "not a version: $version" >&2; exit 2 ;; esac
bins=""
for p in linux-x64 linux-arm64 darwin-x64 darwin-arm64; do [ ! -f "$dir/orcie-$version-$p" ] || bins="$bins $p"; done
[ -n "$bins" ] || { echo "no single binary orcie-$version-<platform>-<arch> in $dir; nothing signed" >&2; exit 1; }
# The pinned key, from install.sh itself (one source).
pinned="$(sed -n 's/^RELEASE_PUBKEY="\([A-Za-z0-9+/=]*\)".*/\1/p' "$here/scripts/install.sh")"
[ -n "$pinned" ] || { echo "scripts/install.sh pins no release key yet; pin its public key first" >&2; exit 1; }
have_pub="$(openssl pkey -in "$key" -pubout 2>/dev/null | sed '1d;$d' | tr -d '\n')"
[ "$have_pub" = "$pinned" ] || { echo "this key isn't the release key pinned in scripts/install.sh; nothing signed" >&2; exit 1; }
# The fingerprint install.sh prints must be this key's, or people would compare against a wrong one.
fp="$(sed -n 's/^RELEASE_KEY_FP="\([A-Za-z0-9+/:]*\)".*/\1/p' "$here/scripts/install.sh")"
[ "$fp" = "$(sh "$here/tools/release-key-fp.sh" "$pinned")" ] || { echo "RELEASE_KEY_FP in scripts/install.sh isn't the pinned key's fingerprint (tools/release-key-fp.sh); nothing signed" >&2; exit 1; }
sha() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
out="$dir/SHA256SUMS.new"
: > "$out"
# One line per binary here; one that isn't listed is never installed from the mirror.
for p in $bins; do b="orcie-$version-$p"; printf '%s  %s\n' "$(sha "$dir/$b")" "$b" >> "$out"; done
# #1207: the compat package, for installers from 0.1.302 or older (the current install.sh never fetches it).
t="orcie-$version.tar.gz"; [ ! -f "$dir/$t" ] || printf '%s  %s\n' "$(sha "$dir/$t")" "$t" >> "$out"
openssl pkeyutl -sign -inkey "$key" -rawin -in "$out" -out "$dir/SHA256SUMS.sig.new"
# Check it the way install.sh will, with the pinned key, before publishing either file.
pub="$(mktemp)"; trap 'rm -f "$pub"' EXIT
printf -- '-----BEGIN PUBLIC KEY-----\n%s\n-----END PUBLIC KEY-----\n' "$pinned" > "$pub"
openssl pkeyutl -verify -pubin -inkey "$pub" -rawin -in "$out" -sigfile "$dir/SHA256SUMS.sig.new" >/dev/null
mv "$out" "$dir/SHA256SUMS"; mv "$dir/SHA256SUMS.sig.new" "$dir/SHA256SUMS.sig"
echo "signed $dir/SHA256SUMS ($(wc -l < "$dir/SHA256SUMS") files)"
