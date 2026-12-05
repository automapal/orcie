#!/usr/bin/env bash
# Local CI, Docker and Codex jobs (D50): docker-decoy, hook-test, codex-gate, codex-image and release-package, as ci.yml ran
# them, never skipped. Needs Docker; nothing else on this machine is used or changed.
# Usage: npm run ci:docker [-- <commit>]   or   tools/local-ci-docker.sh [<commit>]     (default HEAD)
# ORCIE_DENY_PATTERNS is used when set (release-package content scan) and skipped otherwise (D50); the pass line says which.
#
# It tests the commit, not the working folder: the commit's files are copied into a throwaway volume. The jobs run in a Linux
# runner (tools/ci-docker/Dockerfile) against a Docker engine of their own (docker-in-docker), so they never see or touch any
# other container on this machine (the decoy test also refuses to run beside unlabelled orcie-* containers). Everything it
# makes carries the label orcie.local-ci=<run> and is removed by that label at the end. The base images it pulls (pinned by
# digest) are removed again if they weren't here before the run. What it keeps is the runner image's build cache, and the
# last lines say so. Before any pull or build, a run stops when the Docker disk has less than 12 GB free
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
dind="orcie-localci-dind-$run" runner="orcie-localci-runner-$run" vol="orcie-localci-work-$run" net="orcie-localci-net-$run"
engvol="orcie-localci-engine-$run"
# The run needs room on the Docker disk (installs, the Codex image, base images); it stops before filling an owner's disk.
NEED_GB="${ORCIE_LOCAL_CI_NEED_GB:-12}"
DIND_IMAGE="docker:29.5.2-dind@sha256:6b9cd914eb9c6b342c040a49a27a5eb3804453bae6ecc90f7ff96133595a95e8"
# Everything this run may pull (the runner's FROM lines and the engine). Keep in step with tools/ci-docker/Dockerfile.
BASE_IMAGES="$DIND_IMAGE node:22.23.4-bookworm-slim@sha256:5ec23b7c622b00547753bc6ffd78085dd868a68aeb41c8e0a1418f033e13d96d docker:29.5.2-cli@sha256:9ba8e32bfc35a2c7ae2feb1e3241b2778ae21dee80f4dcd31d04e1cfdea86ea2 ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391"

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
had=""; for i in $BASE_IMAGES; do docker image inspect "$i" >/dev/null 2>&1 && had="$had $i"; done
# Clean-up by this run's label only (lead's rule): no prune, nothing matched by name. If the label filter itself fails, stop.
cleanup() {
  local ids
  ids=$(docker ps -aq --filter "label=$label") || { echo "docker CI: could not list containers by label; cleaning nothing" >&2; return; }
  [ -z "$ids" ] || docker rm -f $ids >/dev/null 2>&1 || true
  ids=$(docker network ls -q --filter "label=$label") && { [ -z "$ids" ] || docker network rm $ids >/dev/null 2>&1 || true; }
  ids=$(docker volume ls -q --filter "label=$label") && { [ -z "$ids" ] || docker volume rm $ids >/dev/null 2>&1 || true; }
  ids=$(docker image ls -q --filter "label=$label") && { [ -z "$ids" ] || docker image rm -f $ids >/dev/null 2>&1 || true; }
  # Base images this run pulled (they weren't here before), by their pinned reference; never --force, so one in use stays.
  for i in $BASE_IMAGES; do case " $had " in *" $i "*) ;; *) docker image rm "$i" >/dev/null 2>&1 || true ;; esac; done
}
trap cleanup EXIT

echo "docker CI: $sha (run $run)"
docker build -q --label "$label" -t "orcie-localci-runner:$run" -f tools/ci-docker/Dockerfile tools/ci-docker >/dev/null
docker network create --label "$label" "$net" >/dev/null
docker volume create --label "$label" "$vol" >/dev/null
# The jobs' engine keeps nothing between runs: its images and containers live in this run's own volume, removed at the end.
docker volume create --label "$label" "$engvol" >/dev/null
# The jobs' engine: its own containers, images and networks. /work is shared at the same path, so the jobs' bind mounts
# (temp folders, the checkout) resolve the same in the engine as in the runner.
docker run -d --privileged --label "$label" --name "$dind" --network "$net" \
  -v "$vol:/work" -v "$engvol:/var/lib/docker" -e DOCKER_TLS_CERTDIR= \
  "$DIND_IMAGE" --host=tcp://0.0.0.0:2375 >/dev/null
# The runner shares the engine's network namespace: ports the jobs publish on 127.0.0.1 are reachable from the tests.
docker run -d --label "$label" --name "$runner" --network "container:$dind" --cap-add SYS_PTRACE --security-opt seccomp=unconfined \
  -v "$vol:/work" -e DOCKER_HOST=tcp://127.0.0.1:2375 -e ORCIE_DENY_PATTERNS \
  "orcie-localci-runner:$run" sleep infinity >/dev/null
for i in $(seq 60); do docker exec "$runner" docker version >/dev/null 2>&1 && break; [ "$i" = 60 ] && fail "the jobs' Docker engine did not start"; sleep 1; done
# Checked again inside the engine, now that the runner image is built (the same disk as this machine's own containers).
free_kb=$(docker exec "$dind" df -Pk /var/lib/docker | awk 'NR==2 {print $4}')
[ "${free_kb:-0}" -ge $((NEED_GB * 1024 * 1024)) ] || fail "only $((free_kb / 1024 / 1024)) GB free on the Docker disk; the run needs ${NEED_GB} GB. Nothing was cleaned: freeing space is the owner's call"
docker exec -u 0 "$runner" sh -c 'mkdir -p /work/src /work/tmp && chown runner:runner /work /work/src /work/tmp'
git archive "$sha" | docker exec -i "$runner" tar -x -C /work/src
# `if !` so a failing job reaches the message below instead of ending the script under set -e (QA on cf11c63).
if ! docker exec "$runner" orcie-ci-jobs 2>&1 | tee "${TMPDIR:-/tmp}/orcie-local-ci-docker.log"; then
  fail "a job failed (log: ${TMPDIR:-/tmp}/orcie-local-ci-docker.log)"
fi
arch=$(docker exec "$runner" uname -m)
echo "docker CI kept: the runner image's build cache (base images it pulled are removed at exit)"
echo "docker CI passed ${sha}$([ -z "${ORCIE_DENY_PATTERNS:-}" ] && echo " (no deny list)") (${arch}: decoy, hook-test, codex-gate, codex-image, release-package)"
