#!/usr/bin/env bash
# D117: the server install on a real Ubuntu 24.04 / Debian 12 box with systemd and Docker, run as root (a throwaway VM).
#   ORCIE_RELEASES=<release host or folder> tools/server-install-e2e.sh [version]
# Installs system-wide, runs `orcie setup --headless --server --yes`, then checks: the unit is up and answers on 127.0.0.1,
# nothing listens beyond loopback, the data folder is 0700 orcie, `down` stays down past the watchdog's checks, `up` brings it back,
# and `upgrade` works under the hardened unit. Author: automapal-backend-dev-2. (Written without a systemd box to run it on.)
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "run as root"; exit 1; }
: "${ORCIE_RELEASES:?set ORCIE_RELEASES to the release host or a folder laid out like it}"
version="${1:-}"
export ORCIE_INSTALL_DIR=/opt/orcie ORCIE_BIN_DIR=/usr/local/bin ORCIE_SKIP_DOCKER="${ORCIE_SKIP_DOCKER:-}"
sh "${ORCIE_INSTALLER:-./scripts/install.sh}" --yes ${version:+--version "$version"} </dev/null
orcie setup --headless --server --yes </dev/null
port="$(sed -n 's/^ORCIE_PORT=//p' /etc/orcie/orcie.env)"
health() { curl -fsS --max-time 3 "http://127.0.0.1:$port/api/health" >/dev/null 2>&1; }
wait_for() { for _ in $(seq 1 60); do "$@" && return 0; sleep 2; done; return 1; }
ok() { echo "ok   $*"; }
wait_for health || { echo "FAIL not answering on 127.0.0.1:$port"; journalctl -u orcie --no-pager | tail -30; exit 1; }
systemctl is-active --quiet orcie.service; ok "the unit is active and answers on 127.0.0.1:$port"
! ss -ltnH | awk '{print $4}' | grep -E "(^|:)$port$" | grep -vE '^(127\.0\.0\.1|\[::1\]):' || { echo "FAIL a listener beyond loopback"; exit 1; }
ok "nothing listens beyond loopback"
for d in /var/lib/orcie /var/lib/orcie/data /var/lib/orcie/config; do [ "$(stat -c '%a %U' $d)" = "700 orcie" ] || { echo "FAIL $d: $(stat -c '%a %U' $d)"; exit 1; }; done
# (server.key is made on first 2FA or vault use, so a fresh box has none: only that it is never in data/)
[ ! -e /var/lib/orcie/data/server.key ] && ! find /var/lib/orcie/data -name server.key | grep -q . || { echo "FAIL a server key is in the data folder"; exit 1; }
[ "$(stat -c '%a %U' /etc/orcie/orcie.env)" = "600 orcie" ] || { echo "FAIL env file mode"; exit 1; }
ok "data folder 0700 and env file 0600, owned by orcie"
! sudo -u nobody orcie status >/dev/null 2>&1 || { echo "FAIL a plain user ran orcie status"; exit 1; }
# A second setup on the live install must leave the service running (it stops the unit for the first-run steps, then starts it).
orcie setup --headless --server --yes </dev/null
wait_for health || { echo "FAIL not answering after a second setup"; exit 1; }
systemctl is-active --quiet orcie.service || { echo "FAIL the unit is not active after a second setup"; exit 1; }
ok "a second setup leaves the service active and answering"
orcie down </dev/null; sleep 70
! health || { echo "FAIL down did not stay down"; exit 1; }
ok "down stays down past the watchdog's checks"
orcie up </dev/null; wait_for health || { echo "FAIL up did not bring it back"; exit 1; }
ok "up brings it back"
orcie up </dev/null; orcie up </dev/null; sleep 5
[ "$(pgrep -fc 'packages/server/dist/main.js')" = 1 ] || { echo "FAIL more than one server after up twice: $(pgrep -fc 'packages/server/dist/main.js')"; exit 1; }
ok "up twice leaves one server"
for p in $(pgrep -f 'packages/server/dist/main.js'); do grep -q 'system.slice/orcie.service' /proc/$p/cgroup || { echo "FAIL server $p is not in orcie.service: $(cat /proc/$p/cgroup)"; exit 1; }; done
ok "every server process runs inside orcie.service, under its hardening"
orcie upgrade ${version:+--version "$version"} </dev/null
wait_for health || { echo "FAIL not answering after upgrade"; journalctl -u orcie --no-pager | tail -30; exit 1; }
env -i PATH=/usr/local/bin:/usr/bin:/bin orcie version >/dev/null || { echo "FAIL orcie no longer runs with a bare PATH after the upgrade (the launcher lost its Node)"; exit 1; }
[ ! -w /opt/orcie ] || sudo -u orcie test ! -w /opt/orcie || { echo "FAIL orcie can write the program folder"; exit 1; }
ok "upgrade works under the hardened unit; the program folder is not writable by orcie"
orcie uninstall --server </dev/null; ! systemctl is-enabled --quiet orcie.service 2>/dev/null; [ -d /var/lib/orcie ]
ok "uninstall --server removed the unit and kept the data"
! pgrep -f 'packages/server/dist/main.js' >/dev/null || { echo "FAIL a server is still running after uninstall"; exit 1; }
ok "no server is left running after uninstall"
echo SERVER-E2E-OK
