#!/usr/bin/env bash
# Tests for tools/check-content.sh's invisible-character rule (QA on #77), run by tools/local-ci.sh. Each case builds a throwaway
# repository. The characters are made with printf byte escapes, so this file holds none of them literally.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; chk="$here/check-content.sh"
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
# The release script exports GIT_AUTHOR_*/GIT_COMMITTER_*, which beat `-c user.name`: drop them so each case commits as its own author.
unset GIT_AUTHOR_NAME GIT_AUTHOR_EMAIL GIT_COMMITTER_NAME GIT_COMMITTER_EMAIL
fails=0
g() { git -C "$t/r" -c user.name=t -c user.email=t@t "$@"; }
fresh() { rm -rf "$t/r"; git init -q -b main "$t/r"; printf 'start\n' > "$t/r/a.txt"; g add -A; g commit -qm start; base=$(g rev-parse HEAD); }
case_() { # case_ <0|1> <name> <path> <printf format for the file's content>
  local want="$1" name="$2" path="$3"; fresh; mkdir -p "$t/r/$(dirname "$path")"; printf "$4" > "$t/r/$path"; g add -A; g commit -qm "[t] change" -m "Agent: t"
  (cd "$t/r" && "$chk" "$base" HEAD >/dev/null 2>&1); local got=$?; [ "$got" -ne 0 ] && got=1
  [ "$got" = "$want" ] || { echo "check-content test FAILED: $name (want $want, got $got)"; fails=1; }
}
case_ 1 "right-to-left override (U+202E)" src/a.ts 'const s = "a\xe2\x80\xaeb";\n'
case_ 1 "zero-width space (U+200B) in a test folder" packages/x/test/a.test.ts 'it("a\xe2\x80\x8bb");\n'
case_ 1 "first strong isolate (U+2068)" src/b.ts '// x\xe2\x81\xa8y\n'
case_ 1 "Arabic letter mark (U+061C)" src/c.ts '"\xd8\x9c"\n'
case_ 1 "soft hyphen (U+00AD)" docs/d.md 'in\xc2\xadvisible\n'
case_ 1 "a BOM (U+FEFF)" src/e.ts '\xef\xbb\xbfexport {};\n'
case_ 0 "the same characters as \\\\u escapes" src/f.ts 'const re = /[\\\\u200b-\\\\u200f\\\\u202a-\\\\u202e\\\\u2066-\\\\u2069\\\\ufeff]/g;\n'
case_ 0 "visible non-ASCII text (em dash, accents, CJK, emoji)" src/g.ts '// a \xe2\x80\x94 caf\xc3\xa9 \xe6\x97\xa5\xe6\x9c\xac \xf0\x9f\xa4\x96\n'
case_ 0 "a binary file holding the same bytes" img/h.bin '\x00\x01\xe2\x80\xae\x00'
agentcase() { # agentcase <0|1> <name> <author> <commit message>
  local want="$1" name="$2"; fresh; printf 'x\n' > "$t/r/b.txt"; g add -A
  git -C "$t/r" -c user.name="$3" -c user.email=t@t commit -qm "$4"
  (cd "$t/r" && "$chk" "$base" HEAD >/dev/null 2>&1); local got=$?; [ "$got" -ne 0 ] && got=1
  [ "$got" = "$want" ] || { echo "check-content test FAILED: $name (want $want, got $got)"; fails=1; }
}
agentcase 1 "a commit naming no agent" "automapal-dev" "[automapal-dev] change"
agentcase 0 "a commit with an Agent trailer and its prefix" "automapal inc" "$(printf '[automapal-lead] change\n\nAgent: automapal-lead')"
agentcase 1 "an Agent trailer without the subject prefix" "automapal inc" "$(printf 'change\n\nAgent: automapal-lead')"
agentcase 1 "a prefix naming another agent" "automapal inc" "$(printf '[automapal-qa-security] change\n\nAgent: automapal-lead')"
agentcase 0 "an orcie agent's commit with its prefix" "orcie-backend-dev (orcie agent)" "[orcie-backend-dev] change"
agentcase 1 "an orcie agent's commit without its prefix" "orcie-backend-dev (orcie agent)" "change"
agentcase 0 "a squash with two Agent trailers, prefixed with the first" "automapal inc" "$(printf '[automapal-frontend-dev] change\n\nAgent: automapal-frontend-dev\nAgent: orcie-backend-dev-2')"
agentcase 0 "a squash with two Agent trailers, prefixed with the second" "automapal inc" "$(printf '[orcie-backend-dev-2] change\n\nAgent: automapal-frontend-dev\nAgent: orcie-backend-dev-2')"
agentcase 1 "a squash with two Agent trailers, prefixed with neither" "automapal inc" "$(printf '[automapal-lead] change\n\nAgent: automapal-frontend-dev\nAgent: orcie-backend-dev-2')"
[ "$fails" = 0 ] && echo "check-content tests passed (18)"
exit $fails
