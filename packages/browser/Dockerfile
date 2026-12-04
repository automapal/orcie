# The browser sidecar image (agent-browser B2): Chromium, a virtual display and the pinned browser-automation MCP server.
# Build from the repository root:
#   docker build -f packages/browser/Dockerfile -t orcie-browser:1 .
# Run only by the server, with packages/browser/seccomp/chromium.json (Chromium's own sandbox stays on) and the agent's flags.
ARG NODE_IMAGE=node:22.23.4-slim
FROM ${NODE_IMAGE}
# Chromium and the display tools from the distribution. fonts-noto-cjk so Chinese and Japanese pages render.
RUN apt-get update \
 && apt-get install -y --no-install-recommends chromium xvfb x11vnc xdotool imagemagick fonts-noto-cjk fonts-noto-color-emoji \
 && rm -rf /var/lib/apt/lists/*
# The MCP server at the exact versions and integrity hashes in its lockfile; no install scripts, no browser download.
COPY packages/browser/mcp/package.json packages/browser/mcp/package-lock.json /opt/mcp/
RUN cd /opt/mcp && npm ci --ignore-scripts --no-audit --no-fund --omit=dev && npm cache clean --force
COPY packages/browser/src /app/src
# /sock is the volume shared with the agent's container (the MCP socket); a new volume takes this folder's mode. The server runs
# both containers as its own user (any uid), so the folder is sticky and world-writable; the socket itself is mode 0600, and the
# volume is mounted into these two containers only.
RUN mkdir -p /browser /sock && chmod 1777 /sock
USER 1000:1000
ENV HOME=/tmp
CMD ["node", "/app/src/main.mjs"]
