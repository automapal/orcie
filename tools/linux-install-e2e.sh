#!/usr/bin/env bash
# D86: install Orcie on a clean Linux box with scripts/install.sh, then a headless `orcie setup`, with no browser and no
# network. #643 step 5 [automapal-orcie-be-4]: a release is the single binaries only, so the hosts serve the binary that
# tools/release-binaries.sh makes from this checkout (its Node comes from nodejs.org once, checked, then kept), and the box
# needs no Node: there is no Node mirror any more.
#   tools/linux-install-e2e.sh [image]      (default ubuntu:24.04; needs Docker on this machine)
#   tools/linux-install-e2e.sh --server [image]   (#643 step 3, D117: the server install from the single binary; see below)
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
server=""; if [ "${1:-}" = --server ]; then server=1; shift; fi
image="${1:-ubuntu:24.04}"
cache="${ORCIE_E2E_CACHE:-$HOME/.cache/orcie-e2e}"; mkdir -p "$cache"
work="$(mktemp -d "$cache/run.XXXXXX")"; trap 'rm -rf "$work"' EXIT
case "$(docker info --format '{{.Architecture}}')" in x86_64|amd64) narch=x64 ;; aarch64|arm64) narch=arm64 ;; *) echo "unknown Docker CPU"; exit 1 ;; esac

