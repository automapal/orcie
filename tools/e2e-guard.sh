# Sourced by tools/e2e.sh: refuses to start an e2e run while another run could trample it (lead and QA, 2026-12-08).
# Two runs in one checkout write the same packages/e2e/test-results folder; one deletes the other's trace files and a test
# fails with ENOENT, which looks like a flaky test. A release's local CI on the same machine loads it so hard that web tests
# time out (0.0.141). Both are refused here, with a message, instead of failing later.
#
# e2e_guard <git-dir> [release-lock]
#   <git-dir>      this worktree's git dir; the run lock is a symlink in it whose target is the owner's pid (the same scheme as
#                  tools/local-ci.sh), so a lock never exists without a pid, and a lock whose process is gone is taken over.
#   [release-lock] a path the release job holds while its local CI runs (a file holding its pid, or a symlink to it);
#                  ORCIE_RELEASE_LOCK sets it. Missing or stale: no release run is going.
# On success it holds the run lock and sets E2E_LOCK; the caller removes it on exit (e2e_release).
# Where release-brew.sh writes its pid while a release runs (the folder it already uses for kept logs). $HOME is expanded at run
# time, so no path of anyone's is in the repo. ORCIE_RELEASE_LOCK overrides it; an empty value turns the release check off.
e2e_release_lock_default() { printf '%s' "${ORCIE_RELEASE_LOCK-${XDG_CACHE_HOME:-${HOME:-/nonexistent}/.cache}/orcie-release/release.pid}"; }
e2e_pid_of() { # prints the pid held by a lock path (symlink target or file content), or nothing
  if [ -L "$1" ]; then readlink "$1" 2>/dev/null || true; elif [ -f "$1" ]; then head -n 1 "$1" 2>/dev/null || true; fi
}
e2e_alive() { case "$1" in ''|*[!0-9]*) return 1 ;; esac; kill -0 "$1" 2>/dev/null; }
e2e_ancestor() { # true when pid $1 is this process or one of its parents (the release job running e2e itself holds its own lock)
  _a=$$
  while [ -n "$_a" ] && [ "$_a" -gt 1 ] 2>/dev/null; do
    [ "$_a" != "$1" ] || return 0
    _a=$(ps -o ppid= -p "$_a" 2>/dev/null | tr -d ' ') || return 1
  done
  return 1
}
e2e_guard() {
  _gd="$1"; _rl="${2:-}"
  if [ -n "$_rl" ] && [ -e "$_rl" -o -L "$_rl" ]; then
    _rp=$(e2e_pid_of "$_rl")
    if e2e_alive "$_rp" && ! e2e_ancestor "$_rp"; then echo "e2e refused: a release run (pid $_rp, $_rl) is using this machine; start it when that run is done" >&2; return 1; fi
  fi
  E2E_LOCK="$_gd/orcie-e2e.lock"
  if ! ln -s "$$" "$E2E_LOCK" 2>/dev/null; then
    _op=$(readlink "$E2E_LOCK" 2>/dev/null || true)
    case "$_op" in ''|*[!0-9]*) echo "e2e refused: a lock without a pid is at $E2E_LOCK; if no run is going, remove it by hand" >&2; return 1 ;; esac
    if kill -0 "$_op" 2>/dev/null; then echo "e2e refused: another e2e run (pid $_op) is using this checkout and its test-results folder; wait for it, or use your own git worktree" >&2; return 1; fi
    rm -f "$E2E_LOCK"; ln -s "$$" "$E2E_LOCK" 2>/dev/null || { echo "e2e refused: could not take the lock ($E2E_LOCK)" >&2; return 1; }
  fi
}
e2e_release() { [ -z "${E2E_LOCK:-}" ] || { [ "$(readlink "$E2E_LOCK" 2>/dev/null || true)" != "$$" ] || rm -f "$E2E_LOCK"; }; }
