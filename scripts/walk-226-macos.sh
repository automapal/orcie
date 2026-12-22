#!/bin/bash
# #226 fresh-macOS-user acceptance walk helper [automapal-orcie-fe-2].
#
# Runs docs/walks/226-fresh-mac.md on a brand-new macOS user that has only Homebrew. Steps 1-3 (Terminal) are checked by
# this script; steps 4-8 (the web page) are walked by the person running it, with this script prompting for each step,
# taking the screenshots with the right names, and writing the record lines. It also covers the terminal checks of
# docs/qa/installer-acceptance.md (1, 4, 5, 6, 9, 11, 15).
#
#   bash walk-226-macos.sh [--out DIR] [--terminal-only]
#
# It must run before Node exists (Homebrew's macOS bash 3.2 and BSD tools only); after step 2 it uses the node that the
# cask brought, only to read JSON. Output goes to DIR (default ~/Desktop/orcie-226-<date>): 226-results.txt with one
# `226 step N pass|fail|skip: ...` line per step plus a summary line, and the captures named 226-s<step>-<what>.txt|png.
# Every saved capture is masked: the one-time sign-in token, provider tokens and codes are never written to a file.
# Nothing is posted anywhere; step 9 (posting the record) stays with the person who ran it.
set -u

OUT="" TERMINAL_ONLY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --out) OUT="${2:-}"; shift 2 ;;
    --terminal-only) TERMINAL_ONLY=1; shift ;;
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1 (see --help)"; exit 2 ;;
  esac
done
[ -n "$OUT" ] || OUT="$HOME/Desktop/orcie-226-$(date +%Y%m%d-%H%M)"
mkdir -p "$OUT" || { echo "Cannot make $OUT"; exit 2; }
RESULTS="$OUT/226-results.txt"
DATA_DIR="$HOME/Library/Application Support/automapal-orcie"
ADDRESS="http://127.0.0.1:8088"
FAILS=0
SIGNIN_LINK=""
T_INSTALL="" T_SETUP="" MACOS="" ARCH="" CASK_VERSION=""

say() { printf '%s\n' "$*"; }
# Masks secrets in a capture: the sign-in token, Claude tokens, API keys and anything after "code"/"token" labels.
mask() {
  sed -E \
    -e 's/(token=)[^[:space:]&"'"'"']+/\1****/g' \
    -e 's/sk-ant-[A-Za-z0-9_-]+/sk-ant-****/g' \
    -e 's/sk-[A-Za-z0-9_-]{16,}/sk-****/g' \
    -e 's/(AIza)[A-Za-z0-9_-]{20,}/\1****/g'
}
record() { # record <step> <pass|fail|skip> <what appeared>
  local line="226 step $1 $2: $3"
  printf '%s\n' "$line" | mask >> "$RESULTS"
  printf '\n  %s\n\n' "$line" | mask
  [ "$2" = fail ] && FAILS=$((FAILS + 1))
  return 0
}
ask() { # ask <prompt> -> REPLY (reads the person's answer from the terminal)
  printf '%s ' "$1"
  REPLY=""
  IFS= read -r REPLY || REPLY=""
}
# Collects the failure captures the doc asks for (orcie status, doctor, logs -n 60), masked.
on_fail_capture() { # on_fail_capture <step tag>
  command -v orcie >/dev/null 2>&1 || return 0
  { echo "\$ orcie status"; orcie status 2>&1
    echo; echo "\$ orcie doctor"; orcie doctor 2>&1
    echo; echo "\$ orcie logs -n 60"; orcie logs -n 60 2>&1; } | mask > "$OUT/226-$1-failure.txt"
  say "  Saved orcie status, doctor and logs to 226-$1-failure.txt."
}

say "#226 fresh-macOS walk. Results go to $OUT"
say "Never paste the sign-in link's token, a provider token or code, an API key or a 2FA code anywhere."
ask "Your name for the record (who ran this):"; WHO="${REPLY:-unknown}"
: > "$RESULTS"
say "# #226 walk record, $(date '+%Y-%m-%d %H:%M %Z'), run by $WHO [walk-226-macos.sh]" >> "$RESULTS"

