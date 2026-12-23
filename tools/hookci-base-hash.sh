#!/bin/sh
# The cache key of orcie-agent:hookci-base (#3848, automapal-orcie-be-4): a SHA-256 over packages/agent/Dockerfile, .dockerignore
# and every file the Dockerfile copies from the build context (each COPY line without --from), with each file's path and
# executable bit. node_modules and dist folders are left out, as .dockerignore leaves them out of the context.
# Usage: tools/hookci-base-hash.sh [<repository root>]     (default: this checkout). Prints the 64-character hash.
# tools/local-ci-docker.sh runs it on the commit's files to build and keep the image on this machine's Docker, and
# packages/agent/hook-ci/run.mjs runs it in the job to reuse that image instead of building it again: both must get the same hash
# for the same files, so it reads only file contents, paths and the executable bit (no git, no timestamps, no owners).
set -euf  # -f: a COPY source is split into words below, never expanded as a pattern
root="${1:-$(dirname "$0")/..}"
cd "$root"
df=packages/agent/Dockerfile
[ -f "$df" ] || { echo "hookci-base-hash: no $df under $root" >&2; exit 1; }
if command -v sha256sum >/dev/null 2>&1; then sha() { sha256sum | cut -c1-64; }; else sha() { shasum -a 256 | cut -c1-64; }; fi
# The context paths: every argument of a COPY without --from except the last (the destination), and flags (--chown=...) skipped.
srcs=$(awk 'toupper($1) == "COPY" && !/--from/ { for (i = 2; i < NF; i++) if ($i !~ /^--/) print $i }' "$df" | LC_ALL=C sort -u)
[ -n "$srcs" ] || { echo "hookci-base-hash: no COPY sources found in $df" >&2; exit 1; }
for s in $srcs; do
  case "$s" in *'*'*|*'?'*|*'['*) echo "hookci-base-hash: COPY source $s is a pattern; list its files instead" >&2; exit 1 ;; esac
  [ -e "$s" ] || { echo "hookci-base-hash: COPY source $s is missing" >&2; exit 1; }
done
list=$(
  { echo "$df"; [ ! -f .dockerignore ] || echo .dockerignore
    for s in $srcs; do find "$s" \( -name node_modules -o -name dist \) -prune -o -type f -print; done
  } | LC_ALL=C sort -u
)
echo "$list" | while IFS= read -r f; do
  if [ -x "$f" ]; then x=x; else x=-; fi
  printf '%s %s %s\n' "$x" "$(sha < "$f")" "$f"
done | sha
