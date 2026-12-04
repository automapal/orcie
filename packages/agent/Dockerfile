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

FROM ${NODE_IMAGE}
ARG CLAUDE_CODE_VERSION=2.1.335
RUN npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION} && npm cache clean --force
WORKDIR /app
COPY --from=build /src/packages/agent/package.json ./package.json
COPY --from=build /src/packages/agent/dist ./dist
# The tool hooks (D37, D39) as managed settings: root-owned, so the agent cannot change them, and they apply even though the
# CLI runs with --setting-sources "" (no user or project settings, which the agent could write).
COPY packages/agent/managed-settings.json /etc/claude-code/managed-settings.json
RUN chmod 0644 /etc/claude-code/managed-settings.json \
 && mkdir -p /data && chown 1000:1000 /data
USER 1000:1000
ENV HOME=/data AGENT_PORT=7000
EXPOSE 7000
# The service is the main process; run the container with --init (D39 rule 3): if the service dies, the container ends.
CMD ["node", "dist/main.js"]
