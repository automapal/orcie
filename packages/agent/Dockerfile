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
# ffmpeg for watch-video (frames from a video). The speech model is not in the image yet (see docs/GAPS.md).
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /src/packages/agent/package.json ./package.json
COPY --from=build /src/packages/agent/dist ./dist
COPY --from=reaper /exec-reaper /app/bin/exec-reaper
COPY packages/agent/bin/watch-video /usr/local/bin/watch-video
# The tool hooks (D37, D39) as managed settings: root-owned, so the agent cannot change them, and they apply even though the
# CLI runs with --setting-sources "" (no user or project settings, which the agent could write).
COPY packages/agent/managed-settings.json /etc/claude-code/managed-settings.json
RUN chmod 0644 /etc/claude-code/managed-settings.json \
 && mkdir -p /data && chown 1000:1000 /data
USER 1000:1000
ENV HOME=/data AGENT_PORT=7000 ORCIE_EXEC_REAPER=/app/bin/exec-reaper
EXPOSE 7000
# The service is the main process; run the container with --init (D39 rule 3): if the service dies, the container ends.
CMD ["node", "dist/main.js"]
