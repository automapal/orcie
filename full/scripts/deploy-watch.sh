#!/bin/bash
set -u
REPO="${ORCIE_REPO:-$(cd "$(dirname "$0")/.." && pwd)}"; ORCIE_DIR="${ORCIE_DIR:-$HOME/.orcie}"; mkdir -p "$ORCIE_DIR"
MODE_FILE="$ORCIE_DIR/deploy.mode"; APPROVED="$ORCIE_DIR/deploy.approved"; DEPLOYED="$ORCIE_DIR/deployed-sha"; LOG="$ORCIE_DIR/deploy.log"; LOCK="$ORCIE_DIR/deploy.lock"
GH="${ORCIE_DEPLOY_GH:-gh}"; NOTIFY="${ORCIE_DEPLOY_NOTIFY:-send_message}"; SLUG="${ORCIE_DEPLOY_REPO:-your-org/orcie}"; BRANCH="${ORCIE_DEPLOY_BRANCH:-main}"
RESTART="${ORCIE_DEPLOY_RESTART:-$REPO/cli/orcie restart --server}"; HEALTH="${ORCIE_DEPLOY_HEALTH:-http://127.0.0.1:${PORT:-8080}/healthz}"; ACTIVITY="${ORCIE_DEPLOY_ACTIVITY:-http://127.0.0.1:${PORT:-8080}/api/activity}"
IDLE_TIMEOUT="${ORCIE_DEPLOY_IDLE_TIMEOUT:-600}"; HEALTH_TIMEOUT="${ORCIE_DEPLOY_HEALTH_TIMEOUT:-60}"; TEST_CMD="${ORCIE_DEPLOY_TEST:-npm test}"
SAFE='^(docs/|server/test/|[^/]+\.md$|.*\.md$)'
MIN_SAFE="${ORCIE_DEPLOY_MIN_SAFE_SHA:-}"; SMOKE="${ORCIE_DEPLOY_SMOKE:-1}"

log() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*" >> "$LOG"; }
say() { log "$*"; "$NOTIFY" "#orcie" "deploy: $*" >/dev/null 2>&1 || true; }
mode=$(tr -d '[:space:]' < "$MODE_FILE" 2>/dev/null || true)
case "$mode" in ask|auto) ;; *) exit 0 ;; esac   # off by default

if ! mkdir "$LOCK" 2>/dev/null; then
  old=$(cat "$LOCK/pid" 2>/dev/null || true)
  if [ -n "$old" ] && kill -0 "$old" 2>/dev/null; then exit 0; fi
  rm -rf "$LOCK"; mkdir "$LOCK" 2>/dev/null || exit 0
fi
echo $$ > "$LOCK/pid"; trap 'rm -rf "$LOCK"' EXIT

cd "$REPO" || exit 1
git fetch -q origin "$BRANCH" 2>/dev/null || { log "fetch failed"; exit 0; }
target=$(git rev-parse "origin/$BRANCH") || exit 1
current=$(cat "$DEPLOYED" 2>/dev/null || git rev-parse HEAD)
[ "$target" = "$current" ] && exit 0
[ "$(cat "$ORCIE_DIR/deploy.failed" 2>/dev/null)" = "$target" ] && exit 0 # this exact commit already failed once: wait for a newer SHA, or a human removes deploy.failed
git merge-base --is-ancestor "$current" "$target" 2>/dev/null || { say "refused $target: not a fast-forward of the running $current"; exit 0; }
[ -z "$(git status --porcelain --untracked-files=no)" ] || { say "refused $target: the deploy checkout has local changes"; exit 0; }

prs=$("$GH" api "repos/$SLUG/commits/$target/pulls" --jq '[.[] | select(.merged_at != null and .base.ref == "'"$BRANCH"'")] | length' 2>/dev/null || echo 0)
[ "${prs:-0}" -ge 1 ] 2>/dev/null || { say "waiting: $target is not from a merged pull request"; exit 0; }
ci=$("$GH" api "repos/$SLUG/commits/$target/check-runs" --jq '[.check_runs[] | select(.name == "npm-test")] | map(.conclusion) | if length == 0 then "none" else (if all(. == "success") then "success" else "bad" end) end' 2>/dev/null || echo none)
case "$ci" in success) ;; none) log "waiting: no npm-test result yet for $target"; exit 0 ;; *) say "refused $target: npm-test is not green"; exit 0 ;; esac

