#!/usr/bin/env bash
# Local CI, Docker and Codex jobs (D50): browser-live (B3b), hook-test, codex-gate, codex-image and release-package, as the old GitHub CI workflow ran (removed, #221)
# them, never skipped. Needs Docker; nothing else on this machine is used or changed.
# Usage: npm run ci:docker [-- <commit>]   or   tools/local-ci-docker.sh [<commit>]     (default HEAD)
#
# It tests the commit, not the working folder: the commit's files are copied into a throwaway volume. The jobs run in a Linux
# runner (tools/ci-docker/Dockerfile) against a Docker engine of their own (docker-in-docker), so they never see or touch any
# other container on this machine. Everything it
# makes carries the label orcie.local-ci=<run> and is removed by that label at the end. The runner image is built inside
# that engine (QA and lead on ca60c74), so its base images and build cache live in the run's own engine volume and go with
# it. The only thing this machine's Docker pulls is the engine image (pinned by digest), removed again at the end if it
# wasn't here before the run. One thing is kept (#3846): the hook test's base image (packages/agent/Dockerfile), built in the
# run's engine and saved to this machine as orcie-localci-hookci-base:<key>, labelled orcie.local-ci.cache=hookci-base (not
# the run label, so the clean-up leaves it) and orcie.local-ci.key=<key>, a hash of that Dockerfile and the files it copies at
# the commit. A run whose key matches loads it into its engine instead of building it from cold; a run that stores a new key
# removes the older ones (never --force). The key also holds the ISO week, so it is rebuilt
# fresh at least weekly; a Dockerfile form the key's parser doesn't read caches nothing. Before any pull or build, a run stops when the Docker disk has less than 12 GB free
# (ORCIE_LOCAL_CI_NEED_GB); if it can't measure the free space, it stops too.
# The jobs' engine is docker-in-docker, --privileged: it runs the commit's own code with root over the Docker VM. So run it
# only on commits already on main or approved for merge, never on an unreviewed PR head (release-brew.sh holds to that).
# Nothing from this machine's home folder is mounted: the jobs get the commit's files (git archive into a fresh volume) and
# the throwaway engine, never this machine's Docker socket.
# The last line names the commit and the architecture the jobs ran on.
set -euo pipefail
cd "$(dirname "$0")/.."
fail() { echo "docker CI FAILED: $*" >&2; exit 1; }
command -v docker >/dev/null && docker version --format '{{.Server.Version}}' >/dev/null 2>&1 || fail "Docker is not reachable"
sha=$(git rev-parse --verify "${1:-HEAD}^{commit}") || fail "no such commit: ${1:-HEAD}"

run="lci$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')"
label="orcie.local-ci=$run"
dind="orcie-localci-dind-$run" vol="orcie-localci-work-$run" net="orcie-localci-net-$run"
engvol="orcie-localci-engine-$run"
# The run needs room on the Docker disk (installs, the Codex image, base images); it stops before filling an owner's disk.
NEED_GB="${ORCIE_LOCAL_CI_NEED_GB:-12}"
DIND_IMAGE="docker:29.5.2-dind@sha256:6b9cd914eb9c6b342c040a49a27a5eb3804453bae6ecc90f7ff96133595a95e8"

# Free space first, before anything is pulled or built (QA on cf11c63, after a pull filled the owner's disk once).
free_kb=""
case "$(docker context show 2>/dev/null)" in
  colima*) prof="$(docker context show)"; prof="${prof#colima}"; prof="${prof#-}"
    # `|| free_kb=""`: under pipefail a failed ssh would end the run here without a word, not with the message below.
    free_kb=$(colima ssh ${prof:+--profile "$prof"} -- df -Pk /var/lib/docker 2>/dev/null | awk 'NR==2 {print $4}') || free_kb="" ;;
  *) root=$(docker info --format '{{.DockerRootDir}}' 2>/dev/null) || root=""
    [ "$(uname -s)" = Linux ] && [ -d "$root" ] && free_kb=$(df -Pk "$root" | awk 'NR==2 {print $4}') ;;
