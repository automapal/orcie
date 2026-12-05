#!/usr/bin/env bash
# Tests for tools/check-provenance.sh, run by tools/local-ci.sh. Each case builds a throwaway repository.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; chk="$here/check-provenance.sh"
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
fails=0
g() { git -C "$t/r" -c user.name=t -c user.email=t@t "$@"; }
fresh() { rm -rf "$t/r"; git init -q -b main "$t/r"; mkdir -p "$t/r/docs/provenance"; printf -- '- old entry\n' > "$t/r/docs/PROVENANCE.md"
  printf 'rules\n' > "$t/r/docs/provenance/README.md"; g add -A; g commit -qm "start"; since=$(g rev-parse HEAD); }
commit() { g add -A; g commit -qm "$1"; }
expect() { # expect <0|1> <name> [base]
  local want="$1" name="$2" base="${3:-$since}"
  (cd "$t/r" && PROVENANCE_RULE_SINCE=$since "$chk" "$base" HEAD >/dev/null 2>&1); local got=$?; [ "$got" -ne 0 ] && got=1
  [ "$got" = "$want" ] || { echo "check-provenance test FAILED: $name (want $want, got $got)"; fails=1; }
}
fresh; printf -- '- new entry\n' >> "$t/r/docs/PROVENANCE.md"; commit "add a line"
expect 1 "a line appended to PROVENANCE.md"
fresh; sed -i.bak 's/old entry/old entry, corrected/' "$t/r/docs/PROVENANCE.md"; rm "$t/r/docs/PROVENANCE.md.bak"; commit "provenance: correct the old entry"
expect 0 "a marked correction"
fresh; sed -i.bak 's/old entry/old entry, corrected/' "$t/r/docs/PROVENANCE.md"; rm "$t/r/docs/PROVENANCE.md.bak"; commit "tidy"
expect 1 "an unmarked edit of an existing entry"
fresh; printf -- '- 2026-12-05, x: y\n' > "$t/r/docs/provenance/2026-12-05-qa-x.md"; commit "entry"
expect 0 "a new date-named file"
fresh; printf -- '- x\n' > "$t/r/docs/provenance/notes.md"; commit "entry"
expect 1 "a file in docs/provenance/ without the date name"
fresh; g checkout -qb side; printf 'a\n' > "$t/r/a"; commit "side work"; g checkout -q main; printf 'b\n' > "$t/r/b"; commit "main work"
g checkout -q side; g merge -q --no-commit main >/dev/null 2>&1; printf -- '- slipped in\n' >> "$t/r/docs/PROVENANCE.md"; g add -A; g commit -qm "merge main"
expect 1 "a line added by hand inside a merge" "$since"
fresh; first=$since; printf -- '- before the rule\n' >> "$t/r/docs/PROVENANCE.md"; commit "old style"; since=$(g rev-parse HEAD)
printf 'c\n' > "$t/r/c"; commit "after the rule"
expect 0 "lines added before the rule are not checked" "$first"
expect 0 "the whole history (root) skips commits before the rule" root
fresh; printf -- '- oops\n' >> "$t/r/docs/PROVENANCE.md"; commit "append by mistake"; mkdir -p "$t/r/docs/provenance"
printf -- '- oops\n' > "$t/r/docs/provenance/2026-12-05-x.md"; printf -- '- old entry\n' > "$t/r/docs/PROVENANCE.md"; commit "move it to its own file"
expect 0 "a line appended and later moved to its own file"
# Spec hash rule: the newest recorded spec hash (first hash on the newest SHA-256 line) must match docs/spec at HEAD.
hsum() { if command -v sha256sum >/dev/null 2>&1; then sha256sum; else shasum -a 256; fi; }
spec() { mkdir -p "$t/r/docs/spec"; printf '%s\n' "$1" > "$t/r/docs/spec/01-a.md"; printf 'readme\n' > "$t/r/docs/spec/README.md"; }
shash() { (cd "$t/r/docs/spec" && cat $(ls | LC_ALL=C sort) | hsum | cut -c1-64); }
fresh; spec one; printf -- '- spec content SHA-256 `%s`\n' "$(shash)" >> "$t/r/docs/PROVENANCE.md"; commit "provenance: correct; record the spec"
expect 0 "the spec matches its recorded hash"
spec two; commit "edit the spec"
expect 1 "a spec edit with no new hash line"
printf -- '- 2026-12-05, x: Spec content SHA-256 `%s`, was `%s`\n' "$(shash)" "$(printf 'one\nreadme\n' | hsum | cut -c1-64)" > "$t/r/docs/provenance/2026-12-05-x.md"; commit "record the new hash"
expect 0 "a spec edit with a new hash line (the first hash on the line counts)"
printf -- '- 2026-12-05, y: pins a tool, its SHA-256 `%064d`\n' 0 > "$t/r/docs/provenance/2026-12-05-y.md"; commit "pin a tool"
expect 0 "a later SHA-256 that pins a tool is not a spec hash"
fresh; spec one; commit "a spec, never recorded"
expect 1 "a spec with no hash on record"
[ "$fails" = 0 ] && echo "check-provenance tests passed (14)"
exit $fails