needs_ok=0; [ "$mode" = ask ] && needs_ok=1
git diff --name-only "$current" "$target" | grep -Evq "$SAFE" && needs_ok=1 # any path outside the allow-list needs the owner
if [ "$needs_ok" = 1 ] && [ "$(cat "$APPROVED" 2>/dev/null | tr -d '[:space:]')" != "$target" ]; then
  [ "$(cat "$ORCIE_DIR/deploy.asked" 2>/dev/null)" = "$target" ] || { echo "$target" > "$ORCIE_DIR/deploy.asked"; say "$target is ready and needs the owner's OK. Only a message from the owner in #orcie saying 'deploy $target' counts; copy that SHA exactly into $APPROVED. An agent must not approve its own change."; }
  exit 0
fi
[ "$needs_ok" = 1 ] && rm -f "$APPROVED" # single use means single attempt: a failed deploy is not retried on the same OK

tmp=$(mktemp -d "${TMPDIR:-/tmp}/orcie-deploy.XXXXXX"); git worktree add -q --detach "$tmp/wt" "$target" 2>/dev/null || { say "refused $target: cannot create a test worktree"; rm -rf "$tmp"; exit 0; }
( cd "$tmp/wt" && ORCIE_DIR="$tmp/state" HOME="$tmp" env -u ORCIE_SERVER -u PORT -u ORCIE_AGENT_PORT -u ORCIE_API_PORT -u ORCIE_DB $TEST_CMD >"$tmp/test.out" 2>&1 ); rc=$?
git worktree remove --force "$tmp/wt" 2>/dev/null; rm -rf "$tmp"
[ $rc -eq 0 ] || { say "refused $target: npm test failed in the temp worktree"; exit 0; }

tok=$(tr -d '[:space:]' < "$ORCIE_DIR/api-token" 2>/dev/null || true); waited=0
while :; do
  busy=$(curl -s --max-time 5 ${tok:+-H "Authorization: Bearer $tok"} "$ACTIVITY" 2>/dev/null | grep -c '"agent"' || true)
  [ "${busy:-0}" -eq 0 ] && break
  [ $waited -ge "$IDLE_TIMEOUT" ] && { say "waiting: agents stayed busy for ${IDLE_TIMEOUT}s, will retry $target later"; exit 0; }
  sleep 5; waited=$((waited + 5))
done

prev="$current"; echo "$prev" > "$ORCIE_DIR/deploy.previous"
safe_prev=1; minsha=$(git rev-parse -q --verify "$MIN_SAFE^{commit}" 2>/dev/null || true)
[ -n "$minsha" ] && ! git merge-base --is-ancestor "$minsha" "$prev" 2>/dev/null && safe_prev=0 # the running commit is older than the first one with authorization
if [ "$safe_prev" = 0 ] && [ -n "${ORCIE_PUBLIC_HOST:-}" ]; then say "refused $target: the running commit is older than the minimum safe SHA ($MIN_SAFE) and a public host is configured"; exit 0; fi
git merge -q --ff-only "$target" 2>/dev/null || { say "refused $target: fast-forward failed"; exit 0; }
log "deploying $prev -> $target"; $RESTART >/dev/null 2>&1
healthy() { for _ in $(seq 1 "$HEALTH_TIMEOUT"); do curl -s -o /dev/null --max-time 3 -w '%{http_code}' "$HEALTH" 2>/dev/null | grep -q '^200$' && return 0; sleep 1; done; return 1; }
code() { curl -s -o /dev/null --max-time 5 -w '%{http_code}' "$@" 2>/dev/null; }
smoke() { [ "$SMOKE" = 1 ] || return 0; local base="${HEALTH%/healthz}"
  [ "$(code "$base/api/state")" = 401 ] && [ "$(code "$base/api/me")" = 401 ] && [ "$(code -X POST -H 'content-type: application/json' -H "origin: $base" -d '{}' "$base/auth/stub")" = 404 ]; }
if healthy && smoke; then echo "$target" > "$DEPLOYED"; say "deployed $target (was $prev)"; exit 0; fi
echo "$target" > "$ORCIE_DIR/deploy.failed"
if [ "$safe_prev" = 0 ]; then say "FAILED $target and the previous commit $prev is older than the minimum safe SHA ($MIN_SAFE): NOT rolling back to code without authorization. Needs a human now"; exit 0; fi
git reset -q --hard "$prev" 2>/dev/null; $RESTART >/dev/null 2>&1; echo "$prev" > "$DEPLOYED"
if healthy; then say "FAILED $target (health or auth smoke check); rolled back to $prev and it is healthy"; else say "FAILED $target AND the rollback to $prev is not healthy: needs a human now"; fi
exit 0
