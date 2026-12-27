#!/bin/sh
set -eu
main() { # Everything is in main(), called on the very last line: a download cut off part-way runs nothing, and fails.
# Install Orcie on Linux (or a Mac without Homebrew), with no browser on the machine (D86).
#   curl -fsSL <release-host>/install.sh | sh
#   sh install.sh [--version X.Y.Z] [--dir DIR] [--yes] [--allow-downgrade]
# What it does, and nothing else:
#   0. Downloads one release (the single binary for this machine when the release has one, else the package) and checks it against its sha256 (required) before writing anything. Where GitHub can't be
#      reached (or with ORCIE_MIRROR=automapal), from the Orcie mirror, checked against the release's signed checksum list.
#   1. Node.js 22.13 or newer: uses yours, or puts the official build in Orcie's own folder (never system-wide).
#   2. Docker: uses yours; on Debian or Ubuntu it can install the distro's docker.io (it asks first, and prints the command).
#   3. The release: unpacks it into DIR/releases/X.Y.Z, links ~/.local/bin/orcie.
#   Run as root (#231), it installs system-wide by default: DIR /opt/orcie and the command in /usr/local/bin, as a server needs.
# Your data lives in ~/.local/share/automapal-orcie (Linux) and is never touched here. Uninstall: `orcie uninstall`.

RELEASES="${ORCIE_RELEASES:-https://github.com/automapal/orcie-releases/releases}"   # see step 3 for the layout
# D139(b): the mirror, for where GitHub can't be reached (China). Used with ORCIE_MIRROR=automapal, or when GitHub doesn't
# answer and ORCIE_RELEASES wasn't set. From the mirror, only what the release's SHA256SUMS lists is installed, and only if
# SHA256SUMS is signed by this key (ed25519, base64 of the public key's DER): a mirror can't serve what the release didn't publish.
MIRROR="${ORCIE_MIRROR_BASE:-https://orcie.automapal.com/releases}"
RELEASE_PUBKEY="MCowBQYDK2VwAyEAePlRgnRo84+SKji/NnOHqaJP9S8NahLXH1odvUKLG3w="
# Its fingerprint (tools/release-key-fp.sh), printed as the first line so it can be compared with the install docs. Pinned
# together with the key; sign-release.sh refuses to sign while the two disagree.
RELEASE_KEY_FP="SHA256:vYbibmD9o+3NTl1ZX0Hpi2PJNlYHL7R/XyOGpYx3mj0"
# The release this installer came with, stamped when it is packaged (scripts/package-release.sh, release-brew.sh). From the
# mirror, nothing older than it, or than the version already installed here (the lead's rule: the newer of the two), is
# installed without --allow-downgrade: every old release's list stays validly signed, so a mirror could otherwise roll an
# install back to a version with known holes (QA-2 on 23204e73). Empty in the source tree.
RELEASE_FLOOR=""
VERSION="${ORCIE_VERSION_WANTED:-}"
# #231: as root the defaults are system-wide, the layout `sudo orcie setup` (server mode) needs (root-owned, outside /home and /root);
# a folder given with ORCIE_INSTALL_DIR, ORCIE_BIN_DIR or --dir still wins. Anyone else: their own home, as before.
ROOT=""; [ "$(id -u)" -eq 0 ] && ROOT=1
if [ -n "$ROOT" ]; then
  umask 022 # the service user must be able to read the program, and nobody but root write it
  DIR="${ORCIE_INSTALL_DIR:-/opt/orcie}"
  BIN="${ORCIE_BIN_DIR:-/usr/local/bin}"
else
  DIR="${ORCIE_INSTALL_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/automapal-orcie/install}"
  BIN="${ORCIE_BIN_DIR:-$HOME/.local/bin}"
fi
DIR_GIVEN="${ORCIE_INSTALL_DIR:+1}"; BIN_GIVEN="${ORCIE_BIN_DIR:+1}"
NODE_VERSION="${ORCIE_NODE_VERSION:-26.14.0}"
YES=""
ALLOW_DOWNGRADE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --version) VERSION="$2"; shift 2 ;;
    --version=*) VERSION="${1#*=}"; shift ;;
    --dir) DIR="$2"; DIR_GIVEN=1; shift 2 ;;
    --dir=*) DIR="${1#*=}"; DIR_GIVEN=1; shift ;;
    --yes|-y) YES=1; shift ;;
    --allow-downgrade) ALLOW_DOWNGRADE=1; shift ;;
    -h|--help) sed -n '4,15p' "$0" 2>/dev/null || true; exit 0 ;;
    *) echo "orcie install: unknown option $1" >&2; exit 2 ;;
  esac
