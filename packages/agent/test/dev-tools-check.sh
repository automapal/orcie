#!/bin/sh
# #217 Chromium library checks added by automapal-orcie-be-3.
# Checks that a built agent image (Claude or Codex) has the developer tools an agent works with, run as the agent's own user
# in the hardened container: git, gh, curl, unzip, jq, protoc, make, gcc, python3 (lead, after the owner's "why can it not be
# a developer?" on 0.0.86). Run from the host: packages/agent/test/dev-tools-check.sh <image>
set -eu
img="${1:?image}"
docker run --rm --init --network none --read-only --cap-drop ALL --security-opt no-new-privileges --user 1000:1000 \
  --tmpfs /tmp:rw,nosuid,nodev,size=64m --entrypoint sh "$img" -eu -c '
fail() { echo "FAIL: $*" >&2; exit 1; }
for t in git gh curl unzip jq protoc make gcc python3; do command -v "$t" >/dev/null || fail "$t is missing"; done
for lib in libasound.so.2 libatk-bridge-2.0.so.0 libatk-1.0.so.0 libatspi.so.0 libcairo.so.2 libcups.so.2 libdbus-1.so.3 libdrm.so.2 libgbm.so.1 libglib-2.0.so.0 libnspr4.so libnss3.so libpango-1.0.so.0 libX11.so.6 libxcb.so.1 libXcomposite.so.1 libXdamage.so.1 libXext.so.6 libXfixes.so.3 libxkbcommon.so.0 libXrandr.so.2; do
  ldconfig -p | grep -Fq "$lib " || fail "Chromium library $lib is missing"
done
protoc --version | grep -q "^libprotoc " || fail "protoc does not run"
[ -f /usr/local/include/google/protobuf/timestamp.proto ] || fail "protoc well-known types are missing"
echo "{\"a\":1}" | jq -e ".a == 1" >/dev/null || fail "jq does not run"
echo "dev tools ok"
'
