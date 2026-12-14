#!/bin/sh
set -eu
main() { # Everything is in main(), called on the very last line: a download cut off part-way runs nothing, and fails.
# Install Orcie on Linux (or a Mac without Homebrew), with no browser on the machine (D86).
#   curl -fsSL <release-host>/install.sh | sh
#   sh install.sh [--version X.Y.Z] [--dir DIR] [--yes]
# What it does, and nothing else:
#   0. Downloads one release and checks it against its sha256 (required) before writing anything.
#   1. Node.js 22.13 or newer: uses yours, or puts the official build in Orcie's own folder (never system-wide).
#   2. Docker: uses yours; on Debian or Ubuntu it can install the distro's docker.io (it asks first, and prints the command).
#   3. The release: unpacks it into DIR/releases/X.Y.Z, links ~/.local/bin/orcie.
# Your data lives in ~/.local/share/automapal-orcie (Linux) and is never touched here. Uninstall: `orcie uninstall`.

RELEASES="${ORCIE_RELEASES:-https://github.com/automapal/orcie-releases/releases}"   # see step 3 for the layout
VERSION="${ORCIE_VERSION_WANTED:-}"
DIR="${ORCIE_INSTALL_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/automapal-orcie/install}"
BIN="${ORCIE_BIN_DIR:-$HOME/.local/bin}"
NODE_VERSION="${ORCIE_NODE_VERSION:-26.14.0}"
YES=""
while [ $# -gt 0 ]; do
  case "$1" in
    --version) VERSION="$2"; shift 2 ;;
    --version=*) VERSION="${1#*=}"; shift ;;
    --dir) DIR="$2"; shift 2 ;;
    --dir=*) DIR="${1#*=}"; shift ;;
    --yes|-y) YES=1; shift ;;
    -h|--help) sed -n '4,13p' "$0" 2>/dev/null || true; exit 0 ;;
    *) echo "orcie install: unknown option $1" >&2; exit 2 ;;
  esac
done

say() { printf '%s\n' "$*"; }
die() { printf 'orcie install: %s\n' "$*" >&2; exit 1; }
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
  if [ -r /dev/tty ] && [ -w /dev/tty ]; then printf '%s [y/N] ' "$1" > /dev/tty; read -r a < /dev/tty || a=""; else a=""; fi
  case "$a" in y|Y|yes|YES) return 0 ;; *) return 1 ;; esac
}
fetch() { # fetch URL-or-path OUT
  case "$1" in
    http://*|https://*) if have curl; then curl -fsSL "$1" -o "$2"; elif have wget; then wget -q "$1" -O "$2"; else die "needs curl or wget"; fi ;;
    *) cp "$1" "$2" ;;
  esac
}
sha256_of() { if have sha256sum; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }

os="$(uname -s)"; arch="$(uname -m)"
case "$os" in Linux) plat=linux ;; Darwin) plat=darwin ;; *) die "Orcie runs on Linux and macOS; this is $os." ;; esac
case "$arch" in x86_64|amd64) narch=x64 ;; aarch64|arm64) narch=arm64 ;; *) die "unsupported CPU: $arch" ;; esac
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT INT TERM

# 1. The release, first: downloaded and checked before anything is written. The host is laid out like GitHub releases: latest/download/LATEST names the newest version, and
#    download/vX.Y.Z/ holds orcie-X.Y.Z.tar.gz with its orcie-X.Y.Z.tar.gz.sha256. The checksum is required (lead's rule).
if [ -z "$VERSION" ]; then
  fetch "$RELEASES/latest/download/LATEST" "$tmp/latest" 2>/dev/null || die "couldn't find the newest version at $RELEASES (is it reachable without signing in?). Pass --version."
  VERSION="$(tr -d ' \r\n' < "$tmp/latest")"
fi
case "$VERSION" in *[!0-9.]*|"") die "not a version: $VERSION" ;; esac
url="$RELEASES/download/v$VERSION/orcie-$VERSION.tar.gz"
say "Downloading Orcie $VERSION ..."
fetch "$url.sha256" "$tmp/sum" 2>/dev/null || die "couldn't get the checksum for $VERSION; nothing installed."
sum="$(cut -d' ' -f1 < "$tmp/sum")"
case "$sum" in *[!0-9a-f]*|"") die "the checksum file for $VERSION isn't a sha256; nothing installed." ;; esac
[ "${#sum}" -eq 64 ] || die "the checksum file for $VERSION isn't a sha256; nothing installed."
fetch "$url" "$tmp/orcie.tgz" || die "couldn't download $url"
[ "$sum" = "$(sha256_of "$tmp/orcie.tgz")" ] || die "the download didn't match its checksum; nothing installed."
mkdir -p "$DIR" "$BIN"