# #643 step 3 [automapal-orcie-be-4]: --server is D117's server install from the single binary, on a box with systemd as PID 1 and
# its own Docker (privileged; run it with ubuntu:24.04 and debian:12). The binaries are made from this checkout as a release makes
# them (tools/release-binaries.sh, which needs npm ci here), as 9.9.9 and 9.9.10, and hosted as a release hosts them (step 5:
# the binaries only, no package). As root the box installs 9.9.9 into /opt/orcie, then tools/server-install-e2e.sh checks the
# service with ORCIE_EXPECT_BINARY (the binary, no node/, a program folder others can write is refused) and upgrades to 9.9.10 under the
# hardened unit. Every Orcie download comes from those local hosts. A binary install has no packages/ to `docker build` from,
# and these builds have no prebuilt images on ghcr, so the box's Docker builds the five images from this checkout's package,
# labelled with each build id (<version>+<commit>, as tools/publish-images.sh labels a release's), pushes them to a registry
# on the box's localhost:5000 and drops its own copies; ORCIE_IMAGE_REGISTRY=localhost:5000 (for setup, and through a drop-in
# for the unit, which re-obtains them after the upgrade) makes setup pull them from there. The box keeps its network for the
# registry image and the images' base images.
if [ -n "$server" ]; then
  host() { # host <dir> <version> <binaries-dir>: this machine's binary and its .sha256, as a release has them
    mkdir -p "$1/latest/download" "$1/download/v$2"; echo "$2" > "$1/latest/download/LATEST"
    cp "$3/orcie-$2-linux-$narch" "$3/orcie-$2-linux-$narch.sha256" "$1/download/v$2/"
  }
  scripts/package-release.sh 9.9.9 "$work/orcie-9.9.9" >/dev/null
  for v in 9.9.9 9.9.10; do
    [ -d "$work/orcie-$v" ] || cp -R "$work/orcie-9.9.9" "$work/orcie-$v"
    printf '%s\n%s\n' "$v" "$(git rev-parse HEAD)" > "$work/orcie-$v/RELEASE"
    tools/release-binaries.sh "$v" "$(git rev-parse HEAD)" "$work/orcie-$v" "$work/bin-$v" >/dev/null
    [ -s "$work/bin-$v/orcie-$v-linux-$narch" ] || { echo "release-binaries.sh made no orcie-$v-linux-$narch"; exit 1; }
    host "$work/rel" "$v" "$work/bin-$v"
    # Commander's #1207 run (debian:12) failed install.sh's checksum check: each hosted binary is checked here, and again on the
    # box (below), so such a failure names where the bytes changed. [automapal-orcie-be-4]
    (cd "$work/rel/download/v$v" && sha256sum -c --quiet "orcie-$v-linux-$narch.sha256") || { echo "FAIL the hosted orcie-$v-linux-$narch doesn't match its .sha256"; exit 1; }
  done
  cp scripts/install.sh tools/server-install-e2e.sh "$work/"
  srvimg="orcie-e2e-server:$(echo "$image" | tr ':/' '--')"
  docker image inspect "$srvimg" >/dev/null 2>&1 || printf 'FROM %s\nRUN apt-get update && apt-get install -y --no-install-recommends systemd systemd-sysv dbus docker.io ca-certificates curl iproute2 procps sudo && rm -rf /var/lib/apt/lists/*\nCMD ["/sbin/init"]\n' "$image" | docker build -q -t "$srvimg" - >/dev/null
  # The box's own dockerd can't run overlay on the box's overlay root (registry:2 failed "fstype: overlay ... invalid
  # argument"), so its stores are anonymous volumes, removed with the box (rm -v): /var/lib/docker, and /var/lib/containerd
  # for a Docker on the containerd image store (its overlayfs snapshotter lives there). [automapal-orcie-be-4]
  cid="$(docker run -d --privileged --cgroupns=host -v /sys/fs/cgroup:/sys/fs/cgroup:rw --tmpfs /run --tmpfs /run/lock -v /var/lib/docker -v /var/lib/containerd -v "$work:/e2e:ro" "$srvimg")"
  trap 'docker rm -fv "$cid" >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
  up=""; for _ in $(seq 1 60); do
    s="$(docker exec "$cid" systemctl is-system-running 2>/dev/null || true)"
    case "$s" in running|degraded) docker exec "$cid" docker info >/dev/null 2>&1 && { up=1; break; } ;; esac; sleep 1
  done
  [ -n "$up" ] || { echo "FAIL systemd or its Docker didn't start"; exit 1; }
  label="$(sed -n 's/^export const IMAGE_BUILD_LABEL = "\(.*\)";.*/\1/p' packages/server/src/domain/agent-containers.ts)"
  [ -n "$label" ] || { echo "couldn't read IMAGE_BUILD_LABEL"; exit 1; }
  docker exec -e LABEL="$label" -e SHA="$(git rev-parse HEAD)" "$cid" bash -euo pipefail -c '
    docker run -d --restart=always -p 127.0.0.1:5000:5000 --name registry registry:2 >/dev/null
    for _ in $(seq 1 30); do curl -fs http://localhost:5000/v2/ >/dev/null && break; sleep 1; done
    for v in 9.9.9 9.9.10; do
      for x in "orcie-agent packages/agent/Dockerfile" "orcie-browser packages/browser/Dockerfile" \
               "orcie-agent-codex packages/agent/Dockerfile.codex" "orcie-agent-gemini packages/agent/Dockerfile.gemini" \
               "orcie-connectors packages/connectors/Dockerfile"; do
        r="localhost:5000/${x%% *}:$v-$SHA"
        (cd "/e2e/orcie-$v" && docker build -q --label "$LABEL=$v+$SHA" -t "$r" -f "${x#* }" . >/dev/null) || { echo "FAIL building $r"; exit 1; }
        docker push -q "$r" >/dev/null && docker rmi "$r" >/dev/null
      done
    done
    mkdir -p /etc/systemd/system/orcie.service.d
    printf "[Service]\nEnvironment=ORCIE_IMAGE_REGISTRY=localhost:5000\n" > /etc/systemd/system/orcie.service.d/e2e-registry.conf
  '
  echo "ok   the images of 9.9.9 and 9.9.10, built from this checkout, are on the box's localhost:5000"
  docker exec -e NARCH="$narch" "$cid" bash -euo pipefail -c '
    { df -h /tmp /e2e || true; } | sed "s/^/     /"
    for v in 9.9.9 9.9.10; do (cd "/e2e/rel/download/v$v" && sha256sum -c --quiet "orcie-$v-linux-$NARCH.sha256") ||
      { echo "FAIL on the box, /e2e/rel/download/v$v/orcie-$v-linux-$NARCH does not match its .sha256 (on the host it did)"; ls -l "/e2e/rel/download/v$v"; exit 1; }; done
    t="$(mktemp -d)"; cp /e2e/rel/download/v9.9.9/orcie-9.9.9-linux-$NARCH "$t/b" && [ "$(sha256sum < "$t/b" | cut -d" " -f1)" = "$(cut -d" " -f1 < /e2e/rel/download/v9.9.9/orcie-9.9.9-linux-$NARCH.sha256)" ] ||
      { echo "FAIL a copy of orcie-9.9.9-linux-$NARCH into $t on the box does not match its .sha256 (disk full?)"; ls -l "$t"; df -h "$t"; rm -rf "$t"; exit 1; }
    rm -rf "$t"
  '
  echo "ok   the hosted binaries match their .sha256, on this machine and on the box"
  docker exec -e ORCIE_RELEASES=/e2e/rel -e ORCIE_INSTALLER=/e2e/install.sh -e ORCIE_EXPECT_BINARY=1 -e ORCIE_UPGRADE_TO=9.9.10 \
    -e ORCIE_IMAGE_REGISTRY=localhost:5000 \
    "$cid" bash /e2e/server-install-e2e.sh 9.9.9
  echo SERVER-BINARY-E2E-OK
  exit 0
