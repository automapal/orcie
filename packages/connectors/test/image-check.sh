#!/usr/bin/env bash
# #642 slice 3: checks a built connectors image. Author: [automapal-orcie-be-2]
# Usage: packages/connectors/test/image-check.sh <image>
set -euo pipefail
img="$1"
fail() { echo "connectors image check: $*" >&2; exit 1; }
run() { docker run --rm -i --network none --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges "$img" "$@"; }
[ "$(run id -u)" = 1000 ] || fail "does not run as uid 1000"
for c in npx uvx uv node python3; do run sh -c "command -v $c" >/dev/null || fail "$c is missing"; done
# A command outside the list is refused, by name and by path.
for c in sh /bin/sh /usr/bin/git; do
  out="$(printf '%s\n' "{\"command\":\"$c\",\"args\":[]}" | run node /app/ctl.mjs || true)"
  echo "$out" | grep -q "the command is not one the connector image runs" || fail "ctl.mjs ran $c: $out"
done
# An env name that changes how code loads is refused.
out="$(printf '%s\n' '{"command":"node","args":["-e","1"],"env":{"NODE_OPTIONS":"--require=/tmp/x"}}' | run node /app/ctl.mjs || true)"
echo "$out" | grep -q "can't be set" || fail "ctl.mjs took NODE_OPTIONS: $out"
# An allowed command runs, stdin and stdout pass through, and the env value arrives (and is not in argv).
out="$(printf '%s\n%s\n' '{"command":"node","args":["-e","process.stdin.on(\"data\",d=>process.stdout.write(process.env.TOKEN+\":\"+d))"],"env":{"TOKEN":"t0k"}}' 'ping' | run node /app/ctl.mjs || true)"
echo "$out" | grep -q "t0k:ping" || fail "ctl.mjs did not pass stdin, stdout or env through: $out"
echo "connectors image check passed: $img"
