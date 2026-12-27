#!/usr/bin/env bash
# Cut a Homebrew release of one commit on main, only when that commit passes the full local CI here (D50).
#   scripts/release-brew.sh [--no-npm] [--force] [<commit>]     (no commit: the tip of main; --force only lifts a "do not release" hold)
#   --no-npm: no npm tarball (D121), only for an emergency re-release of a commit from before npm packaging; said in the log.
# Needs push access to the releases repo and the tap. Prints what it did, or why it did nothing.
set -euo pipefail
# --no-npm may come first; the rest of the arguments are read as before.
no_npm=0; if [ "${1:-}" = "--no-npm" ]; then no_npm=1; shift; fi
cd "$(dirname "${BASH_SOURCE[0]}")/.."
REL_REPO="automapal/orcie-releases"; TAP_REPO="automapal/homebrew-tap"; SRC_REPO="automapal/orcie"
export GIT_AUTHOR_NAME="automapal inc" GIT_AUTHOR_EMAIL="automapal.dev@gmail.com" GIT_COMMITTER_NAME="automapal inc" GIT_COMMITTER_EMAIL="automapal.dev@gmail.com"
work="$(mktemp -d)"
# The release lock for tools/e2e.sh's guard (af611e2e): while a release runs here, nobody else's e2e starts on this Mac,
# since two full suites at once made 0.0.141's local CI time out. This run's own e2e is a descendant of $$, so it goes ahead.
# ORCIE_RELEASE_LOCK names another file; set empty, no lock is written. The file is removed on exit only while it is still ours.
rel_lock="${ORCIE_RELEASE_LOCK-${XDG_CACHE_HOME:-$HOME/.cache}/orcie-release/release.pid}"
if [ -n "$rel_lock" ]; then mkdir -p "$(dirname "$rel_lock")"; echo "$$" > "$rel_lock"; fi
trap 'if [ -n "$rel_lock" ] && [ "$(cat "$rel_lock" 2>/dev/null)" = "$$" ]; then rm -f "$rel_lock"; fi; rm -rf "$work"' EXIT
# Paths printed to the log or the room show ~ for the home folder: never the machine's user name (rule 6, lead).
tilde() { local t='~'; printf '%s' "${1/#$HOME/$t}"; }
# Log lines shown on a refusal: indented, with the home folder as ~ (QA: vitest errors carry absolute paths).
shown() { sed "s|$HOME|~|g; s/^/  /"; }

git fetch -q origin main

gh repo clone "$REL_REPO" "$work/rel" -- -q
last_src="$(cd "$work/rel" && git log -1 --format=%s | sed -n 's/.*from [^ ]* \([0-9a-f]\{7\}\).*/\1/p')"
last_ver="$(cd "$work/rel" && git tag --list 'v*' --sort=-v:refname | head -1)"; last_ver="${last_ver#v}"

# Which commit ships (lead, after 0.0.36 and 0.0.38 went out from commits nobody chose): exactly one, never a fallback.
#   - Given a commit (`release-brew.sh <commit>`), that commit; it must be on main.
#   - Given none, the tip of main as it is now.
want="${1:-}"; [ "$want" = "--force" ] && want="${2:-}"
if [ -n "$want" ]; then
  sha="$(git rev-parse -q --verify "$want^{commit}" 2>/dev/null || true)"
  if [ -z "$sha" ]; then echo "No commit '$want' here; not releasing."; exit 1; fi
  if ! git merge-base --is-ancestor "$sha" origin/main; then echo "${sha:0:7} is not on main; not releasing."; exit 1; fi
else
  sha="$(git rev-parse origin/main)"
fi
short="${sha:0:7}"
if [ -n "$last_src" ] && [ "$short" = "$last_src" ]; then echo "$short is already released as ${last_ver}; nothing new."; exit 0; fi
if [ -n "$last_src" ] && git merge-base --is-ancestor "$sha" "$(git rev-parse "$last_src")" 2>/dev/null; then echo "$short is older than the last release ($last_ver, $last_src); not releasing."; exit 1; fi
# A push that must not ship yet has a line in its message that starts with "do not release"; a later push with a line
# starting "release ok" lifts it. The newest such line in the range decides. Only a line's start counts, so a message
# that merely mentions the phrase mid-sentence does not hold anything.
range="${last_src:+$last_src..}$sha"
marker="$(git log --format='%B' "$range" 2>/dev/null | grep -i -m1 -E '^[[:space:]]*(do not release|release ok)' || true)"
if grep -qi 'do not release' <<<"$marker" && [ "${1:-}" != "--force" ]; then echo "Held: a push since the last release says 'do not release'."; exit 0; fi