fi

# Release hosts laid out like GitHub releases (latest/download/LATEST, download/vX.Y.Z/orcie-X.Y.Z-linux-<arch> and .sha256):
#   rel  the binary from this checkout, as release-brew.sh makes it
#   tst  the same binary built as a test build (ORCIE_TEST_BUILD=1, the only kind that may run fake mode), as 9.9.8
#   bad  a binary that doesn't match its sha256;  nosum  a binary with no sha256
host() { # host <dir> <version> <binaries folder>
  b="orcie-$2-linux-$narch"
  mkdir -p "$1/latest/download" "$1/download/v$2"; echo "$2" > "$1/latest/download/LATEST"
  cp "$3/$b" "$3/$b.sha256" "$1/download/v$2/"
}
scripts/package-release.sh 9.9.9 "$work/orcie-9.9.9" >/dev/null
printf '%s\n%s\n' 9.9.9 "$(git rev-parse HEAD)" > "$work/orcie-9.9.9/RELEASE"
tools/check-release-package.sh "$work/orcie-9.9.9" >/dev/null || { echo "the package failed its release check"; exit 1; }
mkdir -p "$work/bin"; tools/release-binaries.sh 9.9.9 "$(git rev-parse HEAD)" "$work/orcie-9.9.9" "$work/bin" >/dev/null
[ -f "$work/bin/orcie-9.9.9-linux-$narch" ] || { echo "tools/release-binaries.sh made no linux-$narch binary"; exit 1; }
host "$work/rel" 9.9.9 "$work/bin"
# #643 step 5 [automapal-orcie-be-4]: the test build. Only this script sets ORCIE_TEST_BUILD (release-brew.sh never does, a test
# checks); install.sh has no such switch, so no install from a release can ask for fake mode.
mkdir -p "$work/tbin"; ORCIE_TEST_BUILD=1 tools/release-binaries.sh 9.9.8 "$(git rev-parse HEAD)" "$work/orcie-9.9.9" "$work/tbin" >/dev/null
[ -f "$work/tbin/orcie-9.9.8-linux-$narch" ] || { echo "tools/release-binaries.sh made no linux-$narch test build"; exit 1; }
host "$work/tst" 9.9.8 "$work/tbin"
host "$work/bad" 9.9.9 "$work/bin"; echo "$(printf '0%.0s' $(seq 64))  orcie-9.9.9-linux-$narch" > "$work/bad/download/v9.9.9/orcie-9.9.9-linux-$narch.sha256"
host "$work/nosum" 9.9.9 "$work/bin"; rm "$work/nosum/download/v9.9.9/orcie-9.9.9-linux-$narch.sha256"
cp scripts/install.sh "$work/install.sh"
# The script cut off at every tenth of its length, as a dropped `curl | sh` would leave it.
n=$(wc -c < scripts/install.sh); for t in 1 2 3 4 5 6 7 8 9; do head -c "$(( n * t / 10 ))" scripts/install.sh > "$work/install-cut-$t.sh"; done

