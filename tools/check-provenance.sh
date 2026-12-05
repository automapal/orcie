#!/bin/sh
# Provenance rule (PR #47, docs/provenance/README.md), for a range of commits: check-provenance.sh <base> <head>
# Judged on the range as a whole (what the PR leaves behind, merges included), not commit by commit:
# - if the range adds lines to docs/PROVENANCE.md, a commit in it must say "provenance: correct" (that file changes only to
#   correct an existing entry; new entries go in their own file);
# - every file the range adds under docs/provenance/ is README.md or named YYYY-MM-DD-<branch>.md.
# The range starts no earlier than the rule itself (PROVENANCE_RULE_SINCE, default the merge of #47), so older history passes.
set -eu
base=$1; head=$2
since=${PROVENANCE_RULE_SINCE:-83462c31190fb7eda4824347b737010fd55a2bf6}
F=docs/PROVENANCE.md
if [ "$base" = root ]; then from=4b825dc642cb6eb9a060e54bf8d69288fbee4904; else from=$base; fi
if git cat-file -e "$since^{commit}" 2>/dev/null && git merge-base --is-ancestor "$since" "$head" \
  && { [ "$base" = root ] || ! git merge-base --is-ancestor "$since" "$from"; }; then from=$since; fi
fail=0
added=$(git diff --numstat "$from" "$head" -- "$F" | awk '{s+=$1} END {print s+0}')
if [ "$added" -gt 0 ] && ! git log --format=%B "$from..$head" | grep -qi 'provenance: correct'; then
  echo "provenance: this range adds $added line(s) to $F. New entries go in docs/provenance/YYYY-MM-DD-<branch>.md;" \
    "say \"provenance: correct\" in a commit message only when correcting an existing entry." >&2
  fail=1
fi
for p in $(git diff --name-only --diff-filter=AR "$from" "$head" -- docs/provenance/); do
  case "$p" in
    docs/provenance/README.md | docs/provenance/[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]-*.md) ;;
    *) echo "provenance: $p is not named YYYY-MM-DD-<branch>.md" >&2; fail=1 ;;
  esac
done
exit $fail