# D50 (GitHub Actions are off, owner's answer to request #12): the commit is checked here, on a clean copy of exactly that
# commit, by the full local suite. Both must pass, and neither allows a skip; --force does not skip this.
#   - tools/local-ci.sh of the release commit itself, with e2e (safety scan, clean install, build,
#     typecheck, unit tests, codegen diff, Python conformance, strict Playwright);
#   - tools/local-ci-docker.sh from this checkout, on that commit (hook test, Codex gate, Codex image, release package).
#   The local suite may come from the Mac CI ledger instead of a fresh run (docs/qa/ci-ledger.md, lead and QA 2026-12-05):
#   only a pass recorded by local-ci.sh on this macOS host, with e2e, for exactly this commit, within 2 hours, with the same
#   OS, Node, package-lock.json and tools/versions.env. The Docker job always runs fresh, side by side with the local one.
#   Where the local pass came from is printed and written into the release commit and the tag.
# Each must end with its pass line naming this commit. A commit from before D50 has no tools/local-ci.sh: not releasing.
git worktree add -q --detach "$work/check" "$sha"
if [ ! -x "$work/check/tools/local-ci.sh" ]; then git worktree remove --force "$work/check"; echo "$short has no tools/local-ci.sh (from before D50); not releasing."; exit 1; fi
# Owner (2026-12-05, "can releases be faster?"): the two jobs are independent (the Docker job checks out the commit itself),
# so they run side by side; the release waits for both and reads both pass lines exactly as before.
# Owner 2026-12-17 ("instant fix, instant update"; AGENTS rule 10): with ORCIE_RELEASE_FAST=1 (the autorelease sets it) a
# release ships on the safety scan, clean install, build, typecheck and unit tests of local-ci.sh. The Docker job, the e2e
# suite and the live browser check move to tools/nightly-ci.sh, which reports and never holds. The Mac hook-run record
# below still holds a release that changes what the hook depends on.
fast="${ORCIE_RELEASE_FAST:-0}"
docker_note="Docker CI fresh run"; [ "$fast" = 1 ] && docker_note="fast release: Docker, e2e and live view run nightly"
docker_pid=""
if [ "$fast" != 1 ]; then tools/local-ci-docker.sh "$sha" > "$work/docker-ci.log" 2>&1 & docker_pid=$!; fi
# The Mac CI ledger (docs/qa/ci-ledger.md; lead's and QA's conditions): a full local-ci.sh pass with e2e for exactly this
# commit, recorded on this macOS host within 2 hours, with the same OS, Node, lockfile and tools/versions.env, stands in for
# a fresh local run. Anything else, or no such line, runs local CI here as before. The Docker job above always runs.
if ledger="$(tools/ci-ledger.sh lookup "$sha" 7200 2>/dev/null)"; then
  local_src="ledger, recorded ${ledger%%$'\t'*}"; printf '%s\n' "${ledger#*$'\t'}" > "$work/local-ci.log"
else
  local_src="fresh run"
  # Its e2e server stays off the ports a running Orcie uses here (8088 and its listeners), as a busy port fails the run.
  e2e=1; [ "$fast" = 1 ] && e2e=0
  # The release's own switches must not reach the tests: release-live-host.test.ts runs release-brew.sh itself and expects the
  # full gates (0.1.120 was held when ORCIE_RELEASE_FAST leaked in).
  ( cd "$work/check" && env -u ORCIE_RELEASE_FAST -u ORCIE_MIRROR_DEST ORCIE_CI_E2E=$e2e ORCIE_PORT=18188 ORCIE_EXTERNAL_PORT=17891 ORCIE_PEER_PORT=17893 tools/local-ci.sh ) > "$work/local-ci.log" 2>&1 || true