# A clean Ubuntu with only libatomic1 added (the binary carries Node's Linux build, which needs it; install.sh offers it as root,
# and this run is a plain user).
base="orcie-e2e-linux:$(echo "$image" | tr ':/' '--')"
docker image inspect "$base" >/dev/null 2>&1 || printf 'FROM %s\nRUN apt-get update && apt-get install -y --no-install-recommends libatomic1 && rm -rf /var/lib/apt/lists/*\n' "$image" | docker build -q -t "$base" - >/dev/null

cat > "$work/inbox.sh" <<'INBOX'
set -eu
cd ~
export PATH="$HOME/.local/bin:$PATH"
nothing_installed() { [ ! -e "$HOME/.local/bin" ] && [ ! -e "$HOME/.local/share/automapal-orcie" ]; }
refused() { # refused <label> <expected text> <command...>
  label="$1" want="$2"; shift 2
  if "$@" < /dev/null > out.log 2>&1; then echo "FAIL $label: it succeeded"; cat out.log; exit 1; fi
  [ -z "$want" ] || grep -q "$want" out.log || { echo "FAIL $label: no '$want'"; cat out.log; exit 1; }
  nothing_installed || { echo "FAIL $label: something was installed"; exit 1; }
  echo "ok   $label"
}
for t in 1 2 3 4 5 6 7 8 9; do refused "a script cut off at $t/10 runs nothing" "" env ORCIE_RELEASES=/e2e/rel sh -c "cat /e2e/install-cut-$t.sh | sh"; done
refused "a binary that fails its sha256" "didn.t match its checksum" env ORCIE_RELEASES=/e2e/bad sh /e2e/install.sh
refused "a binary with no sha256" "couldn.t get orcie-9.9.9-linux-[a-z0-9]*.sha256 for 9.9.9" env ORCIE_RELEASES=/e2e/nosum sh /e2e/install.sh
refused "an install folder the launcher can't hold" "can.t hold safely" env ORCIE_RELEASES=/e2e/rel sh /e2e/install.sh --dir "$HOME/a\$b"

ORCIE_RELEASES=/e2e/rel sh /e2e/install.sh < /dev/null > install.log 2>&1 || { cat install.log; exit 1; }
[ "$(orcie version)" = "orcie 9.9.9 (built from $(echo "$SRC" | cut -c1-7))" ] || { echo "FAIL version: $(orcie version)"; exit 1; }
echo "ok   installed: $(orcie version)"
if orcie setup --yes --fake < /dev/null > fake.log 2>&1; then echo "FAIL a release ran fake mode"; exit 1; fi
grep -q "isn't available" fake.log || { cat fake.log; exit 1; }
! orcie status 2>/dev/null | grep -qi "running" || { echo "FAIL something started"; exit 1; }
echo "ok   a release refuses --fake and starts nothing"

ORCIE_RELEASES=/e2e/tst sh /e2e/install.sh --version 9.9.8 < /dev/null > install2.log 2>&1 || { cat install2.log; exit 1; }
orcie setup --yes --fake < /dev/null > setup.log 2>&1 || { tail -30 setup.log; exit 1; }
ok=""; for i in $(seq 1 30); do if orcie status 2>/dev/null | grep -qi running; then ok=1; break; fi; sleep 1; done
[ -n "$ok" ] || { echo "FAIL not running"; tail -30 setup.log; exit 1; }
echo "ok   headless setup on a test build: $(orcie status 2>&1 | grep -i stack | tr -s ' ')"
orcie down > /dev/null 2>&1 || true
echo E2E-OK
INBOX

docker run --rm --network none -e ORCIE_SKIP_DOCKER=1 -e SRC="$(git rev-parse HEAD)" \
  -v "$work:/e2e:ro" "$base" bash -euo pipefail -c '
    useradd -m tester
    su tester -c "env SRC=$SRC ORCIE_SKIP_DOCKER=1 sh /e2e/inbox.sh"
  '

