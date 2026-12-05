#!/bin/sh
# Checks a built Codex agent image (row P). Run from the host: packages/agent/test/codex-image-check.sh <image>
# The image's own user (uid 1000) must be unable to change what decides its tool calls: the hook config, the hook script,
# the MCP server, the Codex binary, or anything on PATH (QA on PR #15). Extend with further cases as needed.
set -eu
img="${1:?image}"
# The production hardening (docker-runtime.ts), so the checks test the container that ships (qa-security on PR #16).
docker run --rm --init --network none --read-only --cap-drop ALL --security-opt no-new-privileges --user 1000:1000 \
  --pids-limit 256 --tmpfs /tmp:rw,nosuid,nodev,size=256m --tmpfs /data:rw,nosuid,nodev,uid=1000,gid=1000,mode=0755 \
  -e AGENT_TOKEN=0123456789abcdef0123 "$img" sh -eu -c '
fail() { echo "FAIL: $*" >&2; exit 1; }
[ "$(id -u)" = 1000 ] || fail "runs as $(id -u), not 1000"
codex --version | grep -q "^codex-cli " || fail "codex missing"
[ "$(stat -c "%U:%G %a" /etc/codex/requirements.toml)" = "root:root 644" ] || fail "requirements.toml is not root:root 0644"
grep -q "^command = \"node /app/dist/pretool-hook.js || exit 2\"$" /etc/codex/requirements.toml || fail "hook command"
for p in /etc/codex /etc/codex/requirements.toml /app /app/dist /app/dist/pretool-hook.js /app/dist/mcp.js /app/dist/main-codex.js /app/bin/exec-reaper /usr/local/bin/codex; do
  [ "$(stat -c %U "$p")" = root ] || fail "$p is not root-owned"
  [ -w "$p" ] && fail "$p is writable by uid 1000"
done
# Every PATH entry (resolved) is root-owned and not writable by uid 1000, so the hook'"'"'s node can'"'"'t be swapped.
for d in $(echo "$PATH" | tr : " "); do
  [ -e "$d" ] || continue
  [ "$(stat -L -c %U "$d")" = root ] || fail "PATH entry $d is not root-owned"
  [ -w "$d" ] && fail "PATH entry $d is writable by uid 1000"
done
[ "$(command -v node)" = /usr/local/bin/node ] || fail "node resolves to $(command -v node)"
touch /etc/codex/hooks.json 2>/dev/null && fail "/etc/codex is writable"
# Only the one enforced layer: no second hook source a later Dockerfile edit could add quietly (qa-security on PR #16).
for f in config.toml managed_config.toml hooks.json; do [ -e "/etc/codex/$f" ] && fail "/etc/codex/$f exists"; done
[ "$(ls -A /etc/codex)" = requirements.toml ] || fail "/etc/codex holds more than requirements.toml: $(ls -A /etc/codex)"
# The service starts with the Codex runner and answers.
node dist/main-codex.js >/tmp/svc.log 2>&1 &
i=0; until node -e "fetch(\"http://127.0.0.1:7000/health\").then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" 2>/dev/null; do i=$((i+1)); [ $i -lt 50 ] || fail "service did not start: $(cat /tmp/svc.log)"; sleep 0.1; done
grep -q "agent service (codex)" /tmp/svc.log || fail "not the Codex entry point"
[ "$(stat -c %a /data/.codex)" = 700 ] || fail "/data/.codex is not 0700"
echo "codex image checks passed"
'
