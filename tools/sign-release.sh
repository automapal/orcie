#!/bin/sh
# D139(b): signs what a release publishes, for installs through the mirror (orcie.automapal.com/releases), where install.sh
# can't get checksums from GitHub. Writes SHA256SUMS (the Orcie tarball, the four Node tarballs install.sh may fetch, and each
# single binary orcie-<version>-<platform>-<arch> that is in the folder, #643) and
# SHA256SUMS.sig (ed25519 over SHA256SUMS) into the folder. Refuses a key whose public half isn't the one pinned in
# scripts/install.sh, so nothing is signed that installs would refuse. The private key comes from the vault for this run
# only; this script never prints or copies it. Author: automapal-backend-dev.
# Usage: tools/sign-release.sh <version> <folder with orcie-<version>.tar.gz> <private-key.pem> <Node's SHASUMS256.txt>
set -eu
[ $# -eq 4 ] || { echo "usage: $0 <version> <folder> <private-key.pem> <node SHASUMS256.txt>" >&2; exit 2; }
version="$1"; dir="$2"; key="$3"; nodesums="$4"
here="$(cd "$(dirname "$0")/.." && pwd)"
case "$version" in *[!0-9.]*|"") echo "not a version: $version" >&2; exit 2 ;; esac
tar="$dir/orcie-$version.tar.gz"
[ -f "$tar" ] || { echo "no $tar" >&2; exit 1; }
# The Node version and the pinned key, from install.sh itself (one source).
node_version="$(sed -n 's/^NODE_VERSION="\${ORCIE_NODE_VERSION:-\([0-9.]*\)}".*/\1/p' "$here/scripts/install.sh")"
pinned="$(sed -n 's/^RELEASE_PUBKEY="\([A-Za-z0-9+/=]*\)".*/\1/p' "$here/scripts/install.sh")"
[ -n "$node_version" ] || { echo "couldn't read NODE_VERSION from scripts/install.sh" >&2; exit 1; }
[ -n "$pinned" ] || { echo "scripts/install.sh pins no release key yet; pin its public key first" >&2; exit 1; }
have_pub="$(openssl pkey -in "$key" -pubout 2>/dev/null | sed '1d;$d' | tr -d '\n')"
[ "$have_pub" = "$pinned" ] || { echo "this key isn't the release key pinned in scripts/install.sh; nothing signed" >&2; exit 1; }
# The fingerprint install.sh prints must be this key's, or people would compare against a wrong one.
fp="$(sed -n 's/^RELEASE_KEY_FP="\([A-Za-z0-9+/:]*\)".*/\1/p' "$here/scripts/install.sh")"
[ "$fp" = "$(sh "$here/tools/release-key-fp.sh" "$pinned")" ] || { echo "RELEASE_KEY_FP in scripts/install.sh isn't the pinned key's fingerprint (tools/release-key-fp.sh); nothing signed" >&2; exit 1; }
sha() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
out="$dir/SHA256SUMS.new"
printf '%s  orcie-%s.tar.gz\n' "$(sha "$tar")" "$version" > "$out"
for p in linux-x64 linux-arm64 darwin-x64 darwin-arm64; do
  n="node-v$node_version-$p.tar.gz"
  line="$(grep -E "^[0-9a-f]{64}  $n\$" "$nodesums" || true)"
  [ -n "$line" ] || { echo "no $n in $nodesums" >&2; rm -f "$out"; exit 1; }
  printf '%s\n' "$line" >> "$out"
done
# #643: the single binaries are optional (a release may have none yet); each one that is here is listed, so install.sh on
# the mirror can check it. One that isn't listed is never installed from the mirror.
for p in linux-x64 linux-arm64 darwin-x64 darwin-arm64; do
  b="orcie-$version-$p"
  if [ -f "$dir/$b" ]; then printf '%s  %s\n' "$(sha "$dir/$b")" "$b" >> "$out"; fi
done
openssl pkeyutl -sign -inkey "$key" -rawin -in "$out" -out "$dir/SHA256SUMS.sig.new"
# Check it the way install.sh will, with the pinned key, before publishing either file.
pub="$(mktemp)"; trap 'rm -f "$pub"' EXIT
printf -- '-----BEGIN PUBLIC KEY-----\n%s\n-----END PUBLIC KEY-----\n' "$pinned" > "$pub"
openssl pkeyutl -verify -pubin -inkey "$pub" -rawin -in "$out" -sigfile "$dir/SHA256SUMS.sig.new" >/dev/null
mv "$out" "$dir/SHA256SUMS"; mv "$dir/SHA256SUMS.sig.new" "$dir/SHA256SUMS.sig"
echo "signed $dir/SHA256SUMS ($(wc -l < "$dir/SHA256SUMS") files)"
