#!/bin/sh
# #680 slice 1 [automapal-orcie-be-2]: run one test target (a vitest project of the root vitest.config.mts) on its own,
# with a fixed worker cap so a target's time doesn't depend on how many cores the machine has free.
#   tools/test-target.sh packages/server         every project of a package folder (server/<folder> for each GROUP_FOLDERS entry of packages/server/test/test-groups.ts, and server/units)
#   tools/test-target.sh apps/web/test/chat      one test folder's project (web/chat), for a package split into folders
#   tools/test-target.sh server/units [args]     one project by name; extra args go to vitest (a file filter, -t, ...)
#   tools/test-target.sh server/units --related F...   only its tests whose imports reach the files F (vitest related)
#   tools/test-target.sh --list                  the project names
# ORCIE_TEST_WORKERS sets the cap (default 4). The package's dependencies must be built (npm run build -w @orcie/contract).
set -eu
cd "$(dirname "$0")/.."
workers=${ORCIE_TEST_WORKERS:-4}
case "$workers" in ''|*[!0-9]*|0) echo "test-target: ORCIE_TEST_WORKERS must be a positive number, not '$workers'" >&2; exit 2;; esac
vitest=node_modules/.bin/vitest
[ -x "$vitest" ] || { echo "test-target: $vitest is missing; run npm ci first" >&2; exit 2; }
[ $# -ge 1 ] || { sed -n '4,9p' "$0" | sed 's/^# //' >&2; exit 2; }

# The project names, read once (in this shell: a `projects | grep` pipeline runs projects in a subshell, whose exit
# wouldn't stop the script). When vitest can't load the config (the stray-js guard refusing a stale src/*.js, a syntax
# error), show its error and stop: before, its stderr was dropped and every target read "has no project".
err=$(mktemp "${TMPDIR:-/tmp}/test-target.XXXXXX")
if ! json=$("$vitest" list --filesOnly --json 2>"$err"); then
  echo "test-target: vitest could not load vitest.config.mts:" >&2; cat "$err" >&2; rm -f "$err"; exit 2
fi
rm -f "$err"
listed=$(printf '%s' "$json" | node -e '
  let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
    const names = new Set(JSON.parse(s).map((t) => t.projectName));
    for (const n of [...names].sort()) console.log(n);
  });')
projects() { printf '%s\n' "$listed"; }

target=$1; shift
if [ "$target" = "--list" ]; then projects; exit 0; fi
case "$target" in
  packages/*|apps/*)
    dir=${target%/}
    [ -d "$dir" ] || { echo "test-target: no folder $dir" >&2; exit 2; }
    pkg=$(echo "$dir" | cut -d/ -f1-2)
    name=${pkg##*/}
    rest=${dir#"$pkg"}
    if [ -n "$rest" ]; then
      # A folder inside a package: <package>/test/<folder> is the project <name>/<folder> (apps/web/test/chat: web/chat).
      case "$rest" in
        /test/?*) sel=$name/${rest#/test/};;
        *) echo "test-target: $dir is not a package or a test folder of one (<package>/test/<folder>)" >&2; exit 2;;
      esac
      projects | grep -qx "$sel" || { echo "test-target: $dir has no project $sel in vitest.config.mts" >&2; exit 2; }
    # The package's own project, or its split ones (server/..., web/...); vitest takes a glob for --project.
    elif projects | grep -qx "$name"; then sel=$name
    elif projects | grep -q "^$name/"; then sel="$name/*"
    else echo "test-target: $dir has no project in vitest.config.mts" >&2; exit 2; fi;;
  *)
    projects | grep -qx "$target" || { echo "test-target: no project '$target' (tools/test-target.sh --list)" >&2; exit 2; }
    sel=$target;;
esac
if [ "${1:-}" = "--related" ]; then shift; exec "$vitest" related --run --passWithNoTests --project "$sel" --maxWorkers "$workers" "$@"; fi
exec "$vitest" run --project "$sel" --maxWorkers "$workers" "$@"
