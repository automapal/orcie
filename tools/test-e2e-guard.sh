#!/usr/bin/env bash
# Tests for tools/e2e-guard.sh. Run by local-ci.sh.
set -uo pipefail
cd "$(dirname "$0")/.."
t="$(mktemp -d)"; trap 'rm -rf "$t"; kill "${p1:-0}" "${p2:-0}" 2>/dev/null || true' EXIT
fail() { echo "e2e-guard test FAILED: $*" >&2; exit 1; }
. tools/e2e-guard.sh
gd="$t/git"; mkdir "$gd"
sleep 60 & p1=$!   # a live "other run"
sleep 60 & p2=$!   # a live "release run"
# Nothing else running: the guard takes the lock, and releasing it removes it.
( e2e_guard "$gd" "$t/none" 2>/dev/null && [ -L "$gd/orcie-e2e.lock" ] && e2e_release && [ ! -e "$gd/orcie-e2e.lock" ] ) || fail "a lone run was refused or its lock not removed"
# Another live run in this checkout: refused, and its lock is left alone.
ln -s "$p1" "$gd/orcie-e2e.lock"
( e2e_guard "$gd" "" 2>"$t/err" ) && fail "a second e2e run in one checkout was allowed"
grep -q "another e2e run" "$t/err" || fail "no message for the second run"
[ "$(readlink "$gd/orcie-e2e.lock")" = "$p1" ] || fail "the other run's lock was disturbed"
# A lock whose process is gone is taken over.
rm "$gd/orcie-e2e.lock"; ln -s 999999 "$gd/orcie-e2e.lock"
( e2e_guard "$gd" "" 2>/dev/null ) || fail "a stale lock was not taken over"
rm -f "$gd/orcie-e2e.lock"
# A lock without a pid is refused, not guessed at.
ln -s "not-a-pid" "$gd/orcie-e2e.lock"
( e2e_guard "$gd" "" 2>/dev/null ) && fail "a lock without a pid was taken"
rm -f "$gd/orcie-e2e.lock"
# A release run holding its lock (pid in a file, or a symlink): refused; a stale release lock does not block.
echo "$p2" > "$t/rel"
( e2e_guard "$gd" "$t/rel" 2>"$t/err" ) && fail "e2e started while a release run holds the machine"
grep -q "release run" "$t/err" || fail "no message for the release run"
[ ! -e "$gd/orcie-e2e.lock" ] || fail "the run lock was left behind after a refusal for the release run"
rm "$t/rel"; ln -s "$p2" "$t/rel"
( e2e_guard "$gd" "$t/rel" 2>/dev/null ) && fail "a symlink release lock was ignored"
rm "$t/rel"; echo 999999 > "$t/rel"
( e2e_guard "$gd" "$t/rel" 2>/dev/null ) || fail "a stale release lock blocked the run"
# The release job running e2e itself (its pid is this shell's parent chain) is not refused.
rm -f "$gd/orcie-e2e.lock"; rm "$t/rel"; echo "$$" > "$t/rel"
( e2e_guard "$gd" "$t/rel" 2>/dev/null ) || fail "a release job running e2e itself was refused"
rm -f "$gd/orcie-e2e.lock"
# The default release lock is the one release-brew.sh writes, under the cache folder; the variable overrides it, and empty turns it off.
[ "$(unset ORCIE_RELEASE_LOCK; XDG_CACHE_HOME=/x e2e_release_lock_default)" = /x/orcie-release/release.pid ] || fail "wrong default release lock under XDG_CACHE_HOME"
[ "$(unset ORCIE_RELEASE_LOCK; unset XDG_CACHE_HOME; HOME=/h e2e_release_lock_default)" = /h/.cache/orcie-release/release.pid ] || fail "wrong default release lock under HOME"
[ "$(ORCIE_RELEASE_LOCK=/y e2e_release_lock_default)" = /y ] || fail "ORCIE_RELEASE_LOCK does not override"
[ -z "$(ORCIE_RELEASE_LOCK= e2e_release_lock_default)" ] || fail "an empty ORCIE_RELEASE_LOCK does not turn the check off"
grep -q 'e2e_release_lock_default' tools/e2e.sh || fail "e2e.sh does not use the default release lock"
echo "e2e-guard tests passed"
