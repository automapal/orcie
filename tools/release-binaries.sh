#!/bin/sh
# #643 step 4 [automapal-orcie-be-4]: the single binaries a release attaches, orcie-<version>-linux-x64 and orcie-<version>-linux-arm64,
# and on a Mac also orcie-<version>-darwin-x64 and orcie-<version>-darwin-arm64 (step 2), each with its .sha256 ("<hash>  <name>",
# as the tarball's), for scripts/install.sh to prefer over the package. Called by scripts/release-brew.sh from the release commit's
# checkout; a failure there never stops the release (the tarball still ships).
#
#   tools/release-binaries.sh <version> <commit> <package folder> <out folder>
#
# The package folder is package-release.sh's output: its packages/server/dist (the bundled server) and apps/web/dist are what the
# binaries carry. This checkout's tools/build-sea.sh makes them (it needs npm ci's esbuild and postject here).
# - Before build-sea.sh can make another platform's binary (ORCIE_SEA_TARGET_NODE, #643 step 3), there is nothing to make: it
#   says so and exits 0. A step-1 build-sea.sh makes a server-only binary, which install.sh must never be offered.
# - Node is the NODE_VERSION install.sh pins: this host's tarball makes the executables, each target's is copied into one. All
#   come from nodejs.org (ORCIE_NODE_DIST), each checked against its SHASUMS256.txt.
# - The darwin binaries only on a Mac: build-sea.sh ad-hoc signs them there (codesign --sign -), and macOS won't run an arm64
#   binary with no signature, so elsewhere they are left out, with a note. Each one's signature is checked (codesign --verify).
#   They are not notarised; that is the owner's call (#643). install.sh downloads with curl, which sets no quarantine flag.
# - All the binaries or none: one that fails leaves the out folder as it was, and the run exits 1. The binary for this host is
#   also run: its --version must print "orcie <version>" (a binary that can't start, as the 0.9.4 test build did, is never
#   attached). On a host that is no target that check can't run, and it says so.
# The binaries go to the out folder given; release-brew attaches them to the GitHub release and copies them beside the tarball
# for tools/publish-mirror.sh, which stages them on the mirror (#643 step 1). [automapal-orcie-be-4]
set -eu
[ $# -eq 4 ] || { echo "usage: $0 <version> <commit> <package folder> <out folder>" >&2; exit 2; }
ver="$1"; commit="$2"; pkg="$3"; out="$4"
here="$(cd "$(dirname "$0")/.." && pwd)"
case "$ver" in *[!0-9.]*|"") echo "not a version: $ver" >&2; exit 2 ;; esac
case "$commit" in *[!0-9a-f]*|"") echo "not a commit: $commit" >&2; exit 2 ;; esac
# #643 step 5: ORCIE_TEST_BUILD=1 marks the binaries test builds (a `test-build` asset), the only kind that may run fake mode.
# Only tools/linux-install-e2e.sh sets it; scripts/release-brew.sh never does (a test checks), and install.sh has no such flag.
test_build=""; [ "${ORCIE_TEST_BUILD:-}" != 1 ] || { test_build=1; echo "note: ORCIE_TEST_BUILD=1: these binaries are test builds, never for a release." >&2; }

if ! grep -q ORCIE_SEA_TARGET_NODE "$here/tools/build-sea.sh" 2>/dev/null; then
  echo "note: no single binaries for $ver (this commit's tools/build-sea.sh can't make another platform's binary yet, #643)."
  exit 0
fi
for d in "$pkg/packages/server/dist" "$pkg/apps/web/dist"; do [ -d "$d" ] || { echo "no $d" >&2; exit 1; }; done
node_version="$(sed -n 's/^NODE_VERSION="\${ORCIE_NODE_VERSION:-\([0-9.]*\)}".*/\1/p' "$here/scripts/install.sh")"
[ -n "$node_version" ] || { echo "couldn't read NODE_VERSION from scripts/install.sh" >&2; exit 1; }

host_os="$(uname -s | tr '[:upper:]' '[:lower:]')"
case "$(uname -m)" in x86_64) host_arch=x64 ;; aarch64|arm64) host_arch=arm64 ;; *) echo "no Node for $(uname -m)" >&2; exit 1 ;; esac
host="$host_os-$host_arch"
TARGETS="linux-x64 linux-arm64"
if [ "$host_os" = darwin ]; then TARGETS="$TARGETS darwin-x64 darwin-arm64"
else echo "note: no darwin binaries for $ver: they are made and ad-hoc signed on a Mac only (#643)."; fi