done

say() { printf '%s\n' "$*"; }
die() { printf 'orcie install: %s\n' "$*" >&2; exit 1; }
say "Orcie installer${RELEASE_FLOOR:+ $RELEASE_FLOOR}, release key ${RELEASE_KEY_FP:-not pinned (no installs from the mirror)}"
[ -z "$ROOT" ] || [ -n "$DIR_GIVEN$BIN_GIVEN" ] || say "Running as root: installing system-wide to $DIR, with the command in $BIN."
# DIR and BIN are written into the launcher below: refuse anything a shell would read differently (QA).
for v in "$DIR" "$BIN"; do
  case "$v" in *'"'*|*'$'*|*'`'*|*'\'*) die "the folder '$v' has a character the launcher can't hold safely (\" \$ \` or a backslash); pick another with --dir." ;; esac
  case "$v" in *"
"*) die "a folder name can't contain a line break." ;; esac
  case "$v" in /*) ;; *) die "the folder '$v' must be an absolute path." ;; esac
done
have() { command -v "$1" >/dev/null 2>&1; }
# Questions need a terminal; piped into sh, read from /dev/tty. With no terminal and no --yes, the answer is no.
ask() {
  [ -n "$YES" ] && return 0
  if (: </dev/tty) 2>/dev/null; then printf '%s [y/N] ' "$1" > /dev/tty; read -r a < /dev/tty || a=""; else a=""; fi
  case "$a" in y|Y|yes|YES) return 0 ;; *) return 1 ;; esac
}
# fetch and probe follow redirects (GitHub sends one) only to https: a redirect can't drop to plain http (#191).
fetch() { # fetch URL-or-path OUT
  case "$1" in
    http://*|https://*) if have curl; then curl -fsSL --proto-redir '=https' "$1" -o "$2"; elif have wget; then wget -q "$1" -O "$2"; else die "needs curl or wget"; fi ;;
    *) cp "$1" "$2" ;;
  esac
}
# For "can GitHub be reached at all": a short connect timeout, so a blocked host fails fast instead of hanging.
probe() { if have curl; then curl -fsSL --proto-redir '=https' --connect-timeout 8 --max-time 30 "$1" -o "$2"; elif have wget; then wget -q -T 15 -t 1 "$1" -O "$2"; else die "needs curl or wget"; fi; }
# ver_lt A B: true when version A is older than B (both X.Y.Z, digits only).
ver_lt() {
  a1=${1%%.*}; ar=${1#*.}; a2=${ar%%.*}; a3=${ar#*.}; b1=${2%%.*}; br=${2#*.}; b2=${br%%.*}; b3=${br#*.}
  [ "$a1" -lt "$b1" ] && return 0; [ "$a1" -gt "$b1" ] && return 1
  [ "$a2" -lt "$b2" ] && return 0; [ "$a2" -gt "$b2" ] && return 1
  [ "$a3" -lt "$b3" ]
}
# is_ver V: true for X.Y.Z, digits only.
is_ver() { case "$1" in *[!0-9.]*|"") return 1 ;; *.*.*.*|.*|*.|*..*) return 1 ;; *.*.*) return 0 ;; *) return 1 ;; esac; }
# The version the launcher runs now (the line this script writes below: exec "DIR/releases/X.Y.Z/orcie" "$@"), or nothing.
# Any DIR counts: an install made with another --dir is still the version this machine runs.
installed_version() {
  [ -f "$BIN/orcie" ] || return 0
  while IFS= read -r l; do
    case "$l" in "exec \""*"/releases/"*"/orcie\" \"\$@\"") ;; *) continue ;; esac
    v=${l%"/orcie\" \"\$@\""}; v=${v##*/releases/}
    if is_ver "$v"; then printf '%s\n' "$v"; fi
    return 0
  done < "$BIN/orcie"
}
# Checks SHA256SUMS.sig against RELEASE_PUBKEY: OpenSSL 3 first, then Node.js 22+ if one is already here.
verify_sig() { # verify_sig FILE SIG
  [ -n "$RELEASE_PUBKEY" ] || die "this install.sh has no release key pinned yet, so it can't install from the mirror. Use GitHub, or a newer install.sh."
  printf -- '-----BEGIN PUBLIC KEY-----\n%s\n-----END PUBLIC KEY-----\n' "$RELEASE_PUBKEY" > "$tmp/release.pub"
  if have openssl && openssl pkeyutl -verify -pubin -inkey "$tmp/release.pub" -rawin -in "$1" -sigfile "$2" >/dev/null 2>&1; then return 0; fi
  if have node && node -e 'const c=require("crypto"),f=require("fs");process.exit(c.verify(null,f.readFileSync(process.argv[1]),f.readFileSync(process.argv[3],"utf8"),f.readFileSync(process.argv[2]))?0:1)' "$1" "$2" "$tmp/release.pub" 2>/dev/null; then return 0; fi
  die "the mirror's checksum list isn't signed by the Orcie release key (or this machine has neither OpenSSL 3 nor Node.js 22 to check it); nothing installed."
}
sha256_of() { if have sha256sum; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }

