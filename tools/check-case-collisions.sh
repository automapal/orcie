#!/bin/sh
# Two tracked files whose names match once case and the extension are ignored (Mentions.tsx next to mentions.ts) build
# on Linux but not on a Mac: its disk ignores case, and Vite and Node try .ts before .tsx. Fails if any pair exists.
# Usage: tools/check-case-collisions.sh   (run inside the git checkout; prints the colliding names)
set -eu
dups=$(git ls-files | sed -E 's/\.(d\.ts|[cm]?[jt]sx?|json|css)$//' | tr 'A-Z' 'a-z' | sort | uniq -d)
if [ -n "$dups" ]; then
  echo "case collision: these tracked names match when case and extension are ignored:" >&2
  echo "$dups" >&2
  exit 1
fi
