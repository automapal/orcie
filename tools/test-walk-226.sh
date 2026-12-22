#!/usr/bin/env bash
# Tests for scripts/walk-226-macos.sh (#226) [automapal-orcie-fe-2], run by tools/local-ci.sh. The macOS commands it calls
# (sw_vers, brew, orcie, colima, docker, script, screencapture, open) are stubs on PATH; each case runs the walk on a fresh
# fake HOME, with the person's answers on stdin, and checks the record lines and that no saved file holds the sign-in token.
set -uo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"; walk="$here/scripts/walk-226-macos.sh"
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
fails=0
TOKEN="s3cretOneTimeToken42"
# Only node itself, linked into a folder of its own: node's real folder (Homebrew's /opt/homebrew/bin or /usr/local/bin on
# a Mac) also holds the real orcie, colima and docker, which would shadow the stubs and fail step 1. [automapal-orcie-fe-2]
node_bin="$(command -v node)" || { echo "walk-226 test FAILED: node is not on PATH"; exit 1; }
mkdir -p "$t/nodebin"; ln -s "$node_bin" "$t/nodebin/node"

stubs() { # writes the stub commands into $t/bin; brew install puts orcie on PATH, like the cask does
  rm -rf "$t/bin" "$t/fakehome" "$t/out" "$t/brewroot" "$t/opened"; mkdir -p "$t/bin" "$t/fakehome" "$t/brewbin"
  cat > "$t/bin/sw_vers" <<'EOF'
#!/bin/sh
[ "${1:-}" = -productVersion ] && { echo "${STUB_MACOS:-14.5}"; exit 0; }
printf 'ProductName:\tmacOS\nProductVersion:\t%s\n' "${STUB_MACOS:-14.5}"
EOF
  cat > "$t/bin/uname" <<'EOF'
#!/bin/sh
[ "${1:-}" = -m ] && { echo x86_64; exit 0; }
echo Darwin
EOF
  cat > "$t/bin/brew" <<EOF
#!/bin/sh
case "\$1" in
  --version) echo "Homebrew 4.4.0" ;;
  --prefix) echo "$t/brewroot" ;;
  install) echo "==> Installing Cask orcie"; mkdir -p "$t/brewroot/bin"; cp "$t/brewbin/orcie" "$t/brewroot/bin/orcie"; echo "orcie was successfully installed!" ;;
  list)
    if [ "\$2" = --cask ]; then [ -x "$t/brewroot/bin/orcie" ] && echo "orcie 0.9.1" || exit 1
    else shift 2; for p in "\$@"; do [ -x "$t/brewroot/bin/orcie" ] || exit 1; echo "\$p 1.0"; done; fi ;;
esac
EOF
  cat > "$t/brewbin/orcie" <<EOF
#!/bin/sh
data="\$HOME/Library/Application Support/automapal-orcie/default"
case "\$1" in
  setup)
    mkdir -p "\$data"
    echo "Setup: this checks your machine, builds the agent image and starts Orcie."
    echo "Nothing is installed with sudo and nothing is deleted."
    echo "  ok  Node 22"
    \${STUB_SETUP_EXTRA:+echo "\$STUB_SETUP_EXTRA"}
    echo "Orcie uses 4 CPUs, 8 GB memory and 60 GB disk; change it any time in Settings → Docker VM."
    echo "Starting Orcie's engine…"
    echo "Building (this can take a few minutes the first time)..."
    echo "#4 [internal] load build context"
    echo "Orcie is running: http://127.0.0.1:8088"
    echo "Sign in with this one-time link (works once, within 10 minutes, on this machine only):"
    echo "http://127.0.0.1:8088/api/local-signin?token=$TOKEN"
    echo "Later: \\\`orcie status\\\`, \\\`orcie down\\\`."
    echo "Next: sign in to an AI provider on the page (Settings → AI providers)."
    [ -n "\${STUB_DROP_AUTHS:-}" ] && echo '{"currentContext":"colima-orcie"}' > "\$HOME/.docker/config.json"
    exit 0 ;;
  status)
    echo "Data:      \$data"; echo "Stack:     running (pid 42)"; echo "Address:   http://127.0.0.1:8088"
    echo "Mode:      real agents in containers"; echo "Release:   0.9.1 (abc123)"
    # a provider is signed in only on the page, after the sign-in link was opened
    if [ -e "$t/opened" ] && [ -n "\${STUB_PROVIDERS:-}" ]; then echo "Providers: \$STUB_PROVIDERS"; else echo "Providers: none signed in"; fi ;;
  doctor) echo "doctor ok" ;;
  logs) echo "log line token=$TOKEN" ;;
esac
EOF
  cat > "$t/bin/colima" <<'EOF'
#!/bin/sh
echo "{\"name\":\"orcie\",\"status\":\"Running\",\"cpus\":${STUB_CPUS:-4},\"memory\":8589934592,\"disk\":64424509440}"
EOF
  cat > "$t/bin/docker" <<'EOF'
#!/bin/sh
case "$1 $2" in
  "context show") echo colima-orcie ;;
  "context ls") echo "colima-orcie *  unix:///x" ;;
  "ps ") echo "CONTAINER ID" ;;
esac
exit 0
EOF
  # BSD script: script -q <file> <command...>
  cat > "$t/bin/script" <<'EOF'
