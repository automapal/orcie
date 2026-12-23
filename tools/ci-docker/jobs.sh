#!/usr/bin/env bash
# Inside the runner (tools/local-ci-docker.sh): the five jobs the old GitHub CI workflow ran on real Docker, step for step, with the same
# "must run, never skip" checks. DOCKER_HOST is a throwaway engine of its own (docker-in-docker), never the owner's.
set -euo pipefail
cd /work/src
export TMPDIR=/work/tmp RUNNER_TEMP=/work/tmp
mkdir -p "$TMPDIR"
arch=$(uname -m); case "$arch" in x86_64) carch=x64 ;; aarch64) carch=arm64 ;; *) echo "unsupported architecture $arch" >&2; exit 1 ;; esac
other=$([ "$carch" = x64 ] && echo arm64 || echo x64)
step() { printf '\n==== %s\n' "$*"; }
fail() { echo "docker CI FAILED: $*" >&2; exit 1; }

step "install and build"
npm ci --ignore-scripts --silent
npm run -s build

# B3b (lead's ruling on #64): the real browser sidecar shows a photo-like page and the owner's live view, through the shipped
# page, CSP, WebSocket and RfbClientFilter, raises no CSP violation. Commits from before the check have no spec, and say so.
if [ -f packages/e2e/live/photo.spec.ts ]; then
  step "browser-live (B3b: live view of a photo-like page, no CSP violation)"
  docker build -q -f packages/browser/Dockerfile -t orcie-browser:ci . >/dev/null || fail "the browser image did not build"
  # One sidecar with the server's own hardening flags (docker-runtime.ts) and no network at all: the page draws its own picture.
  # It runs under the orcie-browser AppArmor profile (D58(a)). D60: an engine can drop that flag without a word (this job's
  # docker-in-docker engine starts the sidecar `unconfined`), so the profile is read inside the sidecar first
  # (tools/ci-docker/live-attr.sh): exactly `unconfined` makes the step a named unavailable one (live check on the host, by
  # hand, per release: tools/browser-live-host.sh); any other value but `orcie-browser (enforce)` is red, and so is any
  # failure once the profile is in force.
  # shellcheck source=live-attr.sh
  . tools/ci-docker/live-attr.sh
  sidecar() { # sidecar <name> [extra docker run args...]
    local name="$1"; shift
    local flags=(--network none --user 1000:1000 --cap-drop ALL --security-opt no-new-privileges --security-opt apparmor=orcie-browser
      --security-opt "seccomp=$PWD/packages/browser/seccomp/chromium.json" --read-only)
    # The label the engine gives a container with these flags, from a one-shot `cat` in the image's place; then the real
    # sidecar, always, and what it did (live_sidecar_verdict in live-attr.sh holds the rule, D60 as amended after #106).
    local probe attr state="" i
    probe=$(live_attr_clean "$(docker run --rm "${flags[@]}" --entrypoint cat orcie-browser:ci /proc/self/attr/current 2>/dev/null)") || probe=""
    docker volume create "$name-sock" >/dev/null
    docker run -d --name "$name" "${flags[@]}" --tmpfs /tmp:rw,nosuid,nodev,size=512m --shm-size 1g \
      --mount "type=volume,src=$name-sock,dst=/sock" --mount type=tmpfs,dst=/browser,tmpfs-mode=1777 "$@" orcie-browser:ci >/dev/null \
      || fail "the browser sidecar $name did not start (is the orcie-browser AppArmor profile loaded on the Docker host? see docs/design/agent-browser.md)"
    if [ "$(live_attr_verdict "$probe")" = host ]; then
      # The engine dropped the flag: the image must refuse on its own. Wait for it to exit and take State.ExitCode.
      for i in $(seq 30); do
        [ "$(docker inspect -f '{{.State.Running}}' "$name" 2>/dev/null)" = false ] && { state="exited $(docker inspect -f '{{.State.ExitCode}}' "$name")"; break; }
        sleep 1
      done
    else
      # Under the profile it must stay up and read enforce itself; an exit is taken from State.ExitCode, never from logs.
      for i in $(seq 10); do
        if [ "$(docker inspect -f '{{.State.Running}}' "$name" 2>/dev/null)" = false ]; then state="exited $(docker inspect -f '{{.State.ExitCode}}' "$name")"; break; fi
        attr=$(live_attr_clean "$(docker exec "$name" cat /proc/1/attr/current 2>/dev/null)") || attr=""
        if [ -n "$attr" ] && [ "$(docker inspect -f '{{.State.Running}}' "$name" 2>/dev/null)" = true ]; then state="running $attr"; break; fi
        sleep 1
      done
    fi
    case "$(live_sidecar_verdict "$probe" "$state")" in
      run) attr="${state#running }" ;;
      host)
        echo "$name: engine label unconfined, sidecar exited 78 (the image's own profile check)"
        echo "browser-live: sidecar is unconfined, not orcie-browser; run on the host per D60" # local-ci-docker.sh matches this line exactly
        docker rm -f "$name" >/dev/null; docker volume rm "$name-sock" >/dev/null
        return 2 ;;
      *) fail "the browser sidecar $name: engine label '${probe:-<empty>}', sidecar '${state:-<no result>}'; neither orcie-browser (enforce) and running, nor unconfined and exit 78 (D60)" ;;
    esac
    echo "$name: $attr"
    # x11vnc on its own, before anything needs Chromium: running and listening on the sidecar's Unix socket (#71: a flag it
    # didn't know made it exit, and nothing noticed).
    local up=""
    for i in $(seq 20); do
      up=$(docker exec "$name" node -e 'const fs=require("fs");const x=fs.readdirSync("/proc").filter(p=>/^\d+$/.test(p)).some(p=>{try{return fs.readFileSync("/proc/"+p+"/cmdline","utf8").startsWith("x11vnc\0")}catch{return false}});process.stdout.write(x&&fs.statSync("/tmp/orcie-vnc.sock").isSocket()?"up":"")' 2>/dev/null) && [ "$up" = up ] && break
      up=""; sleep 1
    done
    [ "$up" = up ] || fail "x11vnc is not running and listening in $name"
    sleep 3
    up=$(docker exec "$name" node -e 'const fs=require("fs");process.stdout.write(fs.statSync("/tmp/orcie-vnc.sock").isSocket()?"up":"")' 2>/dev/null) || true
    [ "$up" = up ] || fail "x11vnc in $name exited after starting"
    # D69: the sidecar starts held and refuses every browser call until the server sends hold or unhold; send unhold as the
    # server does for a turn with no password (docker-runtime.ts), or the photo page can never draw.
    local unheld=""
    for i in $(seq 30); do
      unheld=$(echo '{"cmd":"unhold"}' | docker exec -i "$name" node /app/src/ctl.mjs 2>/dev/null) && [[ "$unheld" == *'"held":false'* ]] && break
      unheld=""; sleep 2
    done
    [ -n "$unheld" ] || fail "the sidecar in $name did not accept unhold (D69)"
    local painted=""
    for i in $(seq 30); do
      painted=$(docker exec -i "$name" node --input-type=module - < packages/browser/test/paint-photo.mjs 2>/tmp/paint.err) && break
      painted=""; sleep 2
    done
    if [ -z "$painted" ]; then
      cut -c1-600 /tmp/paint.err >&2
      # Why Chromium isn't up: its processes, and one start by hand with its errors (the supervisor discards them).
      docker exec "$name" node -e 'const fs=require("fs");for(const p of fs.readdirSync("/proc").filter(x=>/^\d+$/.test(x))){try{console.log(p,fs.readFileSync("/proc/"+p+"/cmdline","utf8").split("\0").join(" ").slice(0,160))}catch{}}' >&2 || true
      echo "-- x11vnc started by hand, without -quiet:" >&2
      docker exec "$name" timeout 8 x11vnc -display :99 -once -nopw -rfbport 0 -rfbportv6 -1 -noipv6 -unixsock /tmp/diag-vnc.sock -nojpeg 2>&1 | grep -iE "usage|unrecognized|nojpeg|listening|exit|deleting|error|Unix socket|PORT" | head -12 >&2 || true
      echo "-- x11vnc's own help on jpeg and ipv6:" >&2
      docker exec "$name" sh -c 'x11vnc -opts 2>&1 | grep -iE "jpeg|ipv6|unixsock" | head -10' >&2 || true
      echo "-- x11vnc without -nojpeg:" >&2
      docker exec "$name" timeout 6 x11vnc -display :99 -once -nopw -rfbport 0 -rfbportv6 -1 -noipv6 -unixsock /tmp/diag-vnc2.sock 2>&1 | grep -iE "usage|unrecognized|nojpeg|listening|exit|deleting|error|Unix socket|PORT" | head -12 >&2 || true
      echo "-- chromium started by hand:" >&2
      docker exec -e DISPLAY=:99 "$name" timeout 20 chromium --no-first-run --user-data-dir=/tmp/diag --headless=new --dump-dom about:blank 2>&1 | tail -25 >&2 || true
      fail "could not draw the photo page in $name"
    fi
    echo "$name: $painted"
    # D77: password saving and autofill are off by managed policy in the image, so a filled value can't come back on a reload.
    local pol
    pol=$(docker exec "$name" node -e 'const p=JSON.parse(require("fs").readFileSync("/etc/chromium/policies/managed/orcie.json","utf8"));process.stdout.write(p.PasswordManagerEnabled===false&&p.AutofillAddressEnabled===false&&p.AutofillCreditCardEnabled===false?"off":"on")' 2>/dev/null) || pol=""
    [ "$pol" = off ] || fail "Chromium's password saving or autofill is not turned off by managed policy in $name"
    echo "$name: password saving and autofill off (managed policy)"
  }
  rc=0; sidecar orcie-live-browser || rc=$?
  if [ "$rc" = 2 ]; then
    : # D60: named unavailable, the pass line says "browser-live: host only"
  elif [ "$rc" != 0 ]; then
    fail "the browser sidecar did not come up"
  else
  (cd packages/e2e && npx playwright install --with-deps chromium >/dev/null 2>&1) || fail "Playwright's Chromium did not install"
  (ORCIE_LIVE_SIDECAR=orcie-live-browser tools/e2e.sh -c live/playwright.config.ts --reporter=list 2>&1 | tee /tmp/live.log; test "${PIPESTATUS[0]}" -eq 0) || fail "the live-view photo check failed"
  grep -q "2 passed" /tmp/live.log && ! grep -qE "skipped|failed" /tmp/live.log || fail "the live-view photo check and its probe did not both run and pass"
  docker rm -f orcie-live-browser >/dev/null; docker volume rm orcie-live-browser-sock >/dev/null
  fi