fi
# D60/D69 (lead): the live browser check on this host's engine (CI's engine can't load the orcie-browser profile), for the
# release commit. A red line refuses the release. It needs the commit's packages installed and built: a fresh local-ci run
# did both; after a ledger pass this worktree has neither.
live_rc=0
if [ "$fast" = 1 ]; then echo "browser-live (host) passed $sha (skipped: fast release, nightly runs it)" > "$work/live-host.log"; else
( cd "$work/check" && { [ -d node_modules ] || npm ci --silent >/dev/null 2>&1; } && { [ -f packages/contract/dist/src/index.js ] || npm run build >/dev/null 2>&1; } \
  && bash tools/browser-live-host.sh ) > "$work/live-host.log" 2>&1 || live_rc=$?   # set -e: a red run must reach the refusal
fi
# Keep a red run's whole log at once (QA): a CI failure below refuses first, and the log would go with $work.
live_keep="${XDG_CACHE_HOME:-$HOME/.cache}/orcie-release/$short-live-host.log"
if [ "$live_rc" != 0 ] || ! grep -q "^browser-live (host) passed $sha" "$work/live-host.log"; then mkdir -p "${live_keep%/*}"; cp "$work/live-host.log" "$live_keep"; fi
git worktree remove --force "$work/check"
[ -n "$docker_pid" ] && { wait "$docker_pid" || true; }
if [ "$fast" = 1 ]; then
  # Fast: the local line alone, with or without e2e; nothing from Docker is read.
  if ! tail -1 "$work/local-ci.log" | grep -qE "^local CI passed $sha( |$)"; then
    keep="${XDG_CACHE_HOME:-$HOME/.cache}/orcie-release"; mkdir -p "$keep"; cp "$work/local-ci.log" "$keep/$short-local-ci.log"
    echo "$short: local CI did not pass; not releasing. Full log: $(tilde "$keep/$short-local-ci.log")"
    echo "  Failing lines:"; grep -nE '(^| )(FAIL|FAILED|✘|×)( |$)|Test Files .*failed|Tests .*failed|ERR!|error TS|local CI FAILED' "$keep/$short-local-ci.log" | grep -v 'getContext' | head -20 | shown
    echo "  Last lines:"; tail -15 "$work/local-ci.log" | shown; exit 1
  fi
  echo "local CI passed $sha (fast release: units and typecheck; docker, e2e and live view run nightly)" > "$work/docker-ci.log"
  echo "$short: $(tail -1 "$work/local-ci.log") [local: $local_src; fast release]"
  strict="$sha"
else
# The first check only decides whether to go on: 0, or 3 for a flagged line that still needs the docker line below.
rc=0; tools/check-pass-lines.sh "$sha" "$work/local-ci.log" >/dev/null || rc=$?
if [ "$rc" != 0 ] && [ "$rc" != 3 ]; then
  keep="${XDG_CACHE_HOME:-$HOME/.cache}/orcie-release"; mkdir -p "$keep"; cp "$work/local-ci.log" "$keep/$short-local-ci.log"
  echo "$short: local CI did not pass; not releasing. Full log: $(tilde "$keep/$short-local-ci.log")"
  [ -f "$live_keep" ] && { [ "$live_rc" != 0 ] || ! grep -q "^browser-live (host) passed $sha" "$work/live-host.log"; } && echo "  The live browser check was red too: $(tilde "$live_keep")"
  echo "  Failing lines:"; grep -nE '(^| )(FAIL|FAILED|✘|×)( |$)|Test Files .*failed|Tests .*failed|ERR!|error TS|local CI FAILED' "$keep/$short-local-ci.log" | grep -v 'getContext' | head -20 | shown
  echo "  Last lines:"; tail -15 "$work/local-ci.log" | shown; exit 1
fi
if ! tools/check-pass-lines.sh "$sha" "$work/local-ci.log" "$work/docker-ci.log" >/dev/null; then
  echo "$short: the Docker and Codex jobs did not pass; not releasing. Last lines:"; tail -15 "$work/docker-ci.log" | shown
  [ -f "$live_keep" ] && { [ "$live_rc" != 0 ] || ! grep -q "^browser-live (host) passed $sha" "$work/live-host.log"; } && echo "  The live browser check was red too: $(tilde "$live_keep")"
  exit 1
fi
if [ "$live_rc" != 0 ] || ! grep -q "^browser-live (host) passed $sha" "$work/live-host.log"; then
  echo "$short: the live browser check on this host did not pass; not releasing. Full log: $(tilde "$live_keep")"
  echo "  Last lines:"; tail -8 "$work/live-host.log" | shown; exit 1
