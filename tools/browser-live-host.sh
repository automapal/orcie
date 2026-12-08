#!/usr/bin/env bash
# D60: the live browser check on the host's Docker engine, run by hand by the commander for each release (CI's
# docker-in-docker engine drops the orcie-browser AppArmor profile, so it cannot run there). Read-only toward the host:
# it builds a throwaway image, starts one sidecar with the server's flags plus the profile, runs packages/e2e/live, and
# removes everything it made. Prints the attr line and "sandbox on" for the release note.
set -euo pipefail
cd "$(dirname "$0")/.."
name="orcie-live-host-$$" img="orcie-browser:live-host-$$"
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; docker volume rm "$name-sock" >/dev/null 2>&1 || true; docker image rm "$img" >/dev/null 2>&1 || true; }
trap cleanup EXIT
fail() { echo "browser-live (host) FAILED: $*" >&2; exit 1; }
docker build -q -f packages/browser/Dockerfile -t "$img" . >/dev/null || fail "the browser image did not build"
docker volume create "$name-sock" >/dev/null
docker run -d --name "$name" --network none --user 1000:1000 --cap-drop ALL --security-opt no-new-privileges --security-opt apparmor=orcie-browser \
  --security-opt "seccomp=$PWD/packages/browser/seccomp/chromium.json" --read-only --tmpfs /tmp:rw,nosuid,nodev,size=512m --shm-size 1g \
  --mount "type=volume,src=$name-sock,dst=/sock" --mount type=tmpfs,dst=/browser,tmpfs-mode=1777 "$img" >/dev/null \
  || fail "the sidecar did not start (is the orcie-browser profile loaded? docs/design/agent-browser.md)"
attr=$(docker exec "$name" cat /proc/1/attr/current | tr -d '\0\n')
[ "$attr" = "orcie-browser (enforce)" ] || fail "the sidecar runs as '$attr', not orcie-browser (enforce)"
# D69: the sidecar starts held (every browser call refused) until the server says whether a password is held. A turn with no
# password gets `unhold`, the same command the server sends (docker-runtime.ts), so the check has to send it too.
unheld=""
for i in $(seq 30); do unheld=$(echo '{"cmd":"unhold"}' | docker exec -i "$name" node /app/src/ctl.mjs 2>/dev/null) && [[ "$unheld" == *'"held":false'* ]] && break; unheld=""; sleep 2; done
[ -n "$unheld" ] || fail "the sidecar did not accept unhold (D69)"
painted=""
for i in $(seq 30); do painted=$(docker exec -i "$name" node --input-type=module - < packages/browser/test/paint-photo.mjs 2>/dev/null) && break; painted=""; sleep 2; done
[ -n "$painted" ] || fail "Chromium did not draw the photo page"
# Chromium's own sandbox: renderers in a user namespace of their own, and no process started with --no-sandbox. Chromium
# rewrites its process title, so a child's /proc/<pid>/cmdline is one space-separated string: split on NUL or space.
sb=$(docker exec "$name" node -e '
const fs=require("fs");const init=fs.readlinkSync("/proc/1/ns/user");let r=0,own=0,nosb=0;
for(const p of fs.readdirSync("/proc").filter(x=>/^\d+$/.test(x))){let a;try{a=fs.readFileSync("/proc/"+p+"/cmdline","utf8").split(/[\0 ]+/)}catch{continue}
 if(!/chromium$/.test(a[0]||""))continue;if(a.includes("--no-sandbox"))nosb++;
 if(a.includes("--type=renderer")){r++;try{if(fs.readlinkSync("/proc/"+p+"/ns/user")!==init)own++}catch{}}}
process.stdout.write(r>0&&own===r&&nosb===0?"sandbox on ("+r+" renderers in their own user namespace)":"sandbox OFF: renderers="+r+" own-userns="+own+" no-sandbox="+nosb)')
case "$sb" in "sandbox on"*) ;; *) fail "$sb" ;; esac
(ORCIE_LIVE_SIDECAR="$name" tools/e2e.sh -c live/playwright.config.ts --reporter=line 2>&1 | tee /tmp/orcie-live-host.log; test "${PIPESTATUS[0]}" -eq 0) || fail "the live-view check failed"
grep -q "2 passed" /tmp/orcie-live-host.log && ! grep -qE "skipped|failed" /tmp/orcie-live-host.log || fail "the photo check and its probe did not both run and pass"
echo "browser-live (host) passed $(git rev-parse HEAD): $name: $attr; $sb"
