# The connector sidecar image (#642 slice 3, docs/design/agent-skills-mcp.md §2.2). Author: [automapal-orcie-be-2]
# Runs an agent's local (stdio) MCP servers, each one fresh per call through `docker exec -i <sidecar> node /app/ctl.mjs`.
# Build from the repository root:
#   docker build -f packages/connectors/Dockerfile -t orcie-connectors:1 .
# Run only by the server: on the agent's own --internal network, where only the egress proxy joins (no direct internet).
# D139(c): NODE_IMAGE, APT_MIRROR and NPM_REGISTRY may point at mirrors (orcie setup passes the ORCIE_* settings).
ARG NODE_IMAGE=node:24.22.3-slim
FROM ${NODE_IMAGE}
ARG APT_MIRROR=
ARG NPM_REGISTRY=
COPY tools/docker-mirrors.sh /tmp/docker-mirrors.sh
# python3 for Python servers. uv (and uvx) at a pinned version in its own venv: Debian bookworm has no uv package.
ARG UV_VERSION=0.9.5
RUN sh /tmp/docker-mirrors.sh && apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-venv ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && python3 -m venv /opt/uv && /opt/uv/bin/pip install --no-cache-dir "uv==${UV_VERSION}" \
 && ln -s /opt/uv/bin/uv /usr/local/bin/uv && ln -s /opt/uv/bin/uvx /usr/local/bin/uvx
COPY packages/connectors/src /app
# /cache is the agent's cache volume (npm and uv downloads); a new volume takes this folder's mode.
RUN mkdir -p /cache && chmod 1777 /cache
USER 1000:1000
ENV HOME=/tmp
CMD ["node", "/app/main.mjs"]