# 2. Node.js
node_ok() { "$1" -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)' 2>/dev/null; }
NODE_DIR=""
if have node && node_ok node; then
  say "Node.js $(node -v): OK"
  # Run again by `orcie upgrade` with Orcie's own Node first on PATH: it is still Orcie's own copy, so the new launcher must keep the PATH line.
  if [ "$(command -v node)" = "$DIR/node/bin/node" ]; then NODE_DIR="$DIR/node/bin"; fi
elif [ -x "$DIR/node/bin/node" ] && node_ok "$DIR/node/bin/node"; then NODE_DIR="$DIR/node/bin"; say "Node.js (Orcie's own copy): OK"
else
  say "Node.js 22.13 or newer is needed; installing v$NODE_VERSION into $DIR/node (only Orcie uses it)."
  base="${ORCIE_NODE_MIRROR:-https://nodejs.org/dist}/v$NODE_VERSION"; name="node-v$NODE_VERSION-$plat-$narch"
  fetch "$base/SHASUMS256.txt" "$tmp/SHASUMS256.txt"
  fetch "$base/$name.tar.gz" "$tmp/node.tgz"
  want="$(grep " $name.tar.gz\$" "$tmp/SHASUMS256.txt" | cut -d' ' -f1)"
  [ -n "$want" ] && [ "$want" = "$(sha256_of "$tmp/node.tgz")" ] || die "the Node.js download didn't match its checksum; nothing installed."
  rm -rf "$DIR/node"; mkdir -p "$DIR/node"; tar -xzf "$tmp/node.tgz" -C "$DIR/node" --strip-components=1
  NODE_DIR="$DIR/node/bin"
  # Node's Linux build needs libatomic, which minimal images leave out.
  if ! "$NODE_DIR/node" -v >/dev/null 2>&1; then
    if "$NODE_DIR/node" -v 2>&1 | grep -q libatomic && have apt-get; then
      sudo=""; [ "$(id -u)" -eq 0 ] || { have sudo && sudo="sudo"; }
      if ask "Node.js needs libatomic1. Install it now? This runs: $sudo apt-get install -y libatomic1"; then $sudo apt-get install -y libatomic1 || die "installing libatomic1 failed"; fi
    fi
    "$NODE_DIR/node" -v >/dev/null 2>&1 || die "Node.js doesn't run here: $("$NODE_DIR/node" -v 2>&1 | head -1)"
  fi
fi

# 3. Docker
if have docker && docker info >/dev/null 2>&1; then say "Docker: OK"
elif [ "$plat" = linux ] && [ -r /etc/os-release ] && grep -qiE '^(ID|ID_LIKE)=.*(debian|ubuntu)' /etc/os-release; then
  sudo=""; [ "$(id -u)" -eq 0 ] || { have sudo && sudo="sudo"; }
  cmd="$sudo apt-get update && $sudo apt-get install -y docker.io && $sudo systemctl enable --now docker && $sudo usermod -aG docker $(id -un)"
  if [ -n "${ORCIE_SKIP_DOCKER:-}" ]; then say "Docker: skipped (ORCIE_SKIP_DOCKER)."
  elif ask "Docker isn't running. Install the distro's docker.io now, and add $(id -un) to the docker group (members of the docker group can act as root)? This runs: $cmd"; then
    sh -c "$cmd" || die "installing Docker failed; run the command above yourself, then this script again."
    say "Docker installed. Log out and back in (or run 'newgrp docker') so your user can use it."
  else say "Docker: not installed. Orcie needs it to run agents; install Docker, then run 'orcie setup'."; fi
else say "Docker isn't running. Install Docker Engine (https://docs.docker.com/engine/install/), then run 'orcie setup'."; fi

dest="$DIR/releases/$VERSION"; rm -rf "$dest.new"; mkdir -p "$dest.new"
tar -xzf "$tmp/orcie.tgz" -C "$dest.new" --strip-components=1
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
say "Next:  orcie setup"
}

main "$@"
