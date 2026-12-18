#!/usr/bin/env bash
# The GitHub workflows stay manual while the repository is private (commander, D121/D92): every workflow, in .github/workflows
# or waiting in ci/, may only be triggered by workflow_dispatch, and every action is pinned to a full commit sha. Issue and PR
# templates must send vulnerabilities to SECURITY.md. Run by tools/local-ci.sh. Author: automapal-backend-dev-2.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
fail() { echo "workflow test FAILED: $1"; exit 1; }
n=0
for f in "$root"/.github/workflows/*.yml "$root"/ci/*.yml; do
  [ -f "$f" ] || continue
  n=$((n + 1)); name=${f#"$root"/}
  on=$(awk '/^on:/{p=1;next} p&&/^[^ #]/{exit} p' "$f" | grep -v '^\s*#' | sed 's/[[:space:]]*$//' | grep -v '^$' || true)
  [ "$on" = "  workflow_dispatch:" ] || fail "$name: 'on:' must be only workflow_dispatch, got: $on"
  bad=$(grep -nE "^\s*(- )?uses:" "$f" | grep -vE "uses: [^@ ]+@[0-9a-f]{40}( |$)" || true)
  [ -z "$bad" ] || fail "$name: an action is not pinned to a full commit sha: $bad"
  # Read-only token (QA): the top-level block must be exactly `contents: read`, and no job may ask for more.
  perms=$(awk '/^permissions:/{p=1;next} p&&/^[^ #]/{exit} p' "$f" | grep -v '^\s*#' | sed 's/[[:space:]]*$//' | grep -v '^$' || true)
  grep -qxE 'permissions: *\{? *contents: *read *\}?' "$f" || [ "$perms" = "  contents: read" ] || fail "$name: top-level permissions must be exactly contents: read, got: $(grep -E '^permissions:' "$f") $perms"
  wr=$(grep -nE '(write|write-all|read-all)' "$f" | grep -iE 'permissions|: *write\b|write-all|read-all' || true)
  [ -z "$wr" ] || fail "$name: a permission other than contents: read: $wr"
done
[ "$n" -ge 1 ] || fail "no workflow found"
# #221 (D54): the old Linux/macOS ci.yml is deleted; windows.yml is the only workflow kept.
[ ! -e "$root"/.github/workflows/ci.yml ] || fail ".github/workflows/ci.yml must stay deleted (#221, D54)"
grep -q 'runs-on: windows-latest' "$root"/.github/workflows/windows.yml || fail "windows.yml is not windows-latest"
for t in "$root"/.github/ISSUE_TEMPLATE/bug_report.yml "$root"/.github/ISSUE_TEMPLATE/feature_request.yml "$root"/.github/PULL_REQUEST_TEMPLATE.md; do
  [ -f "$t" ] || fail "${t#"$root"/} is missing"
  grep -q 'SECURITY.md' "$t" || fail "${t#"$root"/} does not point to SECURITY.md"
done
grep -q 'blank_issues_enabled: false' "$root"/.github/ISSUE_TEMPLATE/config.yml || fail "blank issues are not turned off"
echo "workflow tests passed ($n workflows)"
