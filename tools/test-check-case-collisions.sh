#!/bin/sh
# Proves tools/check-case-collisions.sh passes a clean tree and fails the exact collision that broke the Mac build.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
cd "$tmp"; git init -q; git config user.email t@example.com; git config user.name t
mkdir src; : > src/mentions.ts; : > src/App.tsx; : > src/Other.tsx; git add -A
sh "$here/check-case-collisions.sh" || { echo "FAIL: clean tree was refused" >&2; exit 1; }
: > src/Mentions.tsx; git add -A
if sh "$here/check-case-collisions.sh" 2>/dev/null; then echo "FAIL: Mentions.tsx next to mentions.ts was accepted" >&2; exit 1; fi
echo "case-collision check: ok"
