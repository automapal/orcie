#!/bin/sh
# Company identity on new commits: check-identity.sh <base> <head>
# Every commit in base..head that is not already on origin/main must have the company author and committer.
# Commits already on main are never checked, so merging main into a branch can't block it (D64).
set -eu
want="automapal inc <automapal.dev@gmail.com>"
fail=0
for c in $(git rev-list "$1..$2" --not origin/main 2>/dev/null || git rev-list "$1..$2"); do
  a=$(git log -1 --format='%an <%ae>' "$c"); m=$(git log -1 --format='%cn <%ce>' "$c")
  if [ "$a" != "$want" ] || [ "$m" != "$want" ]; then
    echo "commit $(git rev-parse --short "$c"): author or committer is not the company identity" >&2; fail=1
  fi
done
exit $fail
