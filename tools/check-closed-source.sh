#!/bin/bash
# Closed-source package check (owner 2026-12-07: anyone can brew install, nobody sees the source; D95):
#   check-closed-source.sh <package-dir>
# Fails if the package carries our source or something only source would need:
#   - TypeScript (.ts .tsx .d.ts .mts .cts) or C (.c .h .cc .cpp .hpp) of ours;
#   - a source map, or a sourceMappingURL anywhere in a JS file (an inline map carries the full source);
#   - any JS of ours that isn't one of the bundle files allowed in tools/closed-source-allow.txt, or a bundle that
#     isn't minified (readable compiled JS);
#   - a src/ folder of ours, or a Dockerfile that copies a src/ path from the package (any form: JSON, lowercase,
#     continuation lines);
#   - a LICENSE that isn't exactly scripts/package-LICENSE.txt;
#   - an email address in our files that isn't allowed in tools/closed-source-emails.txt;
#   - a THIRD_PARTY_NOTICES that lists one of our own @orcie/* packages;
#   - a link to github.com/automapal/orcie (or any repo of ours but orcie-downloads), here or in the cask (--links).
# Third-party code under node_modules (except @orcie) is exempt; symlinks are followed.
set -u
# Private-repo links (lead): only github.com/automapal/orcie-downloads may appear (homebrew-orcie never matches this).
# `check-closed-source.sh --links <file>...` checks just that, for files outside the package such as the generated cask.
private_links() { grep -IohE 'github\.com/automapal/orcie[A-Za-z0-9_.-]*' "$@" 2>/dev/null | grep -vxE 'github\.com/automapal/orcie-downloads(\.git)?' | sort -u | head -3 | tr '\n' ' '; }
if [ "${1:-}" = "--links" ]; then
  shift; hits="$(private_links "$@")"
  if [ -n "$hits" ]; then echo "closed-source check: a link to a private repo: $hits(in $*)" >&2; exit 1; fi
  echo "closed-source check passed (links): $*"; exit 0
fi
pkg=${1:?package dir}
[ -d "$pkg" ] || { echo "not a directory: $pkg" >&2; exit 2; }
here="$(cd "$(dirname "$0")" && pwd)"
allow_js="${CLOSED_SOURCE_ALLOW:-$here/closed-source-allow.txt}"
allow_mail="${CLOSED_SOURCE_EMAILS:-$here/closed-source-emails.txt}"
licence="${CLOSED_SOURCE_LICENSE:-$here/../scripts/package-LICENSE.txt}"
fail=0
bad() { echo "closed-source check: $*" >&2; fail=1; }
globs() { grep -vE '^[[:space:]]*(#|$)' "$1" 2>/dev/null; }
matches() { local f=$1 g; while IFS= read -r g; do [ -n "$g" ] || continue; case "$f" in $g) return 0;; esac; done; return 1; }

# Our files: everything outside node_modules, plus node_modules/@orcie.
ours() { (cd "$pkg" && { find -L . -path ./node_modules -prune -o -type f -print; [ -d node_modules/@orcie ] && find -L node_modules/@orcie -type f -print; } | sed 's|^\./||'); }
ourdirs() { (cd "$pkg" && { find -L . -path ./node_modules -prune -o -type d -name src -print; [ -d node_modules/@orcie ] && find -L node_modules/@orcie -type d -name src -print; } | sed 's|^\./||'); }
list="$(ours)"
some() { head -5 | tr '\n' ' '; }

hits="$(grep -E '\.(ts|tsx|mts|cts)$' <<<"$list" | some)"
[ -n "$hits" ] && bad "TypeScript source or typings: $hits($(grep -cE '\.(ts|tsx|mts|cts)$' <<<"$list") in all)"
hits="$(grep -E '\.(c|h|cc|cpp|hpp)$' <<<"$list" | some)"
[ -n "$hits" ] && bad "C source: $hits"
hits="$(grep -E '\.map$' <<<"$list" | some)"
[ -n "$hits" ] && bad "source maps: $hits"

js="$(grep -E '\.(js|mjs|cjs)$' <<<"$list")"
# sourceMappingURL anywhere in the file (an inline data: map can sit far from the end).
hits="$(while IFS= read -r f; do [ -n "$f" ] && grep -qE '[#@][[:space:]]*sourceMappingURL=' "$pkg/$f" && echo "$f"; done <<<"$js" | some)"
[ -n "$hits" ] && bad "a sourceMappingURL (a map, inline or linked): $hits"
# Only the bundle files may be JS of ours.
allowed="$(globs "$allow_js")"
stray="$(while IFS= read -r f; do [ -n "$f" ] && ! matches "$f" <<<"$allowed" && echo "$f"; done <<<"$js")"
[ -n "$stray" ] && bad "JS that isn't an allowed bundle file (tools/closed-source-allow.txt): $(some <<<"$stray")($(wc -l <<<"$stray" | tr -d ' ') in all)"

