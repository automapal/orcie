# Agent image: non-root user, the agent service and the Claude CLI. Build from the repository root:
#   docker build -f packages/agent/Dockerfile -t orcie-agent:1 .
# Versions are pinned; bump them on purpose (the CLI version is also what the allowlist in src/claude.ts was written against).
ARG NODE_IMAGE=node:22.23.4-slim

FROM ${NODE_IMAGE} AS build
WORKDIR /src
# Only the compiler is needed to build; install it standalone at the versions the repository locks.
COPY tsconfig.base.json ./
COPY packages/agent packages/agent
WORKDIR /src/packages/agent
RUN npm install --no-save --no-package-lock --ignore-scripts typescript@5.9.3 @types/node@22.20.7 \
 && npx tsc -p tsconfig.build.json

# exec-reaper (reaper/reaper.c): the subreaper the Codex runner's exec tool runs every command under. Built here, so the final
# image has no compiler.
FROM ${NODE_IMAGE} AS reaper
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev && rm -rf /var/lib/apt/lists/*
COPY packages/agent/reaper/reaper.c /src/reaper.c
RUN gcc -O2 -Wall -Wextra -Werror -o /exec-reaper /src/reaper.c

FROM ${NODE_IMAGE}
ARG CLAUDE_CODE_VERSION=2.1.335
RUN npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION} && npm cache clean --force
# git is also what the code-host credential (D66) works through.
# D71: what an agent with sudo (the owner's per-agent switch) uses to work in its own container. sudo is passwordless for any
# user, but it only works in a container the server starts with sudo on: every other agent container runs with no capabilities,
# no-new-privileges and a read-only root, where the setuid bit does nothing. gh from Debian (no extra apt source).
RUN apt-get update \
 && apt-get install -y --no-install-recommends sudo git gh build-essential python3 python3-pip python3-venv ca-certificates openssh-client curl unzip jq iptables \
 && rm -rf /var/lib/apt/lists/* \
 && echo "ALL ALL=(ALL:ALL) NOPASSWD: ALL" > /etc/sudoers.d/orcie-agent && chmod 0440 /etc/sudoers.d/orcie-agent && visudo -cf /etc/sudoers.d/orcie-agent
# protoc (pinned, SHA-256 checked) through the repository's own tools/fetch-protoc.sh, run in this image with its own curl and
# unzip: the build fails if the script can't run here, which is the check the owner's developer agents need (lead, 0.0.86).
COPY tools/fetch-protoc.sh tools/versions.env /tmp/protoc-tools/
RUN bin="$(HOME=/tmp/protoc-home sh /tmp/protoc-tools/fetch-protoc.sh)" \
 && install -m 0755 "$bin" /usr/local/bin/protoc && cp -r "$(dirname "$(dirname "$bin")")/include/." /usr/local/include/ \
 && rm -rf /tmp/protoc-tools /tmp/protoc-home \
 && protoc --version && curl --version >/dev/null && unzip -v >/dev/null && jq --version && git --version && gh --version >/dev/null
# ffmpeg for watch-video: one static binary (about 80 MB on x86_64, 51 MB on arm64, against +158 MB for Debian's package), pinned in
# tools/versions.env and checked for size and SHA-256 by tools/fetch-ffmpeg.sh, so the build fails on a download nobody reviewed.
COPY tools/fetch-ffmpeg.sh tools/versions.env /tmp/ffmpeg-tools/
RUN bin="$(sh /tmp/ffmpeg-tools/fetch-ffmpeg.sh "" /tmp/ffmpeg-out)" \
 && install -m 0755 "$bin" /usr/local/bin/ffmpeg && rm -rf /tmp/ffmpeg-tools /tmp/ffmpeg-out \
 && ffmpeg -version | head -1
WORKDIR /app
COPY --from=build /src/packages/agent/package.json ./package.json
COPY --from=build /src/packages/agent/dist ./dist
COPY --from=reaper /exec-reaper /app/bin/exec-reaper
COPY packages/agent/bin/watch-video /usr/local/bin/watch-video
# D66: git's credential helper and the system git config naming it, root-owned so the agent cannot change either. The token
# comes from the server for the running turn and is never stored in the container.
COPY packages/agent/bin/git-credential-orcie /usr/local/bin/git-credential-orcie
COPY packages/agent/gitconfig /etc/gitconfig
# The tool hooks (D37, D39) as managed settings: root-owned, so the agent cannot change them, and they apply even though the
# CLI runs with --setting-sources "" (no user or project settings, which the agent could write).
COPY packages/agent/managed-settings.json /etc/claude-code/managed-settings.json
RUN chmod 0644 /etc/claude-code/managed-settings.json /etc/gitconfig && chmod 0755 /usr/local/bin/git-credential-orcie \
 && mkdir -p /data && chown 1000:1000 /data
USER 1000:1000
# GIT_TERMINAL_PROMPT=0 (D66): with no credential git fails at once instead of waiting for a user name nobody will type.
ENV HOME=/data AGENT_PORT=7000 ORCIE_EXEC_REAPER=/app/bin/exec-reaper GIT_TERMINAL_PROMPT=0
# D71: what the agent installs itself (pip --user, npm -g, go, cargo) goes into its own storage, and those folders come last
# on PATH, after every root-owned one, so nothing it installs can stand in for the image's node, sh or git. The hooks run node
# by absolute path (/usr/local/bin/node) anyway, and the service orders PATH the same way for every process it starts.
# Debian marks its Python "externally managed" (PEP 668), so a plain `pip install` is refused outright. With this, pip run as the
# agent (no write access to the system's site-packages) falls back to a user install in /data/.local, as it does elsewhere; the
# image's own Python packages stay as they are. A venv (python3 -m venv) works as usual.
ENV NPM_CONFIG_PREFIX=/data/.npm-global PIP_BREAK_SYSTEM_PACKAGES=1 GOPATH=/data/go CARGO_HOME=/data/.cargo PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/data/.local/bin:/data/.npm-global/bin:/data/go/bin:/data/.cargo/bin
EXPOSE 7000
# The service is the main process; run the container with --init (D39 rule 3): if the service dies, the container ends.
CMD ["node", "dist/main.js"]
