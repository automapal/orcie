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
# git for the code-host credential (D66): git over https only (ca-certificates for TLS), no recommended extras.
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
# ffmpeg is NOT in the image yet: Debian's package is +158 MB. watch-video says so and exits 1 until a small static build is added.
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
# GIT_TERMINAL_PROMPT=0: with no credential git fails at once instead of waiting for a user name nobody will type.
ENV HOME=/data AGENT_PORT=7000 ORCIE_EXEC_REAPER=/app/bin/exec-reaper GIT_TERMINAL_PROMPT=0
EXPOSE 7000
# The service is the main process; run the container with --init (D39 rule 3): if the service dies, the container ends.
CMD ["node", "dist/main.js"]
