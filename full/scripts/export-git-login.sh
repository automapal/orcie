#!/bin/bash
set -e
D="${ORCIE_DIR:-$HOME/.orcie}"
mkdir -p "$D"/git && chmod 700 "$D" "$D"/git
if [ -n "$1" ]; then gh auth token --user "$1" > "$D"/git/token; else gh auth token > "$D"/git/token; fi
chmod 600 "$D"/git/token && echo "exported GitHub token to $D/git/token"
