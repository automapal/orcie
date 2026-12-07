#!/usr/bin/env bash
# D86: install Orcie on a clean Linux box with scripts/install.sh, then a headless `orcie setup`, with no browser and no
# network: the release package is built from this checkout and Node comes from a local mirror (cached after one download).
#   tools/linux-install-e2e.sh [image]      (default ubuntu:24.04; needs Docker on this machine)
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
image="${1:-ubuntu:24.04}"
NODE_VERSION="${ORCIE_NODE_VERSION:-26.14.0}"
cache="${ORCIE_E2E_CACHE:-$HOME/.cache/orcie-e2e}"; mkdir -p "$cache"
work="$(mktemp -d "$cache/run.XXXXXX")"; trap 'rm -rf "$work"' EXIT
mkdir -p "$cache/node/v$NODE_VERSION" # (the Docker VM shares the home folder, not the system temp folder)

# The Node build the box will ask for (Linux, this machine's CPU), checked against nodejs.org's sums once, then kept.
case "$(docker info --format '{{.Architecture}}')" in x86_64|amd64) narch=x64 ;; aarch64|arm64) narch=arm64 ;; *) echo "unknown Docker CPU"; exit 1 ;; esac
name="node-v$NODE_VERSION-linux-$narch.tar.gz"; m="$cache/node/v$NODE_VERSION"
[ -f "$m/SHASUMS256.txt" ] || curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt" -o "$m/SHASUMS256.txt"
[ -f "$m/$name" ] || curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/$name" -o "$m/$name"

# The release package from this checkout, as the releases host would serve it: X.Y.Z.tar.gz, its sha256, and "latest".
ver=9.9.9
scripts/package-release.sh "$ver" "$work/pkg" >/dev/null
printf '%s\n%s\n' "$ver" "$(git rev-parse HEAD)" > "$work/pkg/RELEASE"
mkdir -p "$work/rel"; mv "$work/pkg" "$work/orcie-$ver"
(cd "$work" && COPYFILE_DISABLE=1 tar --no-xattrs -czf "rel/$ver.tar.gz" "orcie-$ver" 2>/dev/null || tar -czf "rel/$ver.tar.gz" "orcie-$ver")
(cd "$work/rel" && { sha256sum "$ver.tar.gz" 2>/dev/null || shasum -a 256 "$ver.tar.gz"; } > "$ver.tar.gz.sha256" && echo "$ver" > latest)
cp scripts/install.sh "$work/install.sh"
# A host whose package doesn't match its sha256: the installer must refuse it and install nothing.
mkdir -p "$work/bad"; cp "$work/rel/$ver.tar.gz" "$work/rel/latest" "$work/bad/"; echo "0000000000000000000000000000000000000000000000000000000000000000  $ver.tar.gz" > "$work/bad/$ver.tar.gz.sha256"

# A clean Ubuntu with only libatomic1 added (Node's Linux build needs it; server images carry it, the minimal image doesn't).
base="orcie-e2e-linux:$(echo "$image" | tr ':/' '--')"
docker image inspect "$base" >/dev/null 2>&1 || printf 'FROM %s\nRUN apt-get update && apt-get install -y --no-install-recommends libatomic1 && rm -rf /var/lib/apt/lists/*\n' "$image" | docker build -q -t "$base" - >/dev/null

docker run --rm --network none -e ORCIE_SKIP_DOCKER=1 \
  -v "$work:/e2e:ro" -v "$cache/node:/node-mirror:ro" "$base" bash -euo pipefail -c '
    useradd -m tester
    su tester -c "
      set -eu
      cd ~
      if ORCIE_RELEASES=/e2e/bad ORCIE_NODE_MIRROR=/node-mirror ORCIE_NODE_VERSION='"$NODE_VERSION"' sh /e2e/install.sh < /dev/null > bad.log 2>&1; then echo \"tampered package was installed\"; exit 1; fi
      grep -q \"didn.t match its checksum\" bad.log || { cat bad.log; exit 1; }
      [ ! -e \$HOME/.local/bin/orcie ] || { echo \"a command was linked from a tampered package\"; exit 1; }
      echo \"TAMPERED: refused\"
      ORCIE_RELEASES=/e2e/rel ORCIE_NODE_MIRROR=/node-mirror ORCIE_NODE_VERSION='"$NODE_VERSION"' sh /e2e/install.sh < /dev/null
      export PATH=\$HOME/.local/bin:\$PATH
      echo \"VERSION: \$(orcie version)\"
      orcie setup --yes --fake < /dev/null > setup.log 2>&1 || { tail -30 setup.log; exit 1; }
      port=\$(node -e \"console.log(require(process.env.HOME+\\\"/.local/share/automapal-orcie/default/settings.json\\\").port)\" 2>/dev/null || \$HOME/.local/share/automapal-orcie/install/node/bin/node -e \"console.log(require(process.env.HOME+\\\"/.local/share/automapal-orcie/default/settings.json\\\").port)\")
      ok=\"\"; for i in \$(seq 1 30); do if orcie status 2>/dev/null | grep -qi running; then ok=1; break; fi; sleep 1; done
      echo \"STATUS: \$(orcie status 2>&1 | head -3 | tr \"\\n\" \" \")\"
      [ -n \"\$ok\" ] || { tail -30 setup.log; exit 1; }
      echo \"PORT: \$port\"
      orcie down > /dev/null 2>&1 || true
      echo E2E-OK
    "
  '
