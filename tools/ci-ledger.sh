#!/usr/bin/env bash
# The Mac CI ledger (owner asked for faster releases; lead's and QA's conditions, 2026-12-05). docs/qa/ci-ledger.md.
# local-ci.sh records its own pass line here when it passes with e2e on this macOS host; release-brew.sh may then use that
# line instead of running the identical suite again on the same commit. The Docker job always runs.
#   tools/ci-ledger.sh env <sha>              the environment a pass is tied to (OS, Node, lockfile and versions.env hashes)
#   tools/ci-ledger.sh record <sha> <line>    append a pass (macOS only; anything else records nothing)
#   tools/ci-ledger.sh lookup <sha> [<secs>]  print "<iso time>\t<pass line>" of the newest pass for <sha> recorded within
#                                             <secs> (default 7200) whose environment equals today's; exit 1 if none
set -euo pipefail
LEDGER="${ORCIE_CI_LEDGER:-$HOME/.cache/orcie-ci-passes}"
h() { shasum -a 256 | cut -c1-16; }
envof() {
  local sha="$1"
  printf '%s\t%s\t%s\t%s' "$(uname -s)-$(uname -r)-$(uname -m)" "$(node -v 2>/dev/null || echo none)" \
    "$(git show "$sha:package-lock.json" 2>/dev/null | h)" "$(git show "$sha:tools/versions.env" 2>/dev/null | h)"
}
case "${1:-}" in
  env) envof "$2"; echo ;;
  record)
    [ "$(uname -s)" = Darwin ] || exit 0          # only Mac runs count (the macOS-only failures of 0.0.78)
    [ -f /.dockerenv ] && exit 0                  # never from a container
    sha="$2"; line="$3"
    mkdir -p "$(dirname "$LEDGER")"; umask 077; touch "$LEDGER"; chmod 600 "$LEDGER"
    printf '%s\t%s\t%s\t%s\t%s\n' "$(date +%s)" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$sha" "$(envof "$sha")" "$line" >> "$LEDGER" ;;
  lookup)
    sha="$2"; win="${3:-7200}"; now=$(date +%s); want="$(envof "$sha")"
    # The whole file is ignored unless it is a plain file owned by this user with mode exactly 600 (QA).
    # The owner is compared by uid (ORCIE_CI_LEDGER_UID stands in for this user only in tools/test-ci-ledger.sh).
    [ "$(uname -s)" = Darwin ] && [ -f "$LEDGER" ] && [ ! -L "$LEDGER" ] || exit 1
    [ "$(stat -f %u "$LEDGER")" = "${ORCIE_CI_LEDGER_UID:-$(id -u)}" ] || exit 1
    [ "$(stat -f %Lp "$LEDGER")" = 600 ] || exit 1
    # newest first; fields: epoch iso sha os node lock versions line
    found="$(tail -r "$LEDGER" | awk -F'\t' -v s="$sha" -v n="$now" -v w="$win" -v e="$want" \
      -v l="local CI passed $sha (with e2e)" \
      'NF==8 && $1 ~ /^[0-9]+$/ && $2 ~ /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z$/ && $3==s && $8==l && (n-$1)<=w && (n-$1)>=0 && ($4"\t"$5"\t"$6"\t"$7)==e { print $2 "\t" $8; exit }')"
    [ -n "$found" ] || exit 1
    printf '%s\n' "$found" ;;
  *) echo "usage: tools/ci-ledger.sh env <sha> | record <sha> <line> | lookup <sha> [<secs>]" >&2; exit 2 ;;
esac