esac
case "$free_kb" in ''|*[!0-9]*) fail "couldn't measure free space on the Docker disk, so nothing was pulled or built" ;; esac
[ "$free_kb" -ge $((NEED_GB * 1024 * 1024)) ] || fail "only $((free_kb / 1024 / 1024)) GB free on the Docker disk; the run needs ${NEED_GB} GB. Nothing was pulled, built or cleaned: freeing space is the owner's call"
had_dind=0; docker image inspect "$DIND_IMAGE" >/dev/null 2>&1 && had_dind=1
# Clean-up by this run's label only (lead's rule): no prune, nothing matched by name. If the label filter itself fails, stop.
cleanup() {
  local ids
  ids=$(docker ps -aq --filter "label=$label") || { echo "docker CI: could not list containers by label; cleaning nothing" >&2; return; }
  [ -z "$ids" ] || docker rm -f $ids >/dev/null 2>&1 || true
  ids=$(docker network ls -q --filter "label=$label") && { [ -z "$ids" ] || docker network rm $ids >/dev/null 2>&1 || true; }
  ids=$(docker volume ls -q --filter "label=$label") && { [ -z "$ids" ] || docker volume rm $ids >/dev/null 2>&1 || true; }
  # The engine image, only if this run pulled it; never --force, so one something else uses stays.
  [ "$had_dind" = 1 ] || docker image rm "$DIND_IMAGE" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "docker CI: $sha (run $run)"
docker network create --label "$label" "$net" >/dev/null
docker volume create --label "$label" "$vol" >/dev/null
# The jobs' engine keeps nothing between runs: its images and containers live in this run's own volume, removed at the end.
docker volume create --label "$label" "$engvol" >/dev/null
# The jobs' engine: its own containers, images and networks. /work is shared at the same path, so the jobs' bind mounts
# (temp folders, the checkout) resolve the same in the engine as in the runner.
docker run -d --privileged --label "$label" --name "$dind" --network "$net" \
  -v "$vol:/work" -v "$engvol:/var/lib/docker" -e DOCKER_TLS_CERTDIR= \
  "$DIND_IMAGE" --host=tcp://0.0.0.0:2375 >/dev/null
# The runner image is built and run inside the jobs' engine. It uses the engine's network namespace (--network host there),
# so ports the jobs publish on 127.0.0.1 are reachable from the tests, and it talks to the engine over 127.0.0.1:2375.
for i in $(seq 60); do docker exec "$dind" docker version >/dev/null 2>&1 && break; [ "$i" = 60 ] && fail "the jobs' Docker engine did not start"; sleep 1; done
# Checked again inside the engine (the same disk as this machine's own containers).
free_kb=$(docker exec "$dind" df -Pk /var/lib/docker | awk 'NR==2 {print $4}')
[ "${free_kb:-0}" -ge $((NEED_GB * 1024 * 1024)) ] || fail "only $((free_kb / 1024 / 1024)) GB free on the Docker disk; the run needs ${NEED_GB} GB. Nothing was cleaned: freeing space is the owner's call"
tar -C tools/ci-docker -c . | docker exec -i "$dind" docker build -q -t orcie-localci-runner - >/dev/null || fail "the runner image did not build"
docker exec "$dind" docker run -d --name runner --network host --cap-add SYS_PTRACE --security-opt seccomp=unconfined \
  -v /work:/work -e DOCKER_HOST=tcp://127.0.0.1:2375 orcie-localci-runner sleep infinity >/dev/null
rx() { docker exec -i "$dind" docker exec "$@"; }   # a command in the runner, through the engine
rx -u 0 runner sh -c 'mkdir -p /work/src /work/tmp && chown runner:runner /work /work/src /work/tmp'
git archive "$sha" | rx -i runner tar -x -C /work/src
# The hook test's base image (#3846): a cold build passed the hook test's 30-minute build cap. It's reused while its key (the
# Dockerfile and every file it copies, at this commit) is the same, and built here, in the run's engine, only when it changes.
hb_key="" hb_ok=0 hb_cache="orcie.local-ci.cache=hookci-base"
if git cat-file -e "$sha:packages/agent/Dockerfile" 2>/dev/null; then
  hb_df=$(git show "$sha:packages/agent/Dockerfile")
  # The key's parser reads only one form: an unindented, uppercase, one-line `COPY <paths> <dest>`. A Dockerfile line it can't
  # read (ADD, a lowercase or indented copy, a continued, heredoc or exec-form ["a", "b"] COPY, ONBUILD, RUN --mount, an
  # escape directive) could take files the key leaves out, so a change to them would reuse a stale image: then nothing is
  # cached (QA-1 on cff06c90 and 62fe08fa).
  hb_odd=$(awk '{ l = $0; sub(/^[ \t]+/, "", l); u = toupper(l) }
    u ~ /^#[ \t]*ESCAPE[ \t]*=/ { print "an escape directive"; exit }
    u ~ /^(ADD|ONBUILD)([ \t]|$)/ { split(u, w, /[ \t]/); print "an " w[1] " line"; exit }
    /--mount/ { print "a RUN --mount"; exit }
    u ~ /^COPY([ \t]|$)/ && substr($0, 1, 5) != "COPY " { print "a COPY that is indented or not uppercase"; exit }
    u ~ /^COPY / && l ~ /\\[ \t]*$/ { print "a COPY continued on the next line"; exit }
    u ~ /^COPY / && l ~ /<</ { print "a heredoc COPY"; exit }
    u ~ /^COPY[ \t]+(--[^ \t]+[ \t]+)*\[/ { print "an exec-form COPY"; exit }' <<< "$hb_df")
  hb_srcs=$(awk '/^COPY / && !/--from=/ { for (i = 2; i < NF; i++) if ($i !~ /^--/) print $i }' <<< "$hb_df" | sort -u)
  # A source that isn't a path in the commit (a pattern, or one that's gone) would drop out of the key without a word, so then
  # nothing is cached and the hook test builds its base image itself, as before (#3846 review [automapal-orcie-be-4]).
  hb_ok=1
  if [ -n "$hb_odd" ]; then
    hb_ok=0; echo "docker CI: hook base image not cached: packages/agent/Dockerfile has $hb_odd, which the key doesn't read"
  else
    while IFS= read -r s; do
      git cat-file -e "$sha:$s" 2>/dev/null || { hb_ok=0; echo "docker CI: hook base image not cached: COPY source $s is not a path at this commit"; break; }
    done <<< "$hb_srcs"
  fi
fi
if [ "$hb_ok" = 1 ]; then
  # shellcheck disable=SC2086 # one path per word
  # The ISO week is part of the key (QA-1 on cff06c90): the apt-get and npm layers aren't pinned, so the image is built fresh
  # at least once a week and the hook test still checks a fresh build. ORCIE_HOOKCI_BASE_WEEK sets it (tests only).
  hb_week="${ORCIE_HOOKCI_BASE_WEEK:-$(date -u +%G-W%V)}"
  hb_key=$( { echo "week $hb_week"; git ls-tree -r "$sha" -- .dockerignore packages/agent/Dockerfile $hb_srcs; } | sha256sum | cut -c1-16)
  hb_img="orcie-localci-hookci-base:$hb_key"
  if [ "$(docker image inspect --format '{{index .Config.Labels "orcie.local-ci.key"}}' "$hb_img" 2>/dev/null)" = "$hb_key" ]; then
    echo "docker CI: hook base image $hb_key from this machine's cache"
    docker save "$hb_img" | docker exec -i "$dind" docker load -q >/dev/null || fail "the cached hook base image did not load"
  else
    echo "docker CI: building the hook base image $hb_key (kept on this machine while its Dockerfile and files stay the same)"
    git archive "$sha" | docker exec -i "$dind" docker build -q -f packages/agent/Dockerfile --label "$hb_cache" \
      --label "orcie.local-ci.key=$hb_key" -t "$hb_img" - >/dev/null || fail "the hook base image did not build"
    docker exec "$dind" docker save "$hb_img" | docker load -q >/dev/null || fail "the hook base image could not be saved to this machine"
    for old in $(docker image ls --filter "label=$hb_cache" --format '{{.Repository}}:{{.Tag}}' | grep -vxF "$hb_img" || true); do
      docker image rm "$old" >/dev/null 2>&1 || true
    done
  fi
  docker exec "$dind" docker tag "$hb_img" orcie-agent:hookci-base
fi
# `if !` so a failing job reaches the message below instead of ending the script under set -e (QA on cf11c63).
if ! rx -e ORCIE_HOOKCI_BASE_KEY="$hb_key" runner orcie-ci-jobs 2>&1 | tee "${TMPDIR:-/tmp}/orcie-local-ci-docker.log"; then
  fail "a job failed (log: ${TMPDIR:-/tmp}/orcie-local-ci-docker.log)"
fi
arch=$(rx runner uname -m)
# D60: browser-live runs here only when the sidecar is really under orcie-browser; otherwise the pass line names the gap.
log="${TMPDIR:-/tmp}/orcie-local-ci-docker.log"; live=""; hostonly=""
if grep -q "^browser-live: sidecar is unconfined, not orcie-browser; run on the host per D60$" "$log"; then hostonly=" (browser-live: host only)"
elif grep -q "^==== browser-live (B3b" "$log"; then live=", browser-live"; fi
echo "docker CI passed ${sha} (${arch}: ${live:+browser-live, }hook-test, codex-gate, codex-image, release-package)${hostonly}"