# Checked here, not inside fetch: fetch's errors are hidden where a missing file is expected, which hid this message too.
have curl || have wget || die "needs curl or wget to download the release."
os="$(uname -s)"; arch="$(uname -m)"
case "$os" in Linux) plat=linux ;; Darwin) plat=darwin ;; *) die "Orcie runs on Linux and macOS; this is $os." ;; esac
case "$arch" in x86_64|amd64) narch=x64 ;; aarch64|arm64) narch=arm64 ;; *) die "unsupported CPU: $arch" ;; esac
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT INT TERM

# 1. The release, first: downloaded and checked before anything is written. The host is laid out like GitHub releases: latest/download/LATEST names the newest version, and
#    download/vX.Y.Z/ holds orcie-X.Y.Z.tar.gz with its orcie-X.Y.Z.tar.gz.sha256. The checksum is required (lead's rule).
USE_MIRROR=""
case "${ORCIE_MIRROR:-}" in automapal) USE_MIRROR=1 ;; "") ;; *) die "ORCIE_MIRROR can only be automapal" ;; esac
# GitHub first, unless the mirror was asked for. If it doesn't answer and nobody chose another host, the mirror instead.
if [ -z "$USE_MIRROR" ] && [ -z "${ORCIE_RELEASES:-}" ]; then
  [ -z "$VERSION" ] || is_ver "$VERSION" || die "not a version: $VERSION"
  if [ -z "$VERSION" ]; then probe "$RELEASES/latest/download/LATEST" "$tmp/latest" 2>/dev/null || USE_MIRROR=1
  else probe "$RELEASES/download/v$VERSION/orcie-$VERSION.tar.gz.sha256" "$tmp/sum" 2>/dev/null || USE_MIRROR=1; fi
  [ -z "$USE_MIRROR" ] || say "GitHub can't be reached from here; using the Orcie mirror ($MIRROR)."
