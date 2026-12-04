#!/bin/bash
set -e
D="${ORCIE_DIR:-$HOME/.orcie}"
mkdir -p "$D" && chmod 700 "$D"
read -rsp "Paste the token from 'claude setup-token' (input hidden): " T; echo
[ -n "$T" ] || { echo "empty token"; exit 1; }
printf '%s' "$T" > "$D"/token && chmod 600 "$D"/token
echo "saved $D/token. Restart the server, then run: cli/orcie recreate-all"