# build-sea.sh reads the version from the checkout's RELEASE, as the package's: "<version>\n<commit>". The checkout is the
# release's own worktree; a RELEASE already there is put back on exit.
stamped=""
restore() { [ -n "$stamped" ] || return 0; rm -f "$here/RELEASE"; [ ! -e "$here/RELEASE.binaries" ] || mv "$here/RELEASE.binaries" "$here/RELEASE"; stamped=""; }
work="$(mktemp -d)"; trap 'restore; rm -rf "$work"' EXIT; trap 'exit 1' INT TERM
sha() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
dist="${ORCIE_NODE_DIST:-https://nodejs.org/dist}/v$node_version"
curl -fsSL --proto '=https,file' -o "$work/SHASUMS256.txt" "$dist/SHASUMS256.txt" || { echo "couldn't get Node's SHASUMS256.txt" >&2; exit 1; }
# node <platform>: the bin/node of Node's tarball for it, checked and unpacked into $work/node-<platform>.
node_for() {
  n="node-v$node_version-$1.tar.gz"
  want="$(grep -E "^[0-9a-f]{64}  $n\$" "$work/SHASUMS256.txt" | cut -d' ' -f1 || true)"
  [ -n "$want" ] || { echo "no $n in Node's SHASUMS256.txt" >&2; return 1; }
  curl -fsSL --proto '=https,file' -o "$work/$n" "$dist/$n" || { echo "couldn't download $n" >&2; return 1; }
  [ "$want" = "$(sha "$work/$n")" ] || { echo "$n didn't match Node's SHASUMS256.txt" >&2; return 1; }
  mkdir -p "$work/node-$1"; tar -xzf "$work/$n" -C "$work/node-$1" --strip-components=1
  [ -f "$work/node-$1/bin/node" ] || { echo "$n has no bin/node" >&2; return 1; }
}
node_for "$host"
host_node="$work/node-$host/bin/node"
[ "$("$host_node" -v 2>/dev/null)" = "v$node_version" ] || { echo "Node's $host tarball doesn't run here as v$node_version" >&2; exit 1; }

[ ! -e "$here/RELEASE" ] || mv "$here/RELEASE" "$here/RELEASE.binaries"
stamped=1; printf '%s\n%s\n' "$ver" "$commit" > "$here/RELEASE"
built="$work/built"; mkdir -p "$built"
for t in $TARGETS; do
  if [ "$t" = "$host" ]; then tn="$host_node"; else node_for "$t" || exit 1; tn="$work/node-$t/bin/node"; fi
  ORCIE_SEA_TEST_BUILD="$test_build" ORCIE_SEA_TARGET="$t" ORCIE_SEA_NODE="$host_node" ORCIE_SEA_TARGET_NODE="$tn" \
    ORCIE_SEA_DIST="$pkg/packages/server/dist" ORCIE_SEA_WEB="$pkg/apps/web/dist" \
    "$here/tools/build-sea.sh" "$work/sea" || { echo "the $t binary was not made" >&2; exit 1; }
  b="orcie-$ver-$t"
  [ -s "$work/sea/orcie-server-$t" ] || { echo "build-sea.sh made no orcie-server-$t" >&2; exit 1; }
  mv "$work/sea/orcie-server-$t" "$built/$b"; chmod 755 "$built/$b"
  case "$t" in darwin-*)
    v="$(codesign --verify --strict "$built/$b" 2>&1)" || { echo "the $t binary's signature doesn't hold: ${v:-codesign --verify failed}" >&2; exit 1; } ;;
  esac
  if [ "$t" = "$host" ]; then
    got="$(HOME="$work/home" "$built/$b" --version 2>&1)" || { echo "the $t binary doesn't start: ${got:-no output}" >&2; exit 1; }
    case "$got" in "orcie $ver"|"orcie $ver "*) ;; *) echo "the $t binary's --version said '$got', not orcie $ver" >&2; exit 1 ;; esac
  fi
  (cd "$built" && printf '%s  %s\n' "$(sha "$b")" "$b" > "$b.sha256")
done
case " $TARGETS " in *" $host "*) ;; *) echo "note: $host is not a target, so no binary was run here." ;; esac
restore
mkdir -p "$out"
for t in $TARGETS; do b="orcie-$ver-$t"; mv "$built/$b" "$built/$b.sha256" "$out/"; echo "$out/$b $(cut -d' ' -f1 < "$out/$b.sha256")"; done
