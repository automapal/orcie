#!/bin/sh
# D58 evidence, read-only: compiles profiles with the host's apparmor_parser without loading anything (-Q -S) and shows that
# `userns,` is dropped under ABI 3.0 and kept under ABI 4.0. Run where apparmor_parser 4.x exists (Colima's VM:
# `colima ssh -- sh tools/apparmor/check-userns-abi.sh packages/browser/apparmor/orcie-browser` from the repo in your home).
set -eu
p=${1:?usage: check-userns-abi.sh <orcie-browser profile>}
d=$(mktemp -d); trap 'rm -rf "$d"' EXIT
sed 's|^abi <abi/4.0>,|abi <abi/3.0>,|' "$p" > "$d/v3"
grep -v '^  userns,$' "$d/v3" > "$d/v3-no-userns"
grep -v '^  userns,$' "$p" > "$d/v4-no-userns"
h() { apparmor_parser -Q -S "$1" | sha256sum | cut -c1-16; }
a=$(h "$d/v3"); b=$(h "$d/v3-no-userns"); c=$(h "$p"); e=$(h "$d/v4-no-userns")
echo "abi 3.0 with userns: $a, without: $b"
echo "abi 4.0 with userns: $c, without: $e"
[ "$a" = "$b" ] || { echo "unexpected: ABI 3.0 keeps userns; revisit D58"; exit 1; }
[ "$c" != "$e" ] || { echo "ABI 4.0 drops userns: the profile would not allow Chromium's sandbox"; exit 1; }
echo "ok: userns needs ABI 4.0, and the shipped profile keeps it"