fi
echo "$short: $(tail -1 "$work/local-ci.log") [local: $local_src]; $(tail -1 "$work/docker-ci.log")"
# Owner 2026-12-22: a run that reran failed test files alone (ORCIE_CI_RERUN_FAILED=1) names them; the release note carries the line.
grep -m1 '^local CI reran alone and passed:' "$work/local-ci.log" || true
grep "^browser-live (host) passed" "$work/live-host.log"
# Both passed in full (the hook test included), so the commit counts as fully green for the vault gate below.
strict="$sha"
fi

# The vault gate (lead's rule). The vault counts as on unless the server source at the release commit defines it exactly
# once, as the literal line `export const VAULT_ENABLED = false;` (any other definition, or none, counts as on). When on:
# - that commit's whole local CI (hook test included) must have passed, and
# - a commit saying "Mac hook run passed" (made after the real-login run on the Mac is posted in #automapal) must be the
#   last change to what the hook depends on (packages/agent/, packages/browser/ and packages/connectors/ (AGENTS.md rule 5; connectors added for #642 slice 3 [automapal-orcie-be-2]): hook script, managed settings, Dockerfile with the pinned
#   CLI; and any vault file in the server), or come after it.
# Otherwise nothing ships, and --force does not skip this.
defs="$(git grep -h 'VAULT_ENABLED[[:space:]]*[:=]' "$sha" -- packages/server/src 2>/dev/null | grep -v '^[[:space:]]*//' || true)"
if [ "$(printf '%s' "$defs" | sed 's/[[:space:]]*$//')" != "export const VAULT_ENABLED = false;" ]; then
  if ! grep -qx "$sha" <<<"$strict"; then echo "Held: the vault counts as on at $short, and its local CI (with the hook test) is not fully green."; exit 0; fi
  dep="$(git log -1 --format=%H "$sha" -- packages/agent packages/browser packages/connectors packages/server/src/domain/connector-sidecars.ts packages/server/src/domain/mcp-connectors.ts ':(glob)packages/server/src/**/*vault*' packages/server/src/domain/redact.ts packages/server/src/domain/scrub-tokens.ts packages/server/src/domain/conversation-router.ts packages/server/src/domain/activity.ts packages/server/src/domain/agent-tools.ts packages/server/src/adapters/sqlite-activity.ts packages/server/src/adapters/model-proxy.ts packages/contract/src/vault.ts packages/contract/src/reminders.ts)"
  # A record counts only by the commit it names. Lines saying "hook run passed" in commit messages on main up to the
  # release commit name the commit(s) that were tested; the release is covered only if one of those commits contains the
  # last hook change (dep). Where a record commit sits proves nothing: 0.0.90 and 0.0.91 went out on records whose runs
  # were on older code. Read first, then match (pipefail and an early-exiting grep).
  recs="$(git log --format='%s%n%b' -n 400 "$sha" 2>/dev/null | grep -i 'hook run passed' || true)"
  covered=""
  for t in $(grep -oE '\b[0-9a-f]{7,40}\b' <<<"$recs" | sort -u); do
    full="$(git rev-parse -q --verify "$t^{commit}" 2>/dev/null || true)"
    [ -n "$full" ] || continue
    if git merge-base --is-ancestor "$dep" "$full" && git merge-base --is-ancestor "$full" "$sha"; then covered="$t"; break; fi
  done
  if [ -z "$dep" ] || [ -z "$covered" ]; then
    echo "Held: the vault counts as on at $short; no recorded Mac hook run names a commit that contains ${dep:0:7}. Run it and record it."; exit 0
  fi
  echo "Hook gate: the Mac hook run on $covered covers the last hook change ${dep:0:7}."
fi

IFS=. read -r ma mi pa <<<"${last_ver:-0.0.0}"; ver="$ma.$mi.$((pa + 1))"
# ORCIE_RELEASE_VERSION (owner, 2026-12-09: "release 0.1.0"): a milestone version instead of the next patch. It must be
# x.y.z and newer than the last tag, so a typo can never release an older or duplicate version.
if [ -n "${ORCIE_RELEASE_VERSION:-}" ]; then
  if ! printf '%s' "$ORCIE_RELEASE_VERSION" | grep -Eq '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'; then
    echo "Refusing: ORCIE_RELEASE_VERSION must be x.y.z, got '$ORCIE_RELEASE_VERSION'." >&2; exit 1
  fi
  newest="$(printf '%s\n%s\n' "${last_ver:-0.0.0}" "$ORCIE_RELEASE_VERSION" | sort -V | tail -1)"
  if [ "$ORCIE_RELEASE_VERSION" = "${last_ver:-0.0.0}" ] || [ "$newest" != "$ORCIE_RELEASE_VERSION" ]; then
    echo "Refusing: ORCIE_RELEASE_VERSION $ORCIE_RELEASE_VERSION is not newer than the last release ${last_ver:-0.0.0}." >&2; exit 1
  fi
  ver="$ORCIE_RELEASE_VERSION"