else
  step "browser-live: not in this commit (packages/e2e/live/photo.spec.ts is missing)"
fi

step "hook-test (D39, pinned CLI, fake API)"
node --test --test-reporter=tap packages/agent/hook-ci/run.mjs 2>&1 | tee /tmp/hook.log || true
# The exact count (QA), so a deleted or renamed case fails here too. Adding a case means changing this number.
grep -q "^# pass 9$" /tmp/hook.log || fail "expected exactly 9 passing hook cases"
grep -q "^# fail 0$" /tmp/hook.log || fail "hook cases failed"

step "codex-gate (P1: pinned Codex CLI, offline Responses mock)"
. tools/versions.env
bin=$(tools/fetch-codex.sh "$carch" "$RUNNER_TEMP/codex")
tools/fetch-codex.sh "$other" "$RUNNER_TEMP/codex-$other" >/dev/null   # the other architecture's pin is checked too
"$bin" --version | grep -qx "codex-cli ${CODEX_VERSION}" || fail "unexpected Codex version"
export CODEX_BIN="$bin"
(cd packages/agent && CODEX_REQUIRED=1 npx vitest run test/codex-mock --reporter=verbose 2>&1 | tee /tmp/codex-gate.log; test "${PIPESTATUS[0]}" -eq 0) || fail "Codex entry cases failed"
grep -qiE "skipped|todo" /tmp/codex-gate.log && fail "a Codex gate case was skipped"
(cd packages/agent && CODEX_STRACE="$(command -v strace)" npx vitest run test/codex.test.ts --reporter=verbose 2>&1 | sed 's/\x1b\[[0-9;]*m//g' | tee /tmp/codex-runner.log; test "${PIPESTATUS[0]}" -eq 0) || fail "Codex runner cases failed"
grep -q "with the real Codex CLI against the mock" /tmp/codex-runner.log || fail "the real-CLI case did not run"
grep -q "✓.*connects nowhere but loopback" /tmp/codex-runner.log || fail "the outbound-connection case did not run and pass"
grep -q "✓.*memories are off" /tmp/codex-runner.log || fail "the memories case did not run and pass"
grep -qiE "skipped" /tmp/codex-runner.log && fail "a Codex runner case was skipped"
gcc -O2 -Wall -Wextra -Werror -o "$RUNNER_TEMP/exec-reaper" packages/agent/reaper/reaper.c
(cd packages/agent && EXEC_REAPER="$RUNNER_TEMP/exec-reaper" npx vitest run test/exec.test.ts --reporter=verbose 2>&1 | tee /tmp/exec-reaper.log; test "${PIPESTATUS[0]}" -eq 0) || fail "exec-reaper cases failed"
grep -qiE "skipped|todo" /tmp/exec-reaper.log && fail "an exec-reaper case was skipped"
out=$(docker run --rm --user 1000:1000 --cap-drop ALL --security-opt no-new-privileges --read-only \
  alpine:3.20@sha256:d9e853e87e55526f6b2917df91a2115c36dd7c696a35be12163d44e6e2a4b6bc unshare -U true 2>&1) \
  && fail "user namespaces are now allowed in the hardened container: re-check Codex's sandbox (row P)"
