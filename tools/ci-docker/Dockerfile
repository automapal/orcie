# Runner for tools/local-ci-docker.sh (D50): the five Docker and Codex jobs of the old ci.yml, on Linux like the old runners.
# Ubuntu 24.04 as ci.yml's runs-on; Node 22 and the Docker CLI copied from their official images (no curl | sh).
FROM node:22.23.4-bookworm-slim AS node
FROM docker:29.5.2-cli AS dockercli
FROM ubuntu:24.04
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
      ca-certificates git gcc libc6-dev make strace unzip xz-utils python3 sudo && rm -rf /var/lib/apt/lists/*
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
