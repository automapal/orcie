#!/usr/bin/env bash
# Installs packages/agent/codex-requirements.toml as /etc/codex/requirements.toml, root-owned and not writable by anyone
# else (row P). The Codex agent image does the same at build time; CI's codex-gate runs it with sudo so the entry cases
# test the real layout. Usage (as root): tools/install-codex-requirements.sh [<dist dir>]
# <dist dir> replaces /app/dist in the hook command (CI has the build in the checkout, not at /app/dist).
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }
here="$(cd "$(dirname "$0")" && pwd)"
src="$here/../packages/agent/codex-requirements.toml"
dist="${1:-/app/dist}"
case "$dist" in /*) ;; *) echo "the dist dir must be an absolute path" >&2; exit 2 ;; esac
case "$dist" in *[!A-Za-z0-9/._-]*) echo "unexpected characters in the dist dir" >&2; exit 2 ;; esac
install -d -o root -g root -m 0755 /etc/codex
tmp="$(mktemp)"
sed "s|/app/dist/|${dist%/}/|g" "$src" > "$tmp"
install -o root -g root -m 0644 "$tmp" /etc/codex/requirements.toml
rm -f "$tmp"
echo "/etc/codex/requirements.toml installed (hook: ${dist%/}/pretool-hook.js)"
