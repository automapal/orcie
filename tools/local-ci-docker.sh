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
# it. This machine's Docker pulls the engine image (pinned by digest), removed again at the end if it wasn't here before the
# run, and builds one image it keeps: the hook test's orcie-agent:hookci-base-<hash> (#3848, below), with its base image and
# build cache. Nothing else is kept. Before any pull or build, a run stops when the Docker disk has less than 12 GB free
# (ORCIE_LOCAL_CI_NEED_GB); if it can't measure the free space, it stops too.
# The jobs' engine is docker-in-docker, --privileged: it runs the commit's own code with root over the Docker VM. So run it
# only on commits already on main or approved for merge, never on an unreviewed PR head (release-brew.sh holds to that). The
# same goes for the hook test's agent image, which the commit's packages/agent/Dockerfile builds on this machine's Docker.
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
    free_kb=$(colima ssh ${prof:+--profile "$prof"} -- df -Pk /var/lib/docker 2>/dev/null | awk 'NR==2 {print $4}') ;;
  *) root=$(docker info --format '{{.DockerRootDir}}' 2>/dev/null)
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
  [ -z "${ctx:-}" ] || rm -rf "$ctx"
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
# #3848: the hook test's agent image (orcie-agent:hookci-base, packages/agent/Dockerfile) is the one thing kept between runs.
# Built from cold in the jobs' engine it passed run.mjs's 30-minute build cap, so it is built here on this machine's Docker
# from the commit's files, labelled and tagged with the hash of the Dockerfile and its context (tools/hookci-base-hash.sh), and
# reused while that hash matches; then loaded into the jobs' engine, where run.mjs finds the label matching and builds nothing.
# A new hash replaces the image it kept before (by that label only, never --force). Commits without the hash script skip this.
ctx="$(mktemp -d "${TMPDIR:-/tmp}/orcie-localci-ctx.XXXXXX")"
git archive "$sha" | tar -x -C "$ctx"
if [ -f "$ctx/tools/hookci-base-hash.sh" ]; then
  base_hash=$(sh "$ctx/tools/hookci-base-hash.sh" "$ctx") || fail "tools/hookci-base-hash.sh failed on $sha"
  base_img="orcie-agent:hookci-base-${base_hash:0:12}"
  if [ "$(docker image inspect --format '{{index .Config.Labels "orcie.hookci-base"}}' "$base_img" 2>/dev/null)" = "$base_hash" ]; then
    echo "docker CI: hookci-base reused, no rebuild ($base_img)"
  else
    echo "docker CI: hookci-base building ($base_img)"
    git archive "$sha" | docker build -q -f packages/agent/Dockerfile --label "orcie.hookci-base=$base_hash" -t "$base_img" - >/dev/null \
      || fail "the hook test's agent image (packages/agent/Dockerfile) did not build"
  fi
  docker save "$base_img" | docker exec -i "$dind" docker load -q >/dev/null || fail "could not load $base_img into the jobs' engine"
  docker exec "$dind" docker tag "$base_img" orcie-agent:hookci-base
  for old in $(docker image ls --filter label=orcie.hookci-base --format '{{.Repository}}:{{.Tag}}'); do
    [ "$old" = "$base_img" ] || docker image rm "$old" >/dev/null 2>&1 || true
  done
fi
rm -rf "$ctx"; ctx=""
tar -C tools/ci-docker -c . | docker exec -i "$dind" docker build -q -t orcie-localci-runner - >/dev/null || fail "the runner image did not build"
docker exec "$dind" docker run -d --name runner --network host --cap-add SYS_PTRACE --security-opt seccomp=unconfined \
  -v /work:/work -e DOCKER_HOST=tcp://127.0.0.1:2375 orcie-localci-runner sleep infinity >/dev/null
rx() { docker exec -i "$dind" docker exec "$@"; }   # a command in the runner, through the engine
rx -u 0 runner sh -c 'mkdir -p /work/src /work/tmp && chown runner:runner /work /work/src /work/tmp'
git archive "$sha" | rx -i runner tar -x -C /work/src
# `if !` so a failing job reaches the message below instead of ending the script under set -e (QA on cf11c63).
if ! rx runner orcie-ci-jobs 2>&1 | tee "${TMPDIR:-/tmp}/orcie-local-ci-docker.log"; then
  fail "a job failed (log: ${TMPDIR:-/tmp}/orcie-local-ci-docker.log)"
fi
arch=$(rx runner uname -m)
# D60: browser-live runs here only when the sidecar is really under orcie-browser; otherwise the pass line names the gap.
log="${TMPDIR:-/tmp}/orcie-local-ci-docker.log"; live=""; hostonly=""
if grep -q "^browser-live: sidecar is unconfined, not orcie-browser; run on the host per D60$" "$log"; then hostonly=" (browser-live: host only)"
elif grep -q "^==== browser-live (B3b" "$log"; then live=", browser-live"; fi
echo "docker CI passed ${sha} (${arch}: ${live:+browser-live, }hook-test, codex-gate, codex-image, release-package)${hostonly}"
