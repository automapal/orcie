#!/usr/bin/env bash
# The release gate's reading of the two pass lines (D50). Both logs' last lines must name the same full commit:
#   local:  local CI passed <sha>[ (no deny list)] (with e2e)   or   ... (with e2e, decoy in docker)
#   docker: docker CI passed <sha>[ (no deny list)] (<arch>: ...)
# "(with e2e, decoy in docker)" means local-ci.sh left the decoy spec out because tools/local-ci-docker.sh runs it in its own
# engine (QA's conditions, lead's ruling). That line never counts alone: it passes here only beside a docker line for the same
# commit, and this script is the only place either line is accepted.
# Usage: tools/check-pass-lines.sh <full sha> <local log> [<docker log>]
# Exit 0: accepted. 1: refused. 2: bad arguments. 3 (no docker log given): the local line is a flagged one, which is not
# accepted yet and needs the docker line for the same commit; only a full "(with e2e)" line exits 0 without it (QA on c0b3ce9).
set -uo pipefail
sha="$1"; local_log="$2"; docker_log="${3:-}"
case "$sha" in *[!0-9a-f]*|'') echo "not a full commit id: $sha"; exit 2 ;; esac
[ ${#sha} -eq 40 ] || { echo "not a full commit id: $sha"; exit 2; }
l=$(tail -1 "$local_log" 2>/dev/null || true)
printf '%s\n' "$l" | grep -qxE "local CI passed $sha( \(no deny list\))? \(with e2e(, decoy in docker)?\)" || { echo "local CI did not pass on $sha"; exit 1; }
if [ $# -lt 3 ]; then
  case "$l" in *"decoy in docker)") echo "needs the docker line for the same commit"; exit 3 ;; esac
  exit 0
fi
d=$(tail -1 "$docker_log" 2>/dev/null || true)
printf '%s\n' "$d" | grep -qE "^docker CI passed $sha( \(no deny list\))? \([a-z0-9_]+: .*\)$" || { echo "no docker CI pass for $sha beside the local line"; exit 1; }
# A commit that has the B3b live-view check must have run it (tools/ci-docker/jobs.sh runs it whenever the spec is there), or,
# per D60, have found the sidecar exactly `unconfined` (the docker-in-docker engine) and said so at the end of the line.
if git cat-file -e "$sha:packages/e2e/live/photo.spec.ts" 2>/dev/null; then
  case "$d" in *": browser-live,"*|*", browser-live,"*|*") (browser-live: host only)") ;; *) echo "the docker line for $sha has neither browser-live nor (browser-live: host only)"; exit 1 ;; esac
fi
exit 0
