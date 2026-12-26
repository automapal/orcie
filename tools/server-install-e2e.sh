#!/usr/bin/env bash
# D117: the server install on a real Ubuntu 24.04 / Debian 12 box with systemd and Docker, run as root (a throwaway VM).
#   ORCIE_RELEASES=<release host or folder> tools/server-install-e2e.sh [version]
# Installs system-wide, runs `orcie setup --headless --server --yes`, then checks: the unit is up and answers on 127.0.0.1,
# nothing listens beyond loopback, the data folder is 0700 orcie, `down` stays down past the watchdog's checks, `up` brings it back,
# and `upgrade` works under the hardened unit. Author: automapal-backend-dev-2. (Written without a systemd box to run it on.)
# #643 step 3 [automapal-orcie-be-4]: also the single binary (tools/linux-install-e2e.sh --server runs it so):
#   ORCIE_EXPECT_BINARY=1  the install must be the binary: install.sh said so, no node/ folder, releases/X.Y.Z holds only orcie and
#                          RELEASE, and after the upgrade every server process runs the new binary
#   ORCIE_UPGRADE_TO=X.Y.Z `orcie upgrade --version X.Y.Z`, which must then be the version installed and running
# Either way setup must refuse a program folder (releases/X.Y.Z, the binary's own folder) that others can write. So must a folder above it (releases/, /opt/orcie).
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "run as root"; exit 1; }
: "${ORCIE_RELEASES:?set ORCIE_RELEASES to the release host or a folder laid out like it}"
version="${1:-}"
export ORCIE_INSTALL_DIR=/opt/orcie ORCIE_BIN_DIR=/usr/local/bin ORCIE_SKIP_DOCKER="${ORCIE_SKIP_DOCKER:-}"
sh "${ORCIE_INSTALLER:-./scripts/install.sh}" --yes ${version:+--version "$version"} </dev/null 2>&1 | tee /root/orcie-install.log
ok() { echo "ok   $*"; }
# #213 gap 3 [automapal-orcie-be-2]: root with a bare PATH (cron, a unit, `env -i`) has no /usr/sbin or /sbin, where useradd,
# usermod, runuser, modprobe and userdel live. The real setup, a status and the uninstall run so: each must find them itself.
bare() { env -i PATH=/usr/bin:/bin HOME=/root /usr/local/bin/orcie "$@"; }
# The server's processes, from the package (node .../packages/server/dist/main.js) or the binary (<binary> __entry main).
SERVER='packages/server/dist/main\.js|__entry main( |$)'
# The release folder the command runs: the launcher's last line is exec "<DIR>/releases/X.Y.Z/orcie" "$@".
release_dir() { sed -n 's|^exec "\(.*\)/orcie" .*|\1|p' /usr/local/bin/orcie; }
binary_layout() { # binary_layout <version>
  [ "$(release_dir)" = "/opt/orcie/releases/$1" ] || { echo "FAIL the command runs $(release_dir), not releases/$1"; exit 1; }
  [ "$(ls -A "/opt/orcie/releases/$1" | sort | tr '\n' ' ')" = "RELEASE orcie " ] || { echo "FAIL releases/$1 holds $(ls -A "/opt/orcie/releases/$1" | tr '\n' ' ')"; exit 1; }
  [ ! -e /opt/orcie/node ] || { echo "FAIL a binary install has a node/ folder"; exit 1; }
}
if [ -n "${ORCIE_EXPECT_BINARY:-}" ]; then
  grep -q "Using the single binary for linux-" /root/orcie-install.log || { echo "FAIL install.sh did not use the single binary"; exit 1; }
  grep -q "Node.js: not needed" /root/orcie-install.log || { echo "FAIL install.sh looked for Node for a binary"; exit 1; }
  binary_layout "$(head -1 "$(release_dir)/RELEASE")"
  ok "the single binary is installed: $(release_dir) holds orcie and RELEASE, no node/"
