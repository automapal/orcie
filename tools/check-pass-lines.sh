#!/usr/bin/env bash
# The release gate's reading of the two pass lines (D50). Both logs' last lines must name the same full commit:
#   local:  local CI passed <sha>[ (no deny list)] (with e2e)   or   ... (with e2e, decoy in docker)
#   docker: docker CI passed <sha>[ (no deny list)] (<arch>: ...)
# "(with e2e, decoy in docker)" means local-ci.sh left the decoy spec out because tools/local-ci-docker.sh runs it in its own
# engine (QA's conditions, lead's ruling). That line never counts alone: it passes here only beside a docker line for the same
# commit, and this script is the only place either line is accepted.
# Usage: tools/check-pass-lines.sh <full sha> <local log> [<docker log>]   (no docker log: checks the local line only)
set -uo pipefail
sha="$1"; local_log="$2"; docker_log="${3:-}"
case "$sha" in *[!0-9a-f]*|'') echo "not a full commit id: $sha"; exit 2 ;; esac
[ ${#sha} -eq 40 ] || { echo "not a full commit id: $sha"; exit 2; }
l=$(tail -1 "$local_log" 2>/dev/null || true)
printf '%s\n' "$l" | grep -qxE "local CI passed $sha( \(no deny list\))? \(with e2e(, decoy in docker)?\)" || { echo "local CI did not pass on $sha"; exit 1; }
[ $# -ge 3 ] || exit 0
d=$(tail -1 "$docker_log" 2>/dev/null || true)
printf '%s\n' "$d" | grep -qE "^docker CI passed $sha( \(no deny list\))? \([a-z0-9_]+: .*decoy.*\)$" || { echo "no docker CI pass for $sha beside the local line"; exit 1; }
exit 0