#!/bin/sh
shift; f="$1"; shift; "$@" > "$f" 2>&1; rc=$?; cat "$f"; exit $rc
EOF
  printf '#!/bin/sh\nfor a; do f="$a"; done; echo png > "$f"\n' > "$t/bin/screencapture"
  printf '#!/bin/sh\necho "$1" > "%s/opened"\n' "$t" > "$t/bin/open"
  printf '#!/bin/sh\nexit 7\n' > "$t/bin/curl"
  chmod +x "$t/bin/"* "$t/brewbin/orcie"
}
run() { # run <answers> <walk args...>: runs the walk; leaves its exit code in $rc and its output in $t/log
  local answers="$1"; shift
  printf '%b' "$answers" | env -i HOME="$t/fakehome" PATH="$t/bin:$t/brewroot/bin:$t/nodebin:/usr/bin:/bin" TMPDIR="$t" \
    STUB_SETUP_EXTRA="${STUB_SETUP_EXTRA:-}" STUB_CPUS="${STUB_CPUS:-}" STUB_DROP_AUTHS="${STUB_DROP_AUTHS:-}" \
    STUB_PROVIDERS="${STUB_PROVIDERS:-}" STUB_MACOS="${STUB_MACOS:-}" bash "$walk" --out "$t/out" "$@" > "$t/log" 2>&1
  rc=$?
}
has() { grep -qF -- "$2" "$t/out/226-results.txt" || { echo "walk-226 test FAILED: $1 (no \"$2\" in the record)"; sed 's/^/    /' "$t/out/226-results.txt"; fails=1; }; }
code() { [ "$rc" = "$2" ] || { echo "walk-226 test FAILED: $1 (exit $rc, want $2)"; tail -n 20 "$t/log" | sed 's/^/    /'; fails=1; }; }
no_token() { ! grep -rqF "$TOKEN" "$t/out" || { echo "walk-226 test FAILED: $1 (a saved file holds the sign-in token)"; fails=1; }; }

# A clean run of the terminal steps: all pass, nothing holds the token.
stubs; run 'Tester\n' --terminal-only
code "clean terminal run" 0
has "clean step 1" "226 step 1 pass: macOS 14.5 x86_64"
has "clean step 2" "226 step 2 pass: cask orcie 0.9.1 at $t/brewroot/bin/orcie"
has "clean step 3" "226 step 3 pass: setup asked nothing, no sudo, running at http://127.0.0.1:8088 with a one-time link, VM 4 8 60 matches Colima"
no_token "clean terminal run"
grep -qF "token=****" "$t/out/226-s03-setup.txt" || { echo "walk-226 test FAILED: the setup capture has no masked link"; fails=1; }

# The whole walk: the person's answers on stdin; screenshots are named as the doc asks; the link is opened, not saved.
stubs; mkdir -p "$t/fakehome/.docker"; echo '{"auths":{"x":{}},"credsStore":"osxkeychain"}' > "$t/fakehome/.docker/config.json"
STUB_PROVIDERS=claude run 'Tester\n\n\n\n\npass\nlanded on Welcome to Orcie, 0 of 7\n\n\n\n\npass\nSigned in to Claude.\n\n\n\n\npass\nAda hired\n\n\n\npass\nAda answered in 20 s\n\n\n\nskip\n'
code "full walk" 0
for n in 4 5 6 7; do has "full walk step $n" "226 step $n pass:"; done
has "full walk step 8 is the person's verdict" "226 step 8 skip: no note"
has "full walk summary" "226 summary: cask orcie 0.9.1, macOS 14.5 x86_64, run by Tester"
for f in 226-s04-home-1280.png 226-s04-home-390.png 226-s05-home-provider-done-1280.png 226-s06-hire-plan-1280.png 226-s08-checklist-390.png; do
  [ -s "$t/out/$f" ] || { echo "walk-226 test FAILED: no screenshot $f"; fails=1; }
done
grep -qF "token=$TOKEN" "$t/opened" || { echo "walk-226 test FAILED: the sign-in link was not opened"; fails=1; }
no_token "full walk"

# Setup asks a question: step 3 fails.
stubs; STUB_SETUP_EXTRA="Use Docker Desktop instead? [Y/n]" run 'Tester\n' --terminal-only
code "setup asks a question" 1; has "setup asks a question" "226 step 3 fail: setup asked a question"

# "context" in Orcie's own lines fails; the same word in Docker's build output (the stub's "load build context") does not.
stubs; STUB_SETUP_EXTRA="Switching the Docker context to colima-orcie" run 'Tester\n' --terminal-only
code "forbidden word" 1; has "forbidden word" 'setup says "context": Switching the Docker context'

# The sizing line must match the Colima profile.
stubs; STUB_CPUS=2 run 'Tester\n' --terminal-only
code "sizing mismatch" 1; has "sizing mismatch" "sizing line says 4 8 60 (CPUs, GB memory, GB disk) but Colima \"orcie\" is 2 8 60"

# Setup must keep the other keys of ~/.docker/config.json.
stubs; mkdir -p "$t/fakehome/.docker"; echo '{"auths":{},"credsStore":"osxkeychain"}' > "$t/fakehome/.docker/config.json"
STUB_DROP_AUTHS=1 run 'Tester\n' --terminal-only
code "docker config key lost" 1; has "docker config key lost" 'config.json lost its "auths" key'

# A used account: the walk stops unless the person says to go on.
stubs; mkdir -p "$t/fakehome/Library/Application Support/automapal-orcie"; run 'Tester\n\n' --terminal-only
code "not clean" 1; has "not clean" "226 step 1 fail: the Orcie data folder already exists"
[ ! -e "$t/out/226-s02-install.txt" ] || { echo "walk-226 test FAILED: the walk went on after a not-clean step 1"; fails=1; }

# Older macOS fails step 1.
stubs; STUB_MACOS=12.7 run 'Tester\ny\n' --terminal-only
code "old macOS, go on" 1; has "old macOS" "226 step 1 fail: macOS 12.7 is older than 13"; has "old macOS, go on" "226 step 3 pass:"

[ "$fails" = 0 ] && echo "walk-226 tests passed"
exit "$fails"
