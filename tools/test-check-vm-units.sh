#!/usr/bin/env bash
# Tests tools/check-vm-units.mjs: the real units pass, and each rule fails when its line is removed or wrong.
set -euo pipefail
cd "$(dirname "$0")/.."
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
fail() { echo "test-check-vm-units: FAIL: $1" >&2; exit 1; }
node tools/check-vm-units.mjs >/dev/null || fail "the real units do not pass"
# mutate <unit> <sed expression> <what>: the check must refuse the changed unit.
mutate() {
  rm -rf "$t/u"; cp -R deploy/vm "$t/u"
  sed -i.bak "$2" "$t/u/$1"; rm -f "$t/u/$1.bak"
  cmp -s "deploy/vm/$1" "$t/u/$1" && fail "mutation did not change $1 ($3)"
  node tools/check-vm-units.mjs "$t/u" >/dev/null 2>&1 && fail "$3 was accepted"
  true
}
mutate orcie-relay.service '/^User=/d' "relay without User="
mutate orcie-cloud.service 's/^User=orcie-cloud/User=root/' "cloud as root"
mutate orcie-cloud.service 's/^User=orcie-cloud/User=orcie-relay/;s/^Group=orcie-cloud/Group=orcie-relay/' "both units as one user"
mutate orcie-cloud.service 's/^Group=orcie-cloud/Group=orcie-relay/' "cloud in the relay's group"
for k in NoNewPrivileges ProtectSystem ProtectHome PrivateTmp; do
  mutate orcie-cloud.service "/^$k=/d" "cloud without $k"
  mutate orcie-relay.service "/^$k=/d" "relay without $k"
done
mutate orcie-relay.service 's/^ProtectSystem=strict/ProtectSystem=full/' "ProtectSystem=full"
mutate orcie-relay.service '/^AmbientCapabilities=/d' "relay without the 443 capability"
mutate orcie-relay.service 's/^CapabilityBoundingSet=CAP_NET_BIND_SERVICE/CapabilityBoundingSet=CAP_NET_BIND_SERVICE CAP_SYS_ADMIN/' "an extra relay capability"
mutate orcie-cloud.service 's/^AmbientCapabilities=$/AmbientCapabilities=CAP_NET_BIND_SERVICE/' "a capability for the cloud"
mutate orcie-cloud.service 's|^ReadWritePaths=/var/lib/orcie-cloud|ReadWritePaths=/var/lib/orcie-cloud /var/lib/orcie-relay|' "the cloud writing the relay's folder"
mutate orcie-relay.service 's|^ExecStart=|ExecStart=+|' "ExecStart=+ (full privileges)"
echo "check-vm-units tests passed"