fi

git worktree add -q --detach "$work/src" "$sha"
( cd "$work/src" && scripts/package-release.sh "$ver" "$work/pkg" >/dev/null )
rm -rf "$work/pkg/.git"
# Every package is checked before it ships (lead's rule): no data, tokens or test files, the content scan, and no test
# controls or fake provider by default. Uses the check from the commit being released. --force does not skip it.
if ! "$work/src/tools/check-release-package.sh" "$work/pkg"; then echo "The package for $short failed its check; not releasing."; exit 1; fi
# D121 (owner: brew stays alongside npm): the npm tarball from this same build, same version and RELEASE, before anything is
# pushed. It is kept here, not published (that needs the public repo and the owner's npm token). It must match the brew
# release file for file (tools/check-npm-matches-release.sh); package-npm.sh runs the release check on it again.
printf '%s\n%s\n' "$ver" "$sha" > "$work/pkg/RELEASE"
npm_tgz=""
if [ "$no_npm" = 1 ]; then echo "note: --no-npm: no npm package for $ver (emergency re-release)."
else
if [ ! -x "$work/src/tools/check-npm-matches-release.sh" ]; then echo "$short has no npm packaging (from before D121); not releasing. An emergency re-release of it: --no-npm."; exit 1; fi
npm_tgz="$("$work/src/scripts/package-npm.sh" --from "$work/pkg" "$ver" "$work/npm")" || { echo "The npm package for $short could not be made; not releasing."; exit 1; }
"$work/src/tools/check-npm-matches-release.sh" "$work/pkg" "$npm_tgz" || { echo "The npm package for $short does not match the brew release; not releasing."; exit 1; }
npm_keep="${XDG_CACHE_HOME:-$HOME/.cache}/orcie-release/npm"; mkdir -p "$npm_keep"; cp "$npm_tgz" "$npm_keep/"
rm -rf "$work/npm"
fi
( cd "$work/rel" && git rm -rq . && cp -R "$work/pkg/." . && printf '%s\n%s\n' "$ver" "$sha" > RELEASE \
  && git add -A && git commit -q -s -m "orcie $ver (built from $SRC_REPO $short)" -m "CI: local CI from $local_src; $docker_note." \
  && git tag "v$ver" && git push -q origin HEAD:main "v$ver" )
# install.sh comes from the package (package-release.sh), stamped with this version as its mirror floor (D139(b)).
# The cask pins the release commit as well as the tag: Homebrew refuses the download if the tag was moved since.
rel_sha="$(cd "$work/rel" && git rev-parse HEAD)"
# #643 step 5: the release is the single binaries and their .sha256 (tools/release-binaries.sh, from the bundled package): Linux
# x64 and arm64, and on a Mac the darwin ones (step 2). The package tarball is attached only for older installers (#1207, below).
# No Linux binaries (an older commit, or a failure): no GitHub release files and no mirror upload, since install.sh would find
# nothing to install; a note says to make them by hand. [automapal-orcie-be-4]
bin_files=()
if [ -x "$work/src/tools/release-binaries.sh" ]; then
  # Never a test build (ORCIE_TEST_BUILD is for tools/linux-install-e2e.sh only), whatever this shell has set.
  env -u ORCIE_TEST_BUILD -u ORCIE_SEA_TEST_BUILD "$work/src/tools/release-binaries.sh" "$ver" "$sha" "$work/pkg" "$work/bin" 2>&1 | shown \
    || echo "note: tools/release-binaries.sh $ver failed."
  for p in linux-x64 linux-arm64 darwin-x64 darwin-arm64; do
    if [ -f "$work/bin/orcie-$ver-$p" ] && [ -f "$work/bin/orcie-$ver-$p.sha256" ]; then bin_files+=("bin/orcie-$ver-$p" "bin/orcie-$ver-$p.sha256"); fi
  done