# Each allowed bundle of ours must be minified (QA): no comment lines except licence ones (/*! //! @license @preserve),
# and an average line length of at least CLOSED_SOURCE_MIN_AVG (default 300) characters. Third-party files are exempt.
minavg="${CLOSED_SOURCE_MIN_AVG:-300}"
hits="$(while IFS= read -r f; do
  [ -n "$f" ] || continue; matches "$f" <<<"$allowed" || continue; [[ "$f" == */third-party/* ]] && continue
  awk -v min="$minavg" -v f="$f" '
    { n++; len += length($0) }
    /^[[:space:]]*(\/\/|\/\*|\*)/ && $0 !~ /(\/\*!|\/\/!|@license|@preserve)/ { c++ }
    END { if (c > 0) print f " (" c " comment lines)"; else if (n > 1 && len / n < min) print f " (average line " int(len / n) " < " min ")" }' "$pkg/$f"
done <<<"$js" | some)"
[ -n "$hits" ] && bad "a bundle that isn't minified: $hits"

hits="$(ourdirs | some)"
[ -n "$hits" ] && bad "a src/ folder: $hits"

# Dockerfiles: join continuation lines, any case, shell or JSON form; check every source argument (all but the last,
# which is the destination). COPY --from=<stage> copies inside the image and is skipped.
dsrc=""
for df in $(grep -E '(^|/)Dockerfile[^/]*$' <<<"$list"); do
  while IFS= read -r l; do
    grep -qiE -- '--from=' <<<"$l" && continue
    args="$(sed -E 's/^[[:space:]]*[A-Za-z]+[[:space:]]+//; s/--[a-zA-Z-]+=[^ ]+[[:space:]]+//g' <<<"$l" | tr -d '[],"')"
    for a in $(awk '{ for (i = 1; i < NF; i++) print $i }' <<<"$args"); do
      grep -qE '(^|/)src(/|$)' <<<"$a" && dsrc="$dsrc $df:$a"
    done
  done < <(sed -e ':a' -e '/\\$/N; s/\\\n/ /; ta' "$pkg/$df" | grep -iE '^[[:space:]]*(COPY|ADD)[[:space:]]')
done
[ -n "$dsrc" ] && bad "a Dockerfile copies a src/ path:$dsrc"

# LICENSE must be exactly the owner's package licence.
if [ ! -f "$licence" ]; then bad "the package licence to compare against is missing: $licence"
elif [ ! -f "$pkg/LICENSE" ]; then bad "the package has no LICENSE"
elif [ "$(shasum -a 256 < "$pkg/LICENSE")" != "$(shasum -a 256 < "$licence")" ]; then bad "LICENSE is not scripts/package-LICENSE.txt"
fi

# Email addresses in our text files, except the allowed ones. THIRD_PARTY_NOTICES keeps its authors' addresses (QA).
mails="$(globs "$allow_mail")"
hits="$(while IFS= read -r f; do [ -n "$f" ] && [ "$f" != THIRD_PARTY_NOTICES ] && grep -IohE '[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}' "$pkg/$f" 2>/dev/null; done <<<"$list" \
  | sort -u | while IFS= read -r m; do matches "$(tr 'A-Z' 'a-z' <<<"$m")" <<<"$mails" || echo "$m"; done | some)"
[ -n "$hits" ] && bad "an email address that isn't allowed (tools/closed-source-emails.txt): $hits"

# No link to a private repo anywhere in the package.
hits="$(cd "$pkg" && while IFS= read -r f; do [ -n "$f" ] && private_links "$f" | grep -q . && echo "$f: $(private_links "$f")"; done <<<"$list" | some)"
[ -n "$hits" ] && bad "a link to a private repo: $hits"

# THIRD_PARTY_NOTICES lists third parties only.
if [ -f "$pkg/THIRD_PARTY_NOTICES" ] && grep -q '@orcie/' "$pkg/THIRD_PARTY_NOTICES"; then bad "THIRD_PARTY_NOTICES lists one of our own @orcie packages"; fi

[ "$fail" = 0 ] && echo "closed-source check passed: $pkg"
exit $fail