echo "$out" | grep -q "Operation not permitted" || fail "unshare failed for another reason: $out"
npm run -s build
sudo tools/install-codex-requirements.sh "$PWD/packages/agent/dist"
(cd packages/agent && CODEX_SYSTEM_HOOK=1 npx vitest run test/codex-system-hook.test.ts --reporter=verbose 2>&1 | tee /tmp/codex-syshook.raw; test "${PIPESTATUS[0]}" -eq 0) || fail "system-hook cases failed"
sed 's/\x1b\[[0-9;]*m//g' /tmp/codex-syshook.raw > /tmp/codex-syshook.log
grep -qE "Tests +3 passed" /tmp/codex-syshook.log || fail "expected exactly 3 passing system-hook cases"
grep -qiE "skipped" /tmp/codex-syshook.log && fail "a system-hook case was skipped"

step "codex-image (builds; uid 1000 can't change the hook, its script, Codex or PATH)"
docker build -q -f packages/agent/Dockerfile.codex -t orcie-agent-codex:ci . >/dev/null
packages/agent/test/codex-image-check.sh orcie-agent-codex:ci
packages/agent/test/dev-tools-check.sh orcie-agent-codex:ci

step "gemini-image (D103: builds; uid 1000 can't change the hook, its script, Gemini or PATH; the real CLI runs a turn against a mock API)"
docker build -q -f packages/agent/Dockerfile.gemini -t orcie-agent-gemini:ci . >/dev/null
packages/agent/test/gemini-image-check.sh orcie-agent-gemini:ci
packages/agent/test/dev-tools-check.sh orcie-agent-gemini:ci