fi
# #643 step 5: the release is the single binaries (the package only for old installers, #1207). The notes name the binaries
# actually attached (bin_files, less the .sha256 files), so a release built on a Mac lists its darwin ones and a partial set is never overstated. [automapal-orcie-be-2]
# [automapal-orcie-be-4]
bin_names=""
for f in ${bin_files[@]+"${bin_files[@]}"}; do case "$f" in *.sha256) ;; *) bin_names="${bin_names:+$bin_names, }${f#bin/}" ;; esac; done
bin_note="The single binaries ($bin_names), each with its .sha256, are what the installer downloads. orcie-$ver.tar.gz is attached only so that installers from 0.1.302 or older can find this release; they then install the single binary too. See INSTALL.md."
have_linux=1
for p in linux-x64 linux-arm64; do case " ${bin_files[*]-} " in *" bin/orcie-$ver-$p "*) ;; *) have_linux="" ;; esac; done
# D86: install.sh downloads this machine's binary and its required sha256, and LATEST for the newest version.
# #1207 [automapal-orcie-be-4]: the package orcie-$ver.tar.gz (the release checkout, as before 0.1.303) and its .sha256 are made
# and attached again, for installers from 0.1.302 or older: they need orcie-$ver.tar.gz.sha256 here (and the package's line in the
# mirror's SHA256SUMS) before they look for the binary, so 0.1.303 without it couldn't be reached by any older Linux install.
# They install the binary when there is one; the current install.sh never fetches the package. publish-mirror takes it from assets/.
if [ -n "$have_linux" ]; then
  ( cd "$work" && mkdir -p "assets/orcie-$ver" && (cd rel && git archive HEAD) | tar -x -C "assets/orcie-$ver" \
    && COPYFILE_DISABLE=1 tar --no-xattrs -czf "assets/orcie-$ver.tar.gz" -C assets "orcie-$ver" && rm -rf "assets/orcie-$ver" \
    && (cd assets && shasum -a 256 "orcie-$ver.tar.gz" > "orcie-$ver.tar.gz.sha256") \
    && echo "$ver" > assets/LATEST \
    && gh release create "v$ver" --repo "$REL_REPO" --verify-tag --latest --title "orcie $ver" --notes "Built from $SRC_REPO $short. $bin_note" \
         assets/LATEST "assets/orcie-$ver.tar.gz" "assets/orcie-$ver.tar.gz.sha256" "${bin_files[@]}" >/dev/null ) \
    || echo "note: the GitHub release files for v$ver (Linux install) weren't made; make them by hand."
else echo "note: no single Linux binaries for $ver, so no GitHub release files and no mirror upload (install.sh would find nothing): run tools/release-binaries.sh $ver by hand, then gh release create and tools/publish-mirror.sh."; fi
# D139(b): the same files on the Orcie mirror, signed with the release key from this Mac's keychain (tools/publish-mirror.sh:
# a 0600 temp file for this run only; ORCIE_MIRROR_DEST names the mirror folder). A failure never undoes the release above.
# The binaries are copied beside LATEST; publish-mirror checks each against its .sha256 and lists it in the signed SHA256SUMS.
# [automapal-orcie-be-4]
mirror_failed=0
if [ -x "$work/src/tools/publish-mirror.sh" ] && [ -n "$have_linux" ]; then
  # A listed binary gone before this copy (or a copy that fails) is named, and the mirror upload is skipped, not a bare cp error.
  # The release above is live, so the site, the tap and the tag still follow, and the run exits 1 at the end. [automapal-orcie-be]
  # publish-mirror itself failing counts the same way: named, the rest still runs, exit 1 at the end. [automapal-orcie-be-3]
  for f in ${bin_files[@]+"${bin_files[@]}"}; do
    if [ ! -f "$work/$f" ]; then
      echo "error: the single binary $f is missing from $work (made by tools/release-binaries.sh above); orcie $ver is not on the mirror." >&2
      mirror_failed=1; break
    fi
    cp "$work/$f" "$work/assets/" || { echo "error: could not copy the single binary $f to $work/assets; orcie $ver is not on the mirror." >&2; mirror_failed=1; break; }
  done
  if [ "$mirror_failed" = 0 ]; then
    "$work/src/tools/publish-mirror.sh" "$ver" "$work/assets" "$work/pkg/install.sh" 2>&1 | shown \
      || { echo "error: tools/publish-mirror.sh failed (its lines are above); orcie $ver is not on the mirror." >&2; mirror_failed=1; }
  fi
