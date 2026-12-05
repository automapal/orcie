#!/bin/bash
REPO="${ORCIE_REPO:-$(cd "$(dirname "$0")/.." && pwd)}"
PORT="${PORT:-8080}"; LOG="${ORCIE_DIR:-$HOME/.orcie}/watchdog.log"; fails=0
say() { printf '%s %s\n' "$(date '+%F %T')" "$*" >> "$LOG"; }
say "watchdog started"
while true; do
  if curl -sf -m 5 "http://127.0.0.1:$PORT/healthz" >/dev/null; then fails=0; else fails=$((fails+1)); fi
  if [ $fails -ge 3 ]; then say "server unhealthy 3x: restarting"; ( cd "$REPO" && ./cli/orcie restart --server --force >> "$LOG" 2>&1 ); fails=0; sleep 60; continue; fi
  if grep -q '^ORCIE_PUBLIC_HOST=' "${ORCIE_DIR:-$HOME/.orcie}/env" 2>/dev/null && ! tmux has-session -t "=orcie-tunnel" 2>/dev/null; then
    say "tunnel session missing: starting it"; tmux new-session -d -s orcie-tunnel "cloudflared tunnel --config $HOME/.orcie/cloudflared.yml run orcie 2>&1 | tee -a $HOME/.orcie/tunnel.log"
  fi
  sleep 20
done
