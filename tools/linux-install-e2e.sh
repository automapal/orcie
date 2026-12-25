#!/usr/bin/env bash
# D86: install Orcie on a clean Linux box with scripts/install.sh, then a headless `orcie setup`, with no browser and no
# network. #643 step 5 [automapal-orcie-be-4]: a release is the single binaries only, so the hosts serve the binary that
# tools/release-binaries.sh makes from this checkout (its Node comes from nodejs.org once, checked, then kept), and the box
# needs no Node: there is no Node mirror any more.
#   tools/linux-install-e2e.sh [image]      (default ubuntu:24.04; needs Docker on this machine)
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
image="${1:-ubuntu:24.04}"
cache="${ORCIE_E2E_CACHE:-$HOME/.cache/orcie-e2e}"; mkdir -p "$cache"
work="$(mktemp -d "$cache/run.XXXXXX")"; trap 'rm -rf "$work"' EXIT
case "$(docker info --format '{{.Architecture}}')" in x86_64|amd64) narch=x64 ;; aarch64|arm64) narch=arm64 ;; *) echo "unknown Docker CPU"; exit 1 ;; esac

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
