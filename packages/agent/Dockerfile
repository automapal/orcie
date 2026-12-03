# Agent image: non-root user, the agent service and the Claude CLI. Build from the repository root:
#   docker build -f packages/agent/Dockerfile -t orcie-agent:1 .
FROM node:22-slim
RUN npm install -g @anthropic-ai/claude-code && npm cache clean --force
WORKDIR /app
COPY packages/agent/package.json ./package.json
COPY packages/agent/dist ./dist
RUN mkdir -p /data && chown 1000:1000 /data
USER 1000:1000
ENV HOME=/data AGENT_PORT=7000
EXPOSE 7000
CMD ["node", "dist/main.js"]