fi
if [ -n "$USE_MIRROR" ]; then
  if [ -z "$VERSION" ]; then
    fetch "$MIRROR/LATEST" "$tmp/latest" 2>/dev/null || die "couldn't find the newest version at the mirror ($MIRROR). Pass --version."
    VERSION="$(tr -d ' \r\n' < "$tmp/latest")"
  fi
  is_ver "$VERSION" || die "not a version: $VERSION"
  # The floor: the newer of this installer's release and the version installed here.
  floor="$RELEASE_FLOOR"; floor_of="this installer's"; cur="$(installed_version)"
  if [ -n "$cur" ] && { [ -z "$floor" ] || ver_lt "$floor" "$cur"; }; then floor="$cur"; floor_of="the installed"; fi
  if [ -n "$floor" ] && ver_lt "$VERSION" "$floor"; then
    [ -n "$ALLOW_DOWNGRADE" ] || die "the mirror offers $VERSION, older than $floor_of $floor; nothing installed. To go back on purpose, pass --allow-downgrade."
    say "Going back to $VERSION (older than $floor_of $floor), as --allow-downgrade asked."
  fi
  say "Downloading Orcie $VERSION from the mirror ..."
  fetch "$MIRROR/$VERSION/SHA256SUMS" "$tmp/SHA256SUMS" 2>/dev/null || die "couldn't get the checksum list for $VERSION from the mirror; nothing installed."
  fetch "$MIRROR/$VERSION/SHA256SUMS.sig" "$tmp/SHA256SUMS.sig" 2>/dev/null || die "couldn't get the checksum list's signature for $VERSION from the mirror; nothing installed."
  verify_sig "$tmp/SHA256SUMS" "$tmp/SHA256SUMS.sig"
  signed() { grep -E "^[0-9a-f]{64}  $1\$" "$tmp/SHA256SUMS" | cut -d' ' -f1; } # the signed sha256 of a file, or nothing
  sum="$(signed "orcie-$VERSION.tar.gz")"
  [ "${#sum}" -eq 64 ] || die "the signed checksum list for $VERSION doesn't name orcie-$VERSION.tar.gz; nothing installed."
  url="$MIRROR/$VERSION/orcie-$VERSION.tar.gz"
else
  if [ -z "$VERSION" ] && [ ! -s "$tmp/latest" ]; then
    fetch "$RELEASES/latest/download/LATEST" "$tmp/latest" 2>/dev/null || die "couldn't find the newest version at $RELEASES (is it reachable without signing in?). Pass --version."
  fi
  [ -n "$VERSION" ] || VERSION="$(tr -d ' \r\n' < "$tmp/latest")"
  is_ver "$VERSION" || die "not a version: $VERSION"
  url="$RELEASES/download/v$VERSION/orcie-$VERSION.tar.gz"
  say "Downloading Orcie $VERSION ..."
  [ -s "$tmp/sum" ] || fetch "$url.sha256" "$tmp/sum" 2>/dev/null || die "couldn't get the checksum for $VERSION; nothing installed."
  sum="$(cut -d' ' -f1 < "$tmp/sum")"
fi
case "$sum" in *[!0-9a-f]*|"") die "the checksum file for $VERSION isn't a sha256; nothing installed." ;; esac
[ "${#sum}" -eq 64 ] || die "the checksum file for $VERSION isn't a sha256; nothing installed."
# #643: the single binary for this machine (orcie-X.Y.Z-<linux|darwin>-<x64|arm64>, no Node needed), when the release has one.
# It is checked the same way as the package: from GitHub against its .sha256 beside it, from the mirror only if the signed
# SHA256SUMS lists it. No binary for this platform (older releases), or ORCIE_NO_BINARY set: the package above, as before.
KIND=package
bname="orcie-$VERSION-$plat-$narch"
pkg_why="this release has no single binary for $plat-$narch"
if [ -n "${ORCIE_NO_BINARY:-}" ]; then pkg_why="ORCIE_NO_BINARY is set"
else
  bsum=""
  if [ -n "$USE_MIRROR" ]; then bsum="$(signed "$bname")"; burl="$MIRROR/$VERSION/$bname"
  else burl="$RELEASES/download/v$VERSION/$bname"; if fetch "$burl.sha256" "$tmp/bsum" 2>/dev/null; then bsum="$(cut -d' ' -f1 < "$tmp/bsum")"; fi; fi
  case "$bsum" in *[!0-9a-f]*) bsum="" ;; esac
  if [ "${#bsum}" -eq 64 ]; then
    # Listed but not downloadable (say a mirror that doesn't serve binaries yet): the package, checked as before. A binary that
    # downloads but doesn't match its checksum still stops the install below. [automapal-orcie-be-4]
    if fetch "$burl" "$tmp/download" 2>/dev/null; then KIND=binary; sum="$bsum"; url="$burl"
    else rm -f "$tmp/download"; pkg_why="the single binary for $plat-$narch couldn't be downloaded"; fi
  fi
