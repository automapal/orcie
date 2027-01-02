#!/bin/sh
# D139(b): puts one release on the Orcie mirror (orcie.automapal.com/releases, the cloud's ORCIE_CLOUD_RELEASES_DIR), for
# installs where GitHub can't be reached. Called by scripts/release-brew.sh after the GitHub release; a failure here never
# undoes that release. Author: automapal-backend-dev.
#
#   tools/publish-mirror.sh <version> <folder with orcie-<version>-<platform>-<arch> and each .sha256> <the release's stamped install.sh>
#
# #643 step 5 [automapal-orcie-be-4]: the single binaries are the release. Each one in the folder is checked against its
# .sha256, staged, and listed in the signed SHA256SUMS; a folder with none, a binary without a .sha256, or one that doesn't
# match it, stops the run before anything is uploaded. Node's tarballs are no longer staged (install.sh doesn't fetch them);
# what older releases put on the mirror stays there.
# #1207 [automapal-orcie-be-4]: the package orcie-<version>.tar.gz and its .sha256 are required too, checked and listed the same
# way: an installer from 0.1.302 or older refuses a mirror release whose SHA256SUMS doesn't name it, before it looks for the
# binary, so without it no install at 0.1.302 or older could upgrade from the mirror. The current install.sh never fetches it.
#
# 1. The release key goes into a 0600 temp file for this run only, removed on exit, never printed: from ORCIE_RELEASE_KEY_FILE
#    if set (a PEM file), else from the macOS login keychain (service ORCIE_RELEASE_KEY_SERVICE, default
#    orcie-release-signing-key, holding the base64 of the PEM).
# 2. tools/sign-release.sh writes SHA256SUMS and SHA256SUMS.sig (it refuses a key that isn't the one pinned in install.sh).
# 3. Upload to ORCIE_MIRROR_DEST (a local folder, or an rsync-over-ssh host:folder, set on the release Mac only): the
#    version folder first, then install.sh and LATEST, so LATEST never names a version that isn't there yet.
#    Unset: nothing is uploaded, and it says so.
set -eu
[ $# -eq 3 ] || { echo "usage: $0 <version> <assets folder> <install.sh>" >&2; exit 2; }
ver="$1"; assets="$2"; installer="$3"
here="$(cd "$(dirname "$0")/.." && pwd)"
case "$ver" in *[!0-9.]*|"") echo "not a version: $ver" >&2; exit 2 ;; esac
dest="${ORCIE_MIRROR_DEST:-}"
[ -n "$dest" ] || { echo "note: ORCIE_MIRROR_DEST is not set; orcie $ver is not on the mirror."; exit 0; }
[ -f "$installer" ] || { echo "no $installer" >&2; exit 1; }
grep -qx "RELEASE_FLOOR=\"$ver\"" "$installer" || { echo "$installer isn't stamped with $ver" >&2; exit 1; }
n_bins=0
for p in linux-x64 linux-arm64 darwin-x64 darwin-arm64; do [ ! -f "$assets/orcie-$ver-$p" ] || n_bins=$((n_bins + 1)); done
[ "$n_bins" -gt 0 ] || { echo "no single binary orcie-$ver-<platform>-<arch> in $assets; nothing uploaded" >&2; exit 1; }
[ -f "$assets/orcie-$ver.tar.gz" ] || { echo "no $assets/orcie-$ver.tar.gz (installers from 0.1.302 or older need it to upgrade); nothing uploaded" >&2; exit 1; }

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

stage="$work/stage"
mkdir -p "$stage/$ver"
sha() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
for p in linux-x64 linux-arm64 darwin-x64 darwin-arm64 compat; do
  b="orcie-$ver-$p"; [ "$p" != compat ] || b="orcie-$ver.tar.gz"
  [ -f "$assets/$b" ] || continue
  [ -f "$assets/$b.sha256" ] || { echo "no $assets/$b.sha256; nothing uploaded" >&2; exit 1; }
  [ "$(cut -d' ' -f1 < "$assets/$b.sha256")" = "$(sha "$assets/$b")" ] || { echo "$b didn't match its .sha256; nothing uploaded" >&2; exit 1; }
  cp "$assets/$b" "$assets/$b.sha256" "$stage/$ver/"
done
sh "$here/tools/sign-release.sh" "$ver" "$stage/$ver" "$key" >/dev/null
rm -f "$key"
cp "$installer" "$stage/install.sh"; printf '%s\n' "$ver" > "$stage/LATEST"

# One rsync of the whole tree first (it makes <version>/ itself: macOS's rsync has no --mkpath), then the two files that point
# at it. Then only the newest ORCIE_MIRROR_KEEP versions stay (below).
# The modes are set here and rsync -a keeps them: macOS's own rsync (openrsync) has no --chmod (first upload, 0.1.119).
mv "$stage/install.sh" "$stage/LATEST" "$work/"
find "$stage" -type d -exec chmod 755 {} +; find "$stage" -type f -exec chmod 644 {} +; chmod 644 "$work/install.sh" "$work/LATEST"
case "$dest" in
  *:*) rsync -a "$stage/" "$dest/"
       rsync -a "$work/install.sh" "$dest/install.sh"; rsync -a "$work/LATEST" "$dest/LATEST" ;;
  *) mkdir -p "$dest"; cp -R "$stage/." "$dest/"; cp "$work/install.sh" "$dest/install.sh"; cp "$work/LATEST" "$dest/LATEST" ;;
esac
echo "orcie $ver is on the mirror (signed; $n_bins single binaries)."

# Owner 2027-01-02 [automapal-commander]: the mirror keeps only the newest ORCIE_MIRROR_KEEP versions (default 10; 0 keeps
# them all), for --version and a rollback. Its 30 GB disk filled at ~270 versions and the mirror stopped at 0.1.303 while
# GitHub went on to 0.1.396. Only folders named like a version go, never $ver itself; LATEST and install.sh are already set.
keep="${ORCIE_MIRROR_KEEP:-10}"
case "$keep" in ''|*[!0-9]*) echo "mirror: ORCIE_MIRROR_KEEP isn't a number ($keep); nothing removed." >&2; keep=0 ;; esac
older() { grep -E '^[0-9]+\.[0-9]+\.[0-9]+$' | sort -t. -k1,1n -k2,2n -k3,3n | awk -v k="$keep" '{ a[NR] = $0 } END { for (i = 1; i <= NR - k; i++) print a[i] }' | grep -vxF "$ver"; }
gone=""
if [ "$keep" -gt 0 ]; then
  case "$dest" in
    *:*) host="${dest%%:*}"; dir="${dest#*:}"
         case "$dir" in
           /?*) gone="$(ssh "$host" "ls -1 '$dir'" 2>/dev/null | older || true)"
                [ -z "$gone" ] || printf '%s\n' "$gone" | sed "s#^#$dir/#" | ssh "$host" 'xargs rm -rf --' \
                  || echo "mirror: removing the older versions failed; the new one is up." >&2 ;;
           *) echo "mirror: $dest isn't an absolute folder; nothing removed." >&2 ;;
         esac ;;
    *) gone="$(ls -1 "$dest" | older || true)"; for v in $gone; do rm -rf -- "${dest:?}/$v"; done ;;
  esac
fi
[ -z "$gone" ] || echo "mirror: removed $(printf '%s\n' "$gone" | wc -l | tr -d ' ') older versions, keeping the newest $keep."
