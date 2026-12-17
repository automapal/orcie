#!/bin/sh
# D139(c): points apt and npm inside an image build at the mirrors the owner set (ORCIE_APT_MIRROR, ORCIE_NPM_REGISTRY, passed
# as build args by `orcie setup`), for places where Debian's and npm's own servers are slow or blocked (China). With neither
# set it changes nothing. The values are checked before the build (packages/server/src/cli/mirrors.ts); apt still checks
# every package's signature, so a mirror can't change what is installed. Author: automapal-backend-dev.
# Usage (in a Dockerfile RUN, with ARG APT_MIRROR and ARG NPM_REGISTRY declared in that stage): sh /tmp/docker-mirrors.sh
set -eu
if [ -n "${APT_MIRROR:-}" ]; then
  for f in /etc/apt/sources.list.d/debian.sources /etc/apt/sources.list; do
    if [ -f "$f" ]; then sed -i -e "s#http://deb.debian.org#${APT_MIRROR}#g" -e "s#http://security.debian.org#${APT_MIRROR}#g" "$f"; fi
  done
fi
if [ -n "${NPM_REGISTRY:-}" ]; then npm config set --global registry "$NPM_REGISTRY"; fi
exit 0