fi
[ "$KIND" = binary ] || fetch "$url" "$tmp/download" || die "couldn't download $url"
[ "$sum" = "$(sha256_of "$tmp/download")" ] || die "the download didn't match its checksum; nothing installed."
# #643 step 4: the package is deprecated in favour of the single binary, so an install that uses it says why and that it is going
# (INSTALL.md has the window; the release notes name the last release that makes it). [automapal-orcie-be-4]
if [ "$KIND" = binary ]; then say "Using the single binary for $plat-$narch."
else say "Using the package ($pkg_why). Note: the package is deprecated and will stop being made in a later release, which the release notes will name; see INSTALL.md."; fi
mkdir -p "$DIR" "$BIN"

# Node's Linux build needs libatomic, which minimal images leave out, and the single binary carries that Node, so it does too
# (commander's #1106 run on plain ubuntu:24.04: "libatomic.so.1: cannot open shared object file"). Offers to install it with apt,
# updating apt's lists first when they are empty (as in a fresh container). 0 when "$1 --version" runs. [automapal-orcie-be-4]
runs_here() {
  "$1" --version >/dev/null 2>&1 && return 0
  if "$1" --version 2>&1 | grep -q libatomic && have apt-get; then
    sudo=""; [ "$(id -u)" -eq 0 ] || { have sudo && sudo="sudo"; }
    if ask "$2 needs libatomic1. Install it now? This runs: $sudo apt-get install -y libatomic1 (after $sudo apt-get update if apt can't find it)"; then
      say "$2 needs libatomic1; installing it."
      $sudo apt-get install -y libatomic1 || { $sudo apt-get update && $sudo apt-get install -y libatomic1; } || die "installing libatomic1 failed"
    else die "$2 needs libatomic1. Re-run with | sudo sh -s -- --yes, or run apt-get install -y libatomic1."; fi
  fi
  "$1" --version >/dev/null 2>&1
}

# Why "$1" doesn't start, for the error: the loader's first line, plus, when it names a missing library, the package that has it
# and the command that installs it here, or, for "version `GLIBC_x' not found", the glibc it needs. [automapal-orcie-be-4]
lib_pkg() {
  case "$1" in
    libatomic.so*) deb=libatomic1 rpm=libatomic apk=libatomic ;;
    libstdc++.so*) deb=libstdc++6 rpm=libstdc++ apk=libstdc++ ;;
    libgcc_s.so*) deb=libgcc-s1 rpm=libgcc apk=libgcc ;;
    libc.so*|libm.so*|libdl.so*|libpthread.so*|librt.so*|ld-linux*) deb=libc6 rpm=glibc apk=gcompat ;;
    *) return 1 ;;
  esac
  su=""; [ "$(id -u)" -eq 0 ] || { have sudo && su="sudo "; }
  if have apt-get; then pkg=$deb; pm="${su}apt-get install -y $deb"
  elif have dnf; then pkg=$rpm; pm="${su}dnf install -y $rpm"
  elif have yum; then pkg=$rpm; pm="${su}yum install -y $rpm"
  elif have apk; then pkg=$apk; pm="${su}apk add $apk"
  else return 1; fi
}
cant_run() {
  why="$("$1" --version 2>&1 | head -1)"; hint=""
  lib="$(printf '%s\n' "$why" | sed -n 's/.*error while loading shared libraries: \([^:]*\):.*/\1/p')"
  glibc="$(printf '%s\n' "$why" | sed -n 's/.*version .GLIBC_\([0-9.]*\). not found.*/\1/p')"
  if [ -n "$lib" ] && lib_pkg "$lib"; then hint=" It needs $lib, which the $pkg package has: run $pm, then run this installer again."
  elif [ -n "$lib" ]; then hint=" It needs $lib: install the package that has it, then run this installer again."
  elif [ -n "$glibc" ]; then hint=" It needs glibc $glibc or newer, and this system's is older."; fi
  printf '%s.%s' "${why:-it exited with no output}" "$hint"
}