# ---------------------------------------------------------------------------------------------------------------- step 1
say "== Step 1: the user is clean and Homebrew is there"
{
  echo "\$ sw_vers"; sw_vers 2>&1
  echo "\$ uname -m"; uname -m 2>&1
  echo "\$ brew --version"; brew --version 2>&1
  echo "\$ command -v orcie"; command -v orcie 2>&1 || echo "no orcie yet"
  echo "\$ ls \"\$HOME/Library/Application Support/automapal-orcie\""; ls "$DATA_DIR" 2>&1 || true
} | mask > "$OUT/226-s01-clean.txt"
cat "$OUT/226-s01-clean.txt"
MACOS="$(sw_vers -productVersion 2>/dev/null)"; ARCH="$(uname -m 2>/dev/null)"
s1=""
major="${MACOS%%.*}"
case "$major" in ''|*[!0-9]*) s1="$s1; macOS version unknown ($MACOS)" ;; *) [ "$major" -ge 13 ] || s1="$s1; macOS $MACOS is older than 13" ;; esac
brew --version >/dev/null 2>&1 || s1="$s1; no Homebrew"
command -v orcie >/dev/null 2>&1 && s1="$s1; an orcie command is already at $(command -v orcie)"
[ -e "$DATA_DIR" ] && s1="$s1; the Orcie data folder already exists"
curl -s -o /dev/null --max-time 2 "$ADDRESS/" 2>/dev/null && s1="$s1; something already answers on $ADDRESS"
if [ -z "$s1" ]; then
  record 1 pass "macOS $MACOS $ARCH, $(brew --version 2>/dev/null | head -n 1), no orcie command, no data folder, nothing on 8088"
else
  record 1 fail "${s1#; } (macOS $MACOS $ARCH)"
  ask "This user is not clean, so the walk would not show a first install. Go on anyway? [y/N]"
  case "$REPLY" in y|Y|yes) ;; *) say "Stopped. Record: $RESULTS"; exit 1 ;; esac
fi

# ---------------------------------------------------------------------------------------------------------------- step 2
say "== Step 2: brew install --cask automapal/tap/orcie"
t0=$(date +%s)
brew install --cask automapal/tap/orcie 2>&1 | tee "$OUT/.s02-raw.txt"
s2rc=${PIPESTATUS[0]}
T_INSTALL=$(( $(date +%s) - t0 ))
mask < "$OUT/.s02-raw.txt" > "$OUT/226-s02-install.txt"; rm -f "$OUT/.s02-raw.txt"
PREFIX="$(brew --prefix 2>/dev/null)"
{
  echo "\$ command -v orcie"; command -v orcie 2>&1 || echo "(none)"
  echo "\$ brew list --cask --versions orcie"; brew list --cask --versions orcie 2>&1
  echo "\$ brew list --versions node colima docker docker-buildx"; brew list --versions node colima docker docker-buildx 2>&1
  echo "\$ command -v docker"; command -v docker 2>&1 || echo "(none)"
} | mask > "$OUT/226-s02-after.txt"
cat "$OUT/226-s02-after.txt"
CASK_VERSION="$(brew list --cask --versions orcie 2>/dev/null | awk '{print $2}')"
s2=""
[ "$s2rc" = 0 ] || s2="$s2; brew install exited $s2rc"
grep -Eiq 'password:|\[sudo\]|sudo: ' "$OUT/226-s02-install.txt" && s2="$s2; the install asked for sudo or a password"
[ "$(command -v orcie 2>/dev/null)" = "$PREFIX/bin/orcie" ] || s2="$s2; orcie is not at $PREFIX/bin/orcie (got: $(command -v orcie 2>/dev/null || echo none))"
[ -n "$CASK_VERSION" ] || s2="$s2; the orcie cask is not listed"
for dep in node colima docker docker-buildx; do
  brew list --versions "$dep" >/dev/null 2>&1 || s2="$s2; $dep was not installed"
