#!/bin/sh
# D139(b): puts one release on the Orcie mirror (orcie.automapal.com/releases, the cloud's ORCIE_CLOUD_RELEASES_DIR), for
# installs where GitHub can't be reached. Called by scripts/release-brew.sh after the GitHub release; a failure here never
# undoes that release. Author: automapal-backend-dev.
#
#   tools/publish-mirror.sh <version> <folder with orcie-<version>.tar.gz and its .sha256> <the release's stamped install.sh>
#
# The folder may also hold the single binaries, orcie-<version>-<platform>-<arch>, each with its .sha256 (#643). Each one there
# is checked against its .sha256, staged, and listed in the signed SHA256SUMS; one without a .sha256, or that doesn't match it,
# stops the run before anything is uploaded.
#
# 1. The release key goes into a 0600 temp file for this run only, removed on exit, never printed: from ORCIE_RELEASE_KEY_FILE
#    if set (a PEM file), else from the macOS login keychain (service ORCIE_RELEASE_KEY_SERVICE, default
#    orcie-release-signing-key, holding the base64 of the PEM).
# 2. Node's four tarballs for the NODE_VERSION install.sh pins, from nodejs.org (ORCIE_NODE_DIST), each checked against
#    nodejs.org's SHASUMS256.txt.
# 3. tools/sign-release.sh writes SHA256SUMS and SHA256SUMS.sig (it refuses a key that isn't the one pinned in install.sh).
# 4. Upload to ORCIE_MIRROR_DEST (a local folder, or an rsync-over-ssh host:folder, set on the release Mac only): the
#    version folder and Node first, then install.sh and LATEST, so LATEST never names a version that isn't there yet.
#    Unset: nothing is uploaded, and it says so.
set -eu
[ $# -eq 3 ] || { echo "usage: $0 <version> <assets folder> <install.sh>" >&2; exit 2; }
ver="$1"; assets="$2"; installer="$3"
here="$(cd "$(dirname "$0")/.." && pwd)"
case "$ver" in *[!0-9.]*|"") echo "not a version: $ver" >&2; exit 2 ;; esac
dest="${ORCIE_MIRROR_DEST:-}"
[ -n "$dest" ] || { echo "note: ORCIE_MIRROR_DEST is not set; orcie $ver is not on the mirror."; exit 0; }
for f in "$assets/orcie-$ver.tar.gz" "$assets/orcie-$ver.tar.gz.sha256" "$installer"; do [ -f "$f" ] || { echo "no $f" >&2; exit 1; }; done
grep -qx "RELEASE_FLOOR=\"$ver\"" "$installer" || { echo "$installer isn't stamped with $ver" >&2; exit 1; }
node_version="$(sed -n 's/^NODE_VERSION="\${ORCIE_NODE_VERSION:-\([0-9.]*\)}".*/\1/p' "$here/scripts/install.sh")"
[ -n "$node_version" ] || { echo "couldn't read NODE_VERSION from scripts/install.sh" >&2; exit 1; }

umask 077
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT INT TERM
key="$work/release.pem"
if [ -n "${ORCIE_RELEASE_KEY_FILE:-}" ]; then cp "$ORCIE_RELEASE_KEY_FILE" "$key"
else
  command -v security >/dev/null 2>&1 || { echo "no ORCIE_RELEASE_KEY_FILE and no macOS keychain here; nothing signed" >&2; exit 1; }
  security find-generic-password -s "${ORCIE_RELEASE_KEY_SERVICE:-orcie-release-signing-key}" -w 2>/dev/null | openssl base64 -d -A > "$key" \
    || { echo "couldn't read the release key from the keychain; nothing signed" >&2; exit 1; }
fi
[ -s "$key" ] || { echo "the release key is empty; nothing signed" >&2; exit 1; }
chmod 600 "$key"

stage="$work/stage"; nd="$stage/node/v$node_version"
mkdir -p "$stage/$ver" "$nd"
cp "$assets/orcie-$ver.tar.gz" "$assets/orcie-$ver.tar.gz.sha256" "$stage/$ver/"
sha() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
for p in linux-x64 linux-arm64 darwin-x64 darwin-arm64; do
  b="orcie-$ver-$p"
  [ -f "$assets/$b" ] || continue
  [ -f "$assets/$b.sha256" ] || { echo "no $assets/$b.sha256; nothing uploaded" >&2; exit 1; }
  [ "$(cut -d' ' -f1 < "$assets/$b.sha256")" = "$(sha "$assets/$b")" ] || { echo "$b didn't match its .sha256; nothing uploaded" >&2; exit 1; }
  cp "$assets/$b" "$assets/$b.sha256" "$stage/$ver/"
done
dist="${ORCIE_NODE_DIST:-https://nodejs.org/dist}/v$node_version"
curl -fsSL --proto '=https,file' -o "$nd/SHASUMS256.txt" "$dist/SHASUMS256.txt" || { echo "couldn't get Node's SHASUMS256.txt" >&2; exit 1; }
for p in linux-x64 linux-arm64 darwin-x64 darwin-arm64; do
  n="node-v$node_version-$p.tar.gz"
  want="$(grep -E "^[0-9a-f]{64}  $n\$" "$nd/SHASUMS256.txt" | cut -d' ' -f1 || true)"
  [ -n "$want" ] || { echo "no $n in Node's SHASUMS256.txt" >&2; exit 1; }
  curl -fsSL --proto '=https,file' -o "$nd/$n" "$dist/$n" || { echo "couldn't download $n" >&2; exit 1; }
  [ "$(sha "$nd/$n")" = "$want" ] || { echo "$n didn't match Node's checksum" >&2; exit 1; }
done
sh "$here/tools/sign-release.sh" "$ver" "$stage/$ver" "$key" "$nd/SHASUMS256.txt" >/dev/null
rm -f "$key"
cp "$installer" "$stage/install.sh"; printf '%s\n' "$ver" > "$stage/LATEST"

# One rsync of the whole tree first (it makes node/v<x>/ itself: macOS's rsync has no --mkpath), then the two files that point
# at it. Nothing is deleted on the mirror: older versions stay for --version and for a rollback.
# The modes are set here and rsync -a keeps them: macOS's own rsync (openrsync) has no --chmod (first upload, 0.1.119).
mv "$stage/install.sh" "$stage/LATEST" "$work/"
find "$stage" -type d -exec chmod 755 {} +; find "$stage" -type f -exec chmod 644 {} +; chmod 644 "$work/install.sh" "$work/LATEST"
case "$dest" in
  *:*) rsync -a "$stage/" "$dest/"
       rsync -a "$work/install.sh" "$dest/install.sh"; rsync -a "$work/LATEST" "$dest/LATEST" ;;
  *) mkdir -p "$dest"; cp -R "$stage/." "$dest/"; cp "$work/install.sh" "$dest/install.sh"; cp "$work/LATEST" "$dest/LATEST" ;;
esac
echo "orcie $ver is on the mirror (signed; Node v$node_version)."
