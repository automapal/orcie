# Runner for tools/local-ci-docker.sh (D50): the five Docker and Codex jobs of the old GitHub CI workflow (removed, #221), on Linux like the old runners.
# Ubuntu 24.04 as that workflow's runs-on; Node 24 and the Docker CLI copied from their official images (no curl | sh).
# Pinned by digest (QA on cf11c63). Built inside the run's own engine, so these never land on this machine's Docker.
FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS node
FROM docker:29.5.2-cli@sha256:9ba8e32bfc35a2c7ae2feb1e3241b2778ae21dee80f4dcd31d04e1cfdea86ea2 AS dockercli
FROM ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
      ca-certificates curl git gcc libc6-dev make strace unzip xz-utils python3 sudo && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx
COPY --from=dockercli /usr/local/bin/docker /usr/local/bin/docker
# As on GitHub's runners: the jobs run as an ordinary user with passwordless sudo (codex-gate installs /etc/codex with sudo, and
# its system-hook case checks that this user can't change it). Root stays inside this throwaway container.
RUN useradd -m -u 1001 -s /bin/bash runner && echo 'runner ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/runner && chmod 0440 /etc/sudoers.d/runner
# The job steps come with this tool, not with the commit under test, so an older release commit is checked by today's jobs.
COPY jobs.sh /usr/local/bin/orcie-ci-jobs
USER runner
WORKDIR /work/src
