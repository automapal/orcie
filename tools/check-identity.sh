#!/bin/sh
# D16 identity check for a range of commits: check-identity.sh <base> <head>
# Pre-launch rule: author and Signed-off-by are the company identity (name case-insensitive,
# email exact); the committer is the company identity or GitHub's web-flow address. Co-Authored-By
# trailers are allowed only as `Claude <model> <noreply@anthropic.com>`. Nothing may mention
# @orcie.local. Extra deny patterns (one extended regex per line) come from ORCIE_DENY_PATTERNS,
# a CI secret, so no personal name is written in the repository.
set -eu
base=$1; head=$2
NAME="automapal inc"; EMAIL="automapal.dev@gmail.com"
fail=0
lc() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }
for c in $(git rev-list "$base..$head"); do
  an=$(git show -s --format=%an "$c"); ae=$(git show -s --format=%ae "$c")
  cn=$(git show -s --format=%cn "$c"); ce=$(git show -s --format=%ce "$c")
  body=$(git show -s --format=%B "$c")
  bad() { echo "$c: $1" >&2; fail=1; }
  [ "$(lc "$an")" = "$NAME" ] && [ "$ae" = "$EMAIL" ] || bad "author is not the company identity"
  if ! { [ "$(lc "$cn")" = "$NAME" ] && [ "$ce" = "$EMAIL" ]; } && [ "$ce" != "noreply@github.com" ]; then
    bad "committer is not the company identity"
  fi
  so=$(printf '%s\n' "$body" | sed -n 's/^Signed-off-by: //p')
  [ -n "$so" ] || bad "no Signed-off-by"
  printf '%s\n' "$so" | while IFS= read -r line; do
    [ -z "$line" ] && continue
    [ "$(lc "$line")" = "$NAME <$EMAIL>" ] || { echo "$c: Signed-off-by is not the company identity" >&2; exit 1; }
  done || fail=1
  n=$(printf '%s\n' "$body" | grep -ci '^Co-Authored-By: ' || true)
  [ "$n" -le 1 ] || bad "more than one Co-Authored-By"
  printf '%s\n' "$body" | sed -n 's/^Co-Authored-By: //Ip' | while IFS= read -r line; do
    printf '%s\n' "$line" | grep -Eq '^Claude [A-Za-z0-9. -]+ <noreply@anthropic\.com>$' \
      || { echo "$c: Co-Authored-By other than Claude" >&2; exit 1; }
  done || fail=1
  all="$an $ae $cn $ce $body"
  printf '%s' "$all" | grep -qi '@orcie\.local' && bad "mentions @orcie.local"
  if [ -n "${ORCIE_DENY_PATTERNS:-}" ]; then
    printf '%s\n' "$ORCIE_DENY_PATTERNS" | while IFS= read -r p; do
      [ -z "$p" ] && continue
      printf '%s' "$all" | grep -Eqi -- "$p" && { echo "$c: matches a deny pattern" >&2; exit 1; }
    done || fail=1
  fi
done
exit $fail