done
# Installer check 11: on Apple silicon docker is in /opt/homebrew/bin right after the install.
[ "$ARCH" = arm64 ] && [ "$(command -v docker 2>/dev/null)" != "/opt/homebrew/bin/docker" ] && s2="$s2; docker is not at /opt/homebrew/bin/docker"
[ -e "$DATA_DIR" ] && s2="$s2; the install made the data folder"
if [ -z "$s2" ]; then
  record 2 pass "cask orcie $CASK_VERSION at $PREFIX/bin/orcie with node, colima, docker, docker-buildx; no sudo; no data folder; ${T_INSTALL}s"
else
  record 2 fail "${s2#; } (${T_INSTALL}s)"; on_fail_capture s02
  [ -n "$CASK_VERSION" ] || { say "Without the cask there is nothing to set up. Record: $RESULTS"; exit 1; }
fi

# ---------------------------------------------------------------------------------------------------------------- step 3
say "== Step 3: orcie setup (it should ask nothing; if it does ask, answer it and the walk records it as a fail)"
# Installer check 9: ~/.docker/config.json keys survive setup. Only key names are read; contents are never printed.
dockercfg_keys() {
  [ -f "$HOME/.docker/config.json" ] || { echo "(no file)"; return; }
  node -e 'try { const j = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); console.log(Object.keys(j).sort().join(",")); } catch { console.log("(not valid JSON)"); }' "$HOME/.docker/config.json" 2>/dev/null || echo "(node missing)"
}
CFG_BEFORE="$(dockercfg_keys)"
RAW="$(mktemp "${TMPDIR:-/tmp}/walk226.XXXXXX")"
t0=$(date +%s)
# `script` gives setup a real terminal, so it behaves as it does for a person, and keeps a transcript.
script -q "$RAW" orcie setup
s3rc=$?
T_SETUP=$(( $(date +%s) - t0 ))
tr -d '\r' < "$RAW" > "$RAW.txt"
SIGNIN_LINK="$(grep -Eo 'https?://[^[:space:]/]+/api/local-signin\?token=[^[:space:]]+' "$RAW.txt" | tail -n 1)"
mask < "$RAW.txt" > "$OUT/226-s03-setup.txt"
rm -f "$RAW" "$RAW.txt"
S3="$OUT/226-s03-setup.txt"
s3=""
[ "$s3rc" = 0 ] || s3="$s3; orcie setup exited $s3rc"
grep -Eiq 'password:|\[sudo\]|sudo: ' "$S3" && s3="$s3; setup asked for sudo or a password"
grep -Eiq '\[y/n\]|\(y/n\)|\[Y/n\]|\[y/N\]|\? *$' "$S3" && s3="$s3; setup asked a question ($(grep -Ei '\[y/n\]|\(y/n\)|\? *$' "$S3" | head -n 1))"
grep -q 'MISSING' "$S3" && s3="$s3; a prerequisite line says MISSING"
# Orcie's own lines only: the image build output (between "Building" and "Orcie is running") is Docker's, not Orcie's.
own="$(awk '/^Building/{b=1} /^Orcie is running/{b=0} !b' "$S3")"
for word in daemon "container runtime" context; do
  printf '%s\n' "$own" | grep -iq -- "$word" && s3="$s3; setup says \"$word\": $(printf '%s\n' "$own" | grep -i -- "$word" | head -n 1)"
done
for want in "Nothing is installed with sudo and nothing is deleted." "Orcie is running: $ADDRESS" \
  "Sign in with this one-time link" "Next: sign in to an AI provider on the page"; do
  grep -qF -- "$want" "$S3" || s3="$s3; no \"$want\" line"