fi
rel="$(release_dir)"
[ "$(stat -c '%u' "$rel")" = 0 ] && [ $(( 0$(stat -c '%a' "$rel") & 022 )) = 0 ] || { echo "FAIL $rel: $(stat -c '%a %U' "$rel")"; exit 1; }
chmod g+w "$rel"
if orcie setup --headless --server --yes </dev/null >/root/orcie-refused.log 2>&1; then echo "FAIL setup took a program folder others can write"; exit 1; fi
chmod g-w "$rel"
grep -q "must be owned by root and not writable by anyone else" /root/orcie-refused.log || { echo "FAIL no program-folder refusal"; cat /root/orcie-refused.log; exit 1; }
! systemctl is-enabled --quiet orcie.service 2>/dev/null || { echo "FAIL the refused setup enabled the unit"; exit 1; }
ok "setup refuses a program folder ($rel) others can write, and changes nothing"
# [automapal-orcie-be-3] #1106 QA: and a folder above it (releases/, /opt/orcie), which would let someone swap the program folder.
for up in "$(dirname "$rel")" "$(dirname "$(dirname "$rel")")"; do
  chmod o+w "$up"
  if orcie setup --headless --server --yes </dev/null >/root/orcie-refused.log 2>&1; then chmod o-w "$up"; echo "FAIL setup took $up others can write"; exit 1; fi
  chmod o-w "$up"
  grep -q "The folder $up, above the program folder $rel, must be owned by root" /root/orcie-refused.log || { echo "FAIL no refusal for $up"; cat /root/orcie-refused.log; exit 1; }
  ! systemctl is-enabled --quiet orcie.service 2>/dev/null || { echo "FAIL the refused setup enabled the unit"; exit 1; }
  ok "setup refuses $up (above the program folder) others can write, and changes nothing"
done
bare setup --headless --server --yes </dev/null
port="$(sed -n 's/^ORCIE_PORT=//p' /etc/orcie/orcie.env)"
health() { curl -fsS --max-time 3 "http://127.0.0.1:$port/api/health" >/dev/null 2>&1; }
wait_for() { for _ in $(seq 1 60); do "$@" && return 0; sleep 2; done; return 1; }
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
bare status </dev/null >/root/orcie-bare.log 2>&1 || { echo "FAIL orcie status as root with a bare PATH (#213)"; cat /root/orcie-bare.log; exit 1; }
bare restart </dev/null >/root/orcie-bare.log 2>&1 || { echo "FAIL orcie restart as root with a bare PATH (#213)"; cat /root/orcie-bare.log; exit 1; }
wait_for health || { echo "FAIL not answering after a bare-PATH restart"; exit 1; }
ok "setup, status and restart as root with a bare PATH (PATH=/usr/bin:/bin)"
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
[ "$(pgrep -fc "$SERVER")" = 1 ] || { echo "FAIL not one server after up twice: $(pgrep -fc "$SERVER")"; exit 1; }
ok "up twice leaves one server"
for p in $(pgrep -f "$SERVER"); do grep -q 'system.slice/orcie.service' /proc/$p/cgroup || { echo "FAIL server $p is not in orcie.service: $(cat /proc/$p/cgroup)"; exit 1; }; done
ok "every server process runs inside orcie.service, under its hardening"
to="${ORCIE_UPGRADE_TO:-$version}"
orcie upgrade ${to:+--version "$to"} </dev/null
wait_for health || { echo "FAIL not answering after upgrade"; journalctl -u orcie --no-pager | tail -30; exit 1; }
if [ -n "${ORCIE_UPGRADE_TO:-}" ]; then
  orcie version | grep -q "^orcie $ORCIE_UPGRADE_TO\( \|$\)" || { echo "FAIL after upgrading to $ORCIE_UPGRADE_TO: $(orcie version)"; exit 1; }
  ok "upgrade --version $ORCIE_UPGRADE_TO installed it: $(orcie version)"
fi
if [ -n "${ORCIE_EXPECT_BINARY:-}" ]; then
  binary_layout "$(head -1 "$(release_dir)/RELEASE")"
  sleep 5
  # Exactly one, so an empty pgrep can't pass the loop below (be-3's #1106 review). [automapal-orcie-be-4]
  [ "$(pgrep -fc "$SERVER")" = 1 ] || { echo "FAIL not one server after the upgrade: $(pgrep -fc "$SERVER")"; exit 1; }
  for p in $(pgrep -f "$SERVER"); do [ "$(readlink "/proc/$p/exe")" = "$(release_dir)/orcie" ] || { echo "FAIL server $p runs $(readlink "/proc/$p/exe"), not $(release_dir)/orcie"; exit 1; }; done
  ok "after the upgrade the unit runs the new binary, still with no node/"
fi
env -i PATH=/usr/local/bin:/usr/bin:/bin orcie version >/dev/null || { echo "FAIL orcie no longer runs with a bare PATH after the upgrade (the launcher lost its Node)"; exit 1; }
[ ! -w /opt/orcie ] || sudo -u orcie test ! -w /opt/orcie || { echo "FAIL orcie can write the program folder"; exit 1; }
ok "upgrade works under the hardened unit; the program folder is not writable by orcie"
bare uninstall --server </dev/null; ! systemctl is-enabled --quiet orcie.service 2>/dev/null; [ -d /var/lib/orcie ]
ok "uninstall --server (bare PATH) removed the unit and kept the data"
! pgrep -f "$SERVER" >/dev/null || { echo "FAIL a server is still running after uninstall"; exit 1; }
ok "no server is left running after uninstall"
echo SERVER-E2E-OK
