#!/usr/bin/env bash
# The Windows workflow stays manual while the repository is private (commander, D121): it may only be triggered by
# workflow_dispatch. Run by tools/local-ci.sh. Author: automapal-backend-dev-2.
set -euo pipefail
f="$(cd "$(dirname "$0")/.." && pwd)/.github/workflows/windows.yml"
[ -f "$f" ] || { echo "windows workflow test FAILED: $f is missing"; exit 1; }
on=$(awk '/^on:/{p=1;next} p&&/^[^ #]/{exit} p' "$f" | grep -v '^\s*#' | sed 's/[[:space:]]*$//' | grep -v '^$')
[ "$on" = "  workflow_dispatch:" ] || { echo "windows workflow test FAILED: 'on:' must be only workflow_dispatch, got: $on"; exit 1; }
grep -q 'runs-on: windows-latest' "$f" || { echo "windows workflow test FAILED: not windows-latest"; exit 1; }
bad=$(grep -nE "^\s*(- )?uses:" "$f" | grep -vE "uses: [^@ ]+@[0-9a-f]{40}( |$)" || true)
[ -z "$bad" ] || { echo "windows workflow test FAILED: an action is not pinned to a full commit sha: $bad"; exit 1; }
echo "windows workflow tests passed"