# 2. Node.js
node_ok() { "$1" -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)' 2>/dev/null; }
NODE_DIR=""
if [ "$KIND" = binary ]; then say "Node.js: not needed (the single binary carries its own)."
elif have node && node_ok node; then
  say "Node.js $(node -v): OK"
  # Run again by `orcie upgrade` with Orcie's own Node first on PATH: it is still Orcie's own copy, so the new launcher must keep the PATH line.
  if [ "$(command -v node)" = "$DIR/node/bin/node" ]; then NODE_DIR="$DIR/node/bin"; fi
elif [ -x "$DIR/node/bin/node" ] && node_ok "$DIR/node/bin/node"; then NODE_DIR="$DIR/node/bin"; say "Node.js (Orcie's own copy): OK"
else
  say "Node.js 22.13 or newer is needed; installing v$NODE_VERSION into $DIR/node (only Orcie uses it)."
  name="node-v$NODE_VERSION-$plat-$narch"
  if [ -n "$USE_MIRROR" ]; then
    # From the mirror, Node's checksum is the one in the release's signed list, never a file the mirror serves beside it.
    base="${ORCIE_NODE_MIRROR:-$MIRROR/node}/v$NODE_VERSION"
    want="$(signed "$name.tar.gz")"
    [ -n "$want" ] || die "the signed checksum list for $VERSION doesn't name $name.tar.gz (a different ORCIE_NODE_VERSION?); nothing installed."
  else
    base="${ORCIE_NODE_MIRROR:-https://nodejs.org/dist}/v$NODE_VERSION"
    fetch "$base/SHASUMS256.txt" "$tmp/SHASUMS256.txt"
    want="$(grep " $name.tar.gz\$" "$tmp/SHASUMS256.txt" | cut -d' ' -f1)"
  fi
  fetch "$base/$name.tar.gz" "$tmp/node.tgz"
  [ -n "$want" ] && [ "$want" = "$(sha256_of "$tmp/node.tgz")" ] || die "the Node.js download didn't match its checksum; nothing installed."
  rm -rf "$DIR/node"; mkdir -p "$DIR/node"; tar -xzf "$tmp/node.tgz" -C "$DIR/node" --strip-components=1
  NODE_DIR="$DIR/node/bin"
  runs_here "$NODE_DIR/node" "Node.js" || die "Node.js doesn't run here: $(cant_run "$NODE_DIR/node")"
fi

# 3. Docker
if have docker && docker info >/dev/null 2>&1; then say "Docker: OK"
elif [ "$plat" = linux ] && [ -r /etc/os-release ] && grep -qiE '^(ID|ID_LIKE)=.*(debian|ubuntu)' /etc/os-release; then
  sudo=""; grp=""
  # #213 [automapal-orcie-be-2]: root needs no docker group, and usermod is in /usr/sbin, which a bare root PATH
  # (`env -i PATH=/usr/bin:/bin`) lacks: it exited 127 there and the install died after Docker was in.
  if [ "$(id -u)" -ne 0 ]; then
    have sudo && sudo="sudo"
    me=$(id -un 2>/dev/null || id -u)  # a uid with no passwd entry (containers) has no name
    grp=" && $sudo usermod -aG docker $me"
  fi
  cmd="$sudo apt-get update && $sudo apt-get install -y docker.io && $sudo systemctl enable --now docker$grp"
  if [ -n "${ORCIE_SKIP_DOCKER:-}" ]; then say "Docker: skipped (ORCIE_SKIP_DOCKER)."
  elif ask "Docker isn't running. Install the distro's docker.io now${grp:+, and add $me to the docker group (members of the docker group can act as root)}? This runs: $cmd"; then
    sh -c "$cmd" || die "installing Docker failed; run the command above yourself, then this script again."
    if [ -n "$grp" ]; then say "Docker installed. Log out and back in (or run 'newgrp docker') so your user can use it."; else say "Docker installed."; fi
  else say "Docker: not installed. Orcie needs it to run agents; install Docker, then run 'orcie setup'."; fi