done
[ -n "$SIGNIN_LINK" ] || s3="$s3; no one-time sign-in link"
# Installer check 6: the sizing line matches the Colima profile "orcie" (only when setup made the VM).
size_note=""
sizing="$(grep -Eo 'Orcie uses [0-9]+ CPUs, [0-9]+ GB memory and [0-9]+ GB disk' "$S3" | head -n 1)"
if [ -n "$sizing" ]; then
  vm="$(colima list --json 2>/dev/null | node -e '
    let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
      for (const l of s.split("\n")) { try { const p = JSON.parse(l);
        if (p.name === "orcie") { const g = (b) => Math.round(b / 1024 ** 3); console.log(`${p.cpus} ${g(p.memory)} ${g(p.disk)} ${p.status}`); } } catch {} } });' 2>/dev/null)"
  if [ -z "$vm" ]; then s3="$s3; setup printed a sizing line but there is no Colima profile \"orcie\""
  else
    set -- $sizing; want_vm="$3 $5 $9"; got_vm="$(echo "$vm" | awk '{print $1, $2, $3}')"
    [ "$want_vm" = "$got_vm" ] || s3="$s3; sizing line says $want_vm (CPUs, GB memory, GB disk) but Colima \"orcie\" is $got_vm"
    size_note=", VM $want_vm matches Colima"
  fi
fi
{
  echo "\$ orcie status"; orcie status 2>&1
  echo "\$ docker context ls"; docker context ls 2>&1
  echo "\$ docker context show"; docker context show 2>&1
  echo "\$ docker ps"; docker ps 2>&1; echo "(docker ps exit $?)"
  echo "~/.docker/config.json keys before setup: $CFG_BEFORE"
  echo "~/.docker/config.json keys after setup:  $(dockercfg_keys)"
} | mask > "$OUT/226-s03-status.txt"
cat "$OUT/226-s03-status.txt"
ST="$(sed -n '/^\$ orcie status/,/^\$ docker context ls/p' "$OUT/226-s03-status.txt")"
printf '%s\n' "$ST" | grep -Eq "^Data: +$DATA_DIR/default" || s3="$s3; orcie status has no Data: $DATA_DIR/default line"
for want in "Stack: +running" "Address: +$ADDRESS" "Mode: +real agents in containers" "Release: +$CASK_VERSION" "Providers: +none signed in"; do
  printf '%s\n' "$ST" | grep -Eq -- "^$want" || s3="$s3; orcie status has no \"$want\" line"
done
[ "$(docker context show 2>/dev/null)" = colima-orcie ] || s3="$s3; the active docker context is $(docker context show 2>/dev/null || echo none), not colima-orcie"
docker ps >/dev/null 2>&1 || s3="$s3; docker ps does not answer"
CFG_AFTER="$(dockercfg_keys)"
if [ "$CFG_BEFORE" != "(no file)" ] && [ "$CFG_BEFORE" != "(not valid JSON)" ]; then
  old_ifs="$IFS"; IFS=,
  for k in $CFG_BEFORE; do case ",$CFG_AFTER," in *",$k,"*) ;; *) s3="$s3; ~/.docker/config.json lost its \"$k\" key" ;; esac; done
  IFS="$old_ifs"
fi
if [ -z "$s3" ]; then
  record 3 pass "setup asked nothing, no sudo, running at $ADDRESS with a one-time link${size_note}; status running, Release $CASK_VERSION, no provider; context colima-orcie; ${T_SETUP}s"
else
  record 3 fail "${s3#; } (${T_SETUP}s)"; on_fail_capture s03
fi

if [ "$TERMINAL_ONLY" = 1 ]; then
  say "Terminal steps done (--terminal-only). Record: $RESULTS"
  [ "$FAILS" = 0 ]; exit $?
fi

# ---------------------------------------------------------------------------------------------------------- steps 4 - 8
# Each web step: show what to do (the doc has the full expected screen and test ids), wait, take the screenshots, ask.
shot() { # shot <file name>: the person clicks the browser window to capture it
  if command -v screencapture >/dev/null 2>&1; then
    say "  Screenshot $1: click the browser window (Esc to skip)."
    screencapture -o -iW "$OUT/$1" 2>/dev/null
    [ -s "$OUT/$1" ] && say "  Saved $1." || say "  No screenshot for $1."
  fi
}
web_step() { # web_step <N> <what> <instructions> <pass-when> <shot names...>
  local n="$1" what="$2" how="$3" passwhen="$4"; shift 4
  say "== Step $n: $what"
  say "  $how"
  say "  Pass when: $passwhen"
  say "  (Full expected screen and test ids: docs/walks/226-fresh-mac.md, step $n. Mask codes and tokens before any shot.)"
  ask "  Press Enter when the screen for step $n is showing at 1280 wide, or type skip:"
  if [ "$REPLY" = skip ]; then ask "  Why skipped?"; record "$n" skip "${REPLY:-no reason given}"; return; fi
  local s
  for s in "$@"; do
    case "$s" in *-390.png) ask "  Make the window 390 wide (or use a 390 x 844 phone view) for $s, then press Enter:" ;; esac
    shot "$s"
  done
  local verdict=""
  while :; do
    ask "  Step $n pass, fail or skip?"
    case "$REPLY" in pass|fail|skip) verdict="$REPLY"; break ;; esac
  done
  ask "  In one line, what actually appeared (no tokens or codes):"
  record "$n" "$verdict" "${REPLY:-no note}"
  [ "$verdict" = fail ] && on_fail_capture "s0$n"
  return 0
}