elif [ -n "$have_linux" ]; then echo "note: no mirror upload for $ver (no tools/publish-mirror.sh at $short)."; fi
# #845 (was #643's check): the home page's download section is written from this release (tools/release-site.sh), checked,
# deployed to the cloud (ORCIE_SITE_DEST, served with no restart; unset, a note); no pull request (commander lands site/ with the release, #271). A failure never
# undoes the release: the tap and the tag still follow, and the run exits 1 at the end. [automapal-orcie-be-2]
site_failed=0
if [ -x "$work/src/tools/release-site.sh" ]; then
  "$work/src/tools/release-site.sh" "$ver" "$work/src" 2>&1 | shown || site_failed=1
elif [ -f "$work/src/tools/site-downloads.mjs" ]; then
  node "$work/src/tools/site-downloads.mjs" --check 2>&1 | shown \
    || echo "note: site/index.html doesn't show orcie $ver yet; run node tools/site-downloads.mjs in $SRC_REPO, then commit site/index.html."
fi
git worktree remove --force "$work/src"

gh repo clone "$TAP_REPO" "$work/tap" -- -q
( cd "$work/tap" && sed -i.bak -e "s/^  version \".*\"/  version \"$ver\"/" \
    -e "s|^  url .*|  url \"https://github.com/$REL_REPO.git\", using: :git, tag: \"v#{version}\", revision: \"$rel_sha\"|" Casks/orcie.rb \
  && rm Casks/orcie.rb.bak \
  && git commit -q -s -am "orcie $ver" && git push -q origin HEAD:main )
# D50: each release is also tagged v<version> (annotated) at its commit in the source repo. A tag that already exists
# there is left alone and reported, never moved.
if git ls-remote --exit-code --tags "https://github.com/$SRC_REPO.git" "refs/tags/v$ver" >/dev/null 2>&1; then
  echo "note: v$ver already exists in $SRC_REPO; left as it is."
else
  git tag -a "v$ver" "$sha" -m "orcie $ver (built from $short)" -m "CI: local CI from $local_src; $docker_note." && git push -q "https://github.com/$SRC_REPO.git" "refs/tags/v$ver" \
    || echo "note: could not tag v$ver in $SRC_REPO; tag it by hand at $sha."
fi
echo "Released orcie $ver from $short. Update with: brew update && brew upgrade --cask automapal/tap/orcie"
# (An if, not `[ ] &&`: as the last line, a false test would make a good --no-npm release exit 1.)
# Published only when the owner has put a token file in place (scripts/npm-publish.sh); without it, one "skipped" line. A failed
# publish never undoes the release above: it says so and the tarball stays in the cache folder for a hand publish.
if [ -n "$npm_tgz" ]; then
  echo "npm package: $(tilde "$npm_keep/$(basename "$npm_tgz")")"
  scripts/npm-publish.sh "$npm_keep/$(basename "$npm_tgz")" || echo "note: the npm publish did not finish; the release itself is done. Publish the package above by hand."
fi
# Owner #579/#581: the prebuilt images, from the package above, so `orcie setup` pulls instead of building. Last, as it is the
# slowest step and nothing waits on it: until they are up (or if this fails), setup builds locally as before.
if [ -x tools/publish-images.sh ]; then
  tools/publish-images.sh "$ver" "$work/pkg" "$sha" 2>&1 | shown \
    || echo "note: not every prebuilt image of $ver was published; setup builds the missing ones. Run tools/publish-images.sh by hand."
fi
# #845: the site step's failure, last, so everything above still ran. The same for a single binary the mirror step couldn't copy.
if [ "$site_failed" = 1 ]; then echo "The site step failed (see the site: lines above): the home page may not show orcie $ver. Run tools/release-site.sh $ver <checkout> by hand."; fi
if [ "$mirror_failed" = 1 ]; then echo "The mirror step failed (see the error: line above): orcie $ver is on GitHub but not on the mirror. Fix what it names (a missing single binary, or publish-mirror itself), then run tools/publish-mirror.sh $ver by hand."; fi
if [ "$site_failed" = 1 ] || [ "$mirror_failed" = 1 ]; then exit 1; fi