step "claude-image (builds; the developer tools run as uid 1000)"
# The same Dockerfile and files as the hook test's base image: when tools/local-ci-docker.sh loaded that one for this commit's
# key (#3846), it is this image, so it's tagged instead of rebuilt from cold.
if [ -n "${ORCIE_HOOKCI_BASE_KEY:-}" ] && [ "$(docker image inspect --format '{{index .Config.Labels "orcie.local-ci.key"}}' orcie-agent:hookci-base 2>/dev/null)" = "$ORCIE_HOOKCI_BASE_KEY" ]; then
  docker tag orcie-agent:hookci-base orcie-agent-claude:ci
else
  docker build -q -f packages/agent/Dockerfile -t orcie-agent-claude:ci . >/dev/null
fi
packages/agent/test/dev-tools-check.sh orcie-agent-claude:ci

step "connectors-image (#642 slice 3: builds; runs as uid 1000; ctl.mjs runs only its allowed commands)"
docker build -q -f packages/connectors/Dockerfile -t orcie-connectors:ci . >/dev/null
packages/connectors/test/image-check.sh orcie-connectors:ci

step "release-package"
scripts/package-release.sh 0.0.0-ci "$RUNNER_TEMP/pkg"
tools/check-release-package.sh "$RUNNER_TEMP/pkg"

echo "JOBS PASSED ($carch)"
