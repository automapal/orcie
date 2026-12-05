#!/bin/sh
# Provenance rule (PR #47, docs/provenance/README.md), for a range of commits: check-provenance.sh <base> <head>
# Judged on the range as a whole (what the PR leaves behind, merges included), not commit by commit:
# - if the range adds lines to docs/PROVENANCE.md, a commit in it must say "provenance: correct" (that file changes only to
#   correct an existing entry; new entries go in their own file);
# - every file the range adds under docs/provenance/ is README.md or named YYYY-MM-DD-<branch>.md;
# - at <head>, the newest spec hash on record matches docs/spec as it is in <head>. The record is docs/PROVENANCE.md, then the
#   files in docs/provenance/ in C-locale name order; a line saying "content SHA-256" (any case) with a `<64 hex>` in backticks is a spec hash line, so a
#   SHA-256 that pins a tool or a file does not count,
#   and its first such hash counts. The hash is PROVENANCE line 19's method: every file in docs/spec, concatenated in C-locale
#   name order, SHA-256 of the bytes as stored (cd docs/spec && cat $(ls | LC_ALL=C sort) | shasum -a 256). A head with no
#   docs/spec skips this rule.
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
if [ -n "$(git ls-tree --name-only "$head" docs/spec/)" ]; then
  tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
  git archive "$head" docs/spec | tar -x -C "$tmp"
  if command -v sha256sum >/dev/null 2>&1; then sum() { sha256sum; }; else sum() { shasum -a 256; }; fi
  have=$(cd "$tmp/docs/spec" && cat $(ls | LC_ALL=C sort) | sum | cut -c1-64)
  # The first hash of the newest hash line: re-read that line, since a line can name an older value after the current one.
  line=$({ git show "$head:$F" 2>/dev/null
    for p in $(git ls-tree --name-only "$head" docs/provenance/ | LC_ALL=C sort); do git show "$head:$p"; done; } \
    | grep -i 'content SHA-256' | grep '`[0-9a-f]\{64\}`' | tail -n 1 || true)
  recorded=$(printf '%s\n' "$line" | grep -o '`[0-9a-f]\{64\}`' | head -n 1 | tr -d '`')
  if [ -z "$recorded" ]; then
    echo "provenance: no spec hash on record (a line with \"content SHA-256\" and the hash in backticks)" >&2; fail=1
  elif [ "$recorded" != "$have" ]; then
    echo "provenance: docs/spec hashes to $have, but the newest spec hash on record is $recorded. A spec change needs a new" \
      "\"content SHA-256\" line in a \"provenance: correct\" commit (method: PROVENANCE line 19)." >&2; fail=1
  fi
fi
exit $fail