# D86, QA's gate: a reboot with nobody logged in. Ubuntu with systemd as PID 1 (privileged; libpam-systemd so a user manager
# can run). The owner logs in once (as over SSH), installs, sets up and turns autostart on (linger through sudo -n, allowed for
# exactly that command); then the box restarts, and with no session at all Orcie must answer.
sysimg="orcie-e2e-systemd:$(echo "$image" | tr ':/' '--')"
docker image inspect "$sysimg" >/dev/null 2>&1 || printf 'FROM %s\nRUN apt-get update && apt-get install -y --no-install-recommends systemd systemd-sysv dbus dbus-user-session libpam-systemd libatomic1 sudo && rm -rf /var/lib/apt/lists/*\nCMD ["/sbin/init"]\n' "$image" | docker build -q -t "$sysimg" - >/dev/null
cid="$(docker run -d --privileged --cgroupns=host --network none -v /sys/fs/cgroup:/sys/fs/cgroup:rw --tmpfs /run --tmpfs /run/lock \
  -v "$work:/e2e:ro" "$sysimg")"
trap 'docker rm -f "$cid" >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
booted() { for i in $(seq 1 40); do s="$(docker exec "$cid" systemctl is-system-running 2>/dev/null || true)"; case "$s" in running|degraded) return 0 ;; esac; sleep 1; done; return 1; }
booted || { echo "FAIL systemd didn't boot"; exit 1; }
docker exec "$cid" bash -euo pipefail -c '
  useradd -m -s /bin/bash tester
  echo "tester ALL=(root) NOPASSWD: /usr/bin/loginctl enable-linger tester" > /etc/sudoers.d/orcie-linger; chmod 440 /etc/sudoers.d/orcie-linger
  su - tester -c "set -e
    export ORCIE_SKIP_DOCKER=1 PATH=\$HOME/.local/bin:\$PATH
    ORCIE_RELEASES=/e2e/tst sh /e2e/install.sh --version 9.9.8 < /dev/null > install.log 2>&1 || { cat install.log; exit 1; }
    orcie setup --yes --fake < /dev/null > setup.log 2>&1 || { tail -20 setup.log; exit 1; }
    orcie autostart on < /dev/null > autostart.log 2>&1 || { cat autostart.log; exit 1; }
    grep -q \"Linger is on\" autostart.log || { cat autostart.log; exit 1; }
    grep -q \"sudo -n loginctl enable-linger tester\" autostart.log || { cat autostart.log; exit 1; }
    [ \"\$(stat -c %a \$HOME/.local/share/automapal-orcie/default)\" = 700 ] || { echo FAIL data folder mode; exit 1; }
  " < /dev/null
'
echo "ok   autostart on: a user service, linger through sudo -n, data folder 0700"
docker restart "$cid" >/dev/null
booted || { echo "FAIL systemd didn't boot after the restart"; exit 1; }
docker exec "$cid" bash -euo pipefail -c '
  [ "$(loginctl list-sessions --no-legend | wc -l)" = 0 ] || { echo "FAIL someone is logged in"; exit 1; }
  th=$(getent passwd tester | cut -d: -f6)
  # #643 step 5: the box has no Node (the binary carries its own), so bash asks for /api/health itself.
  port=$(grep -o "\"port\": *[0-9]*" "$th/.local/share/automapal-orcie/default/settings.json" | head -1 | tr -dc 0-9)
  [ -n "$port" ] || { echo "FAIL no port in settings.json"; exit 1; }
  healthy() { exec 3<>"/dev/tcp/127.0.0.1/$port" || return 1; printf "GET /api/health HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n" >&3; head -1 <&3 | grep -q " 200"; }
  for i in $(seq 1 60); do
    if (healthy) 2>/dev/null; then
      who=$(ps -o user= -p "$(pgrep -f "orcie.* watch" | head -1)" | tr -d " ")
      [ "$who" = tester ] || { echo "FAIL the watchdog runs as \"$who\", not tester"; exit 1; }
      echo "ok   after a reboot with nobody logged in, Orcie answers on $port (watchdog runs as $who)"; exit 0; fi
    sleep 2
  done
  echo "FAIL Orcie did not come back after the reboot"; systemctl status user@1001 --no-pager | head -5; exit 1
'
echo REBOOT-E2E-OK