else say "Docker isn't running. Install Docker Engine (https://docs.docker.com/engine/install/), then run 'orcie setup'."; fi

dest="$DIR/releases/$VERSION"; rm -rf "$dest.new"; mkdir -p "$dest.new"
if [ "$KIND" = binary ]; then
  # The same layout as the package (RELEASE names the version, orcie runs it), so the launcher, upgrade and orcie.ts don't care which.
  cp "$tmp/download" "$dest.new/orcie"; chmod 755 "$dest.new/orcie"
  # Run here (not in $tmp, which may be noexec) before it replaces anything: a binary that can't start is never installed.
  runs_here "$dest.new/orcie" "Orcie's single binary" || { why="$(cant_run "$dest.new/orcie")"; rm -rf "$dest.new"; die "the single binary doesn't run here: $why Nothing installed."; }
  # RELEASE as the package has it: the version, then the commit the binary was built from. Orcie's buildId is both, and labels the
  # agent images; with no commit `orcie setup` refuses the install as damaged (commander's #1106 run). The binary carries its own
  # (`orcie --release`); one built before it did gives its short commit in --version. [automapal-orcie-be-4]
  rel="$("$dest.new/orcie" --release 2>/dev/null || true)"
  rc="$(printf '%s\n' "$rel" | sed -n 2p)"
  if [ "$(printf '%s\n' "$rel" | sed -n 1p)" != "$VERSION" ] || ! printf '%s\n' "$rc" | grep -Eqx '[0-9a-f]{7,40}'; then
    rc="$("$dest.new/orcie" --version 2>/dev/null | sed -n 's/.*(built from \([0-9a-f]\{7,40\}\)).*/\1/p' | head -1)"
  fi
  [ -n "$rc" ] || { rm -rf "$dest.new"; die "the single binary doesn't say which commit it was built from. Nothing installed."; }
  printf '%s\n%s\n' "$VERSION" "$rc" > "$dest.new/RELEASE"
else tar -xzf "$tmp/download" -C "$dest.new" --strip-components=1; fi
[ -f "$dest.new/RELEASE" ] && [ -x "$dest.new/orcie" ] || die "that download isn't an Orcie release package."
rm -rf "$dest"; mv "$dest.new" "$dest"

# The command: a small launcher so Orcie's own Node is used when it has one.
cat > "$BIN/orcie.new" <<LAUNCH
#!/bin/sh
${NODE_DIR:+PATH="$NODE_DIR:\$PATH"; export PATH}
ORCIE_LAUNCHER="$BIN/orcie"; export ORCIE_LAUNCHER
exec "$dest/orcie" "\$@"
LAUNCH
chmod +x "$BIN/orcie.new"; mv "$BIN/orcie.new" "$BIN/orcie"

say ""
say "Orcie $VERSION is installed: $BIN/orcie"
case ":$PATH:" in *":$BIN:"*) ;; *) say "Add it to your PATH:  export PATH=\"$BIN:\$PATH\"   (and put that line in ~/.profile)" ;; esac
if [ -n "$ROOT" ] && [ "$plat" = linux ]; then say "Next:  sudo orcie setup"; else say "Next:  orcie setup"; fi
# Lead #201: this install is in the user's own ~/.local/bin, which sudo's PATH lacks (`sudo orcie setup`: command not found).
if [ -z "$ROOT" ] && [ "$plat" = linux ]; then say "For a server on your network (https, cloud link): curl -fsSL https://orcie.automapal.com/releases/install.sh | sudo sh, then sudo orcie setup."; fi
}

main "$@"