if [ -n "$SIGNIN_LINK" ]; then
  ask "Open the one-time sign-in link in your browser now? It works once, within 10 minutes. [Y/n]"
  case "$REPLY" in n|N|no) say "Open the link setup printed yourself (or run: orcie signin)." ;; *) open "$SIGNIN_LINK" ;; esac
fi
SIGNIN_LINK=""

web_step 4 "First sign-in (the one-time link)" \
  "The link lands on $ADDRESS/ signed in, on Home's 'Welcome to Orcie' checklist (0 of 7). At 390, tap 'Get started (0/7)' first." \
  "signed in on get-started, top-version matches $CASK_VERSION, nothing says signed out or failed" \
  226-s04-home-1280.png 226-s04-home-390.png
web_step 5 "Connect an AI provider" \
  "Click 'Choose a provider' and sign in with Claude, ChatGPT or Gemini. Mask any code or token before the screenshot. Then go back Home." \
  "one provider shows Signed in, no error, Home ticks the provider step (1 of 7)" \
  226-s05-providers-1280.png 226-s05-providers-390.png 226-s05-home-provider-done-1280.png
web_step 6 "Hire the first agent through HR" \
  "Click 'Ask HR to hire'; name Ada, role Writer, purpose 'Draft our blog posts'; take the plan shot before 'Send the plan to HR'." \
  "Ada appears in the sidebar without a reload, HR says hired, Home ticks Hire (2 of 7)" \
  226-s06-hire-plan-1280.png 226-s06-hired-1280.png 226-s06-hired-390.png
web_step 7 "First message and answer" \
  "Open Ada, send 'What can you do for me?' and wait for the reply (note the time)." \
  "Ada answers within 60 seconds with no error or provider-signed-out notice" \
  226-s07-answer-1280.png 226-s07-answer-390.png
web_step 8 "The checklist at the end" \
  "Go back Home (at 390: back to the sidebar, then 'Get started (4/7)')." \
  "4 of 7 done (provider, hire, hello, answer), the provider notice is gone, the sidebar shows HR and Ada" \
  226-s08-checklist-1280.png 226-s08-checklist-390.png

{
  echo "\$ orcie status"; orcie status 2>&1
  echo "\$ brew list --cask --versions orcie"; brew list --cask --versions orcie 2>&1
} | mask > "$OUT/226-s08-status.txt"
cat "$OUT/226-s08-status.txt"
if grep -Eq '^Providers: +none signed in' "$OUT/226-s08-status.txt" || ! grep -Eq '^Stack: +running' "$OUT/226-s08-status.txt"; then
  record 8 fail "final orcie status: $(grep -E '^(Stack|Providers):' "$OUT/226-s08-status.txt" | tr '\n' ' ')"
fi

# ------------------------------------------------------------------------------------------------------------ summary
summary="226 summary: cask orcie $CASK_VERSION, macOS $MACOS $ARCH, run by $WHO on $(date +%Y-%m-%d); install ${T_INSTALL}s, setup ${T_SETUP}s; $FAILS fail line(s)"
printf '%s\n' "$summary" | mask >> "$RESULTS"
say "== Done. $summary"
say "Record: $RESULTS (step 9: post these lines and attach the captures in $OUT; keep the data folder until the record is accepted)."
[ "$FAILS" = 0 ]
