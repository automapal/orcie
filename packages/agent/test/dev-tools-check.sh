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
# #196 (automapal-orcie-be-4): the pinned static ffmpeg, root-owned, and watch-video run against it on a clip made here
# (3 s, picture and sound): 3 frames, the audio track found, the transcript off for want of a speech model.
[ "$(command -v ffmpeg)" = /usr/local/bin/ffmpeg ] || fail "ffmpeg is missing or not the pinned one: $(command -v ffmpeg)"
[ "$(stat -c "%U %a" /usr/local/bin/ffmpeg)" = "root 755" ] || fail "ffmpeg is not root-owned 0755"
ffmpeg -version | grep -q "^ffmpeg version " || fail "ffmpeg does not run"
ffmpeg -nostdin -v error -y -f lavfi -i testsrc=duration=3:size=160x120:rate=5 -f lavfi -i sine=duration=3 -shortest /tmp/clip.mp4 || fail "ffmpeg cannot make a test clip"
wv=$(watch-video /tmp/clip.mp4) || fail "watch-video failed: $wv"
[ "$(ls /tmp/clip.mp4.watch/frames | wc -l | tr -d " ")" = 3 ] || fail "watch-video made $(ls /tmp/clip.mp4.watch/frames | wc -l) frames, not 3"
[ -f /tmp/clip.mp4.watch/audio.wav ] || fail "watch-video found no audio track"
printf "%s\n" "$wv" | grep -q "transcript: off" || fail "watch-video: $wv"
rm -rf /tmp/clip.mp4 /tmp/clip.mp4.watch
# D66 gh wrapper (automapal-orcie-be-4): first on PATH, root-owned, and with no turn running (so no grant) it refuses to run gh.
[ "$(command -v gh)" = /usr/local/bin/gh ] || fail "gh is not the wrapper: $(command -v gh)"
[ "$(stat -c "%U %a" /usr/local/bin/gh)" = "root 755" ] || fail "the gh wrapper is not root-owned 0755"
gh --version | grep -q "^gh version " || fail "gh --version does not run"
set +e
gh issue list -R automapal/orcie 2>/tmp/gh.err; rc=$?
gh auth token 2>/dev/null; rc2=$?
set -e
[ "$rc" = 1 ] && grep -qx "gh: no code-host grant for github.com" /tmp/gh.err || fail "gh without a grant: rc $rc, $(cat /tmp/gh.err)"
[ "$rc2" = 2 ] || fail "gh auth token was not refused (rc $rc2)"
echo "dev tools ok"
'
