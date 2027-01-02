# Agent image: non-root user, the agent service and the Claude CLI. Build from the repository root:
#   docker build -f packages/agent/Dockerfile -t orcie-agent:1 .
# Versions are pinned; bump them on purpose (the CLI version is also what the allowlist in src/claude.ts was written against).
# D139(c): NODE_IMAGE, APT_MIRROR, NPM_REGISTRY, PROTOC_BASE, FFMPEG_BASE, WHISPER_SRC_BASE and WHISPER_BASE may point at mirrors (orcie setup passes the ORCIE_* settings).
ARG NODE_IMAGE=node:24.22.3-slim

FROM ${NODE_IMAGE} AS build
ARG APT_MIRROR=
ARG NPM_REGISTRY=
COPY tools/docker-mirrors.sh /tmp/docker-mirrors.sh
WORKDIR /src
# Only the compiler is needed to build. D139(c): from a lockfile (image/build-tools), so npm checks every tarball against the
# integrity hash committed here, whichever registry (or mirror) serves it. /src/node_modules is found from packages/agent.
COPY packages/agent/image/build-tools/package.json packages/agent/image/build-tools/package-lock.json ./
RUN sh /tmp/docker-mirrors.sh && npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.base.json ./
COPY packages/agent packages/agent
WORKDIR /src/packages/agent
RUN /src/node_modules/.bin/tsc -p tsconfig.build.json

# exec-reaper (reaper/reaper.c): the subreaper the Codex runner's exec tool runs every command under. Built here, so the final
# image has no compiler.
FROM ${NODE_IMAGE} AS reaper
ARG APT_MIRROR=
ARG NPM_REGISTRY=
COPY tools/docker-mirrors.sh /tmp/docker-mirrors.sh
RUN sh /tmp/docker-mirrors.sh && apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev && rm -rf /var/lib/apt/lists/*
COPY packages/agent/reaper/reaper.c /src/reaper.c
RUN gcc -O2 -Wall -Wextra -Werror -o /exec-reaper /src/reaper.c

# whisper.cpp's whisper-cli for watch-video's transcript (#196, automapal-orcie-be-4): built here from the pinned source
# (tools/fetch-whisper-src.sh checks size and SHA-256), static and portable (GGML_NATIVE off: AVX2 on x86_64, NEON on arm64),
# stripped to about 2.4 MB, so the final image gets one binary and no compiler or cmake.
FROM ${NODE_IMAGE} AS whisper
ARG APT_MIRROR=
ARG NPM_REGISTRY=
ARG WHISPER_SRC_BASE=
COPY tools/docker-mirrors.sh /tmp/docker-mirrors.sh
RUN sh /tmp/docker-mirrors.sh && apt-get update && apt-get install -y --no-install-recommends ca-certificates curl cmake g++ make && rm -rf /var/lib/apt/lists/*
COPY tools/fetch-whisper-src.sh tools/versions.env /tmp/whisper-tools/
RUN tgz="$(ORCIE_WHISPER_SRC_BASE="$WHISPER_SRC_BASE" sh /tmp/whisper-tools/fetch-whisper-src.sh /tmp/whisper-src)" \
 && mkdir /src && tar -xzf "$tgz" -C /src --strip-components=1 \
 && cmake -S /src -B /build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF \
      -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF -DWHISPER_SDL2=OFF \
 && cmake --build /build -j"$(nproc)" --target whisper-cli \
 && strip -o /whisper-cli /build/bin/whisper-cli && /whisper-cli --help >/dev/null 2>&1

FROM ${NODE_IMAGE}
ARG APT_MIRROR=
ARG NPM_REGISTRY=
COPY tools/docker-mirrors.sh /tmp/docker-mirrors.sh
# The Claude CLI at the version in image/claude-code's lockfile (2.1.358, for Opus 5.6; the allowlists in src/claude.ts and the server's model proxy were re-measured on it).
# D139(c): npm ci checks it and its platform package against the integrity hashes committed there, whichever registry serves
# them; its install script only copies the platform binary (no download). Root-owned, on PATH as /usr/local/bin/claude.
COPY packages/agent/image/claude-code/package.json packages/agent/image/claude-code/package-lock.json /opt/claude-code/
RUN sh /tmp/docker-mirrors.sh && cd /opt/claude-code && npm ci --omit=dev --no-audit --no-fund && npm cache clean --force \
 && ln -s /opt/claude-code/node_modules/.bin/claude /usr/local/bin/claude && claude --version
# D150: DeepSeek Harness, the runtime for DeepSeek agents, at the version in image/dsh's lockfile (0.3.0-rc.4). Its profiles and
# plugins resolve from this installation; dsh is on PATH. Root-owned like the Claude CLI.
COPY packages/agent/image/dsh/package.json packages/agent/image/dsh/package-lock.json /opt/dsh/
RUN sh /tmp/docker-mirrors.sh && cd /opt/dsh && npm ci --omit=dev --no-audit --no-fund && npm cache clean --force \
 && ln -s /opt/dsh/node_modules/.bin/dsh /usr/local/bin/dsh && dsh --version
# git is also what the code-host credential (D66) works through.
# D71: what an agent with sudo (the owner's per-agent switch) uses to work in its own container. sudo is passwordless for any
# user, but it only works in a container the server starts with sudo on: every other agent container runs with no capabilities,
# no-new-privileges and a read-only root, where the setuid bit does nothing. gh from Debian (no extra apt source).
# #217, Author: automapal-orcie-be-3. Playwright `npx playwright install-deps chromium` dependencies for Debian 12. The direct packages add 83.1 MiB
# Installed-Size before dependencies (Debian bookworm metadata; image layers are compressed).
RUN sh /tmp/docker-mirrors.sh && apt-get update \
 && apt-get install -y --no-install-recommends sudo git gh build-essential python3 python3-pip python3-venv ca-certificates openssh-client curl unzip jq ripgrep procps iptables \
    xvfb \
    fonts-noto-color-emoji \
    fonts-unifont \
    libfontconfig1 \
    libfreetype6 \
    xfonts-scalable \
    fonts-liberation \
    fonts-ipafont-gothic \
    fonts-wqy-zenhei \
    fonts-tlwg-loma-otf \
    fonts-freefont-ttf \
    libasound2 \
    libatk-bridge2.0-0 \
    libatk1.0-0 \
    libatspi2.0-0 \
    libcairo2 \
    libcups2 \
    libdbus-1-3 \
    libdrm2 \
    libgbm1 \
    libglib2.0-0 \
    libnspr4 \
    libnss3 \
    libpango-1.0-0 \
    libx11-6 \
    libxcb1 \
    libxcomposite1 \
    libxdamage1 \
    libxext6 \
    libxfixes3 \
    libxkbcommon0 \
    libxrandr2 \
 && rm -rf /var/lib/apt/lists/* \
 && echo "ALL ALL=(ALL:ALL) NOPASSWD: ALL" > /etc/sudoers.d/orcie-agent && chmod 0440 /etc/sudoers.d/orcie-agent && visudo -cf /etc/sudoers.d/orcie-agent
# protoc (pinned, SHA-256 checked) through the repository's own tools/fetch-protoc.sh, run in this image with its own curl and
# unzip: the build fails if the script can't run here, which is the check the owner's developer agents need (lead, 0.0.86).
ARG PROTOC_BASE=
COPY tools/fetch-protoc.sh tools/versions.env /tmp/protoc-tools/
RUN bin="$(HOME=/tmp/protoc-home ORCIE_PROTOC_BASE="$PROTOC_BASE" sh /tmp/protoc-tools/fetch-protoc.sh)" \
 && install -m 0755 "$bin" /usr/local/bin/protoc && cp -r "$(dirname "$(dirname "$bin")")/include/." /usr/local/include/ \
 && rm -rf /tmp/protoc-tools /tmp/protoc-home \
 && protoc --version && curl --version >/dev/null && unzip -v >/dev/null && jq --version && git --version && gh --version >/dev/null
# ffmpeg for watch-video: one static binary (about 80 MB on x86_64, 51 MB on arm64, against +158 MB for Debian's package), pinned in
# tools/versions.env and checked for size and SHA-256 by tools/fetch-ffmpeg.sh, so the build fails on a download nobody reviewed.
ARG FFMPEG_BASE=
COPY tools/fetch-ffmpeg.sh tools/versions.env /tmp/ffmpeg-tools/
RUN bin="$(ORCIE_FFMPEG_BASE="$FFMPEG_BASE" sh /tmp/ffmpeg-tools/fetch-ffmpeg.sh "" /tmp/ffmpeg-out)" \
 && install -m 0755 "$bin" /usr/local/bin/ffmpeg && rm -rf /tmp/ffmpeg-tools /tmp/ffmpeg-out \
 && ffmpeg -version | head -1
# The transcript (#196): whisper-cli from the stage above, the pins (watch-video reads the speech model's file name, size and
# SHA-256 from this copy), and the model's download address: ORCIE_WHISPER_BASE (D139(c)) when set, else Hugging Face.
ARG WHISPER_BASE=
COPY --from=whisper /whisper-cli /usr/local/bin/whisper-cli
COPY tools/versions.env /usr/local/share/orcie/versions.env
RUN printf 'WHISPER_BASE=%s\n' "$WHISPER_BASE" > /usr/local/share/orcie/whisper-base \
 && chmod 0755 /usr/local/share/orcie /usr/local/bin/whisper-cli && chmod 0644 /usr/local/share/orcie/versions.env /usr/local/share/orcie/whisper-base \
 && whisper-cli --help >/dev/null 2>&1
WORKDIR /app
COPY --from=build /src/packages/agent/package.json ./package.json
COPY --from=build /src/packages/agent/dist ./dist
COPY --from=reaper /exec-reaper /app/bin/exec-reaper
COPY packages/agent/bin/watch-video /usr/local/bin/watch-video
# D66: git's credential helper and the system git config naming it, root-owned so the agent cannot change either. The token
# comes from the server for the running turn and is never stored in the container.
COPY packages/agent/bin/git-credential-orcie /usr/local/bin/git-credential-orcie
# D66: `gh` gets the same token for one call only (bin/gh); /usr/local/bin comes before Debian's /usr/bin/gh on PATH.
COPY packages/agent/bin/gh /usr/local/bin/gh
# #372: the platform's tools as shell commands for the Claude runner (orcie-tool + a symlink per command, every CLI_TOOLS name; d372-audit 5 checks the list), so no MCP tool
# schema for them rides in the session; the vault tools stay on the MCP server (D69).
COPY packages/agent/bin/orcie-tool /usr/local/bin/orcie-tool
RUN chmod 0755 /usr/local/bin/orcie-tool \
 && for t in remember recall list_rooms read_room send_message remind_me still_working task_next task_add task_finish list_reminders cancel_reminder promise_add promise_list promise_done promise_cancel ask_owner check_request use_approval report_status fetch_file share_file request_browser_help hire_agent propose_plan set_agent_org create_room room_note self_update runbook_list runbook_read runbook_write runbook_delete list_todo_recipients assign_todo check_todo withdraw_todo room_members manage_room; do ln -s orcie-tool "/usr/local/bin/$t"; done
COPY packages/agent/gitconfig /etc/gitconfig
# D152: a sudo container reads its system git config from here (GIT_CONFIG_SYSTEM): a read-only volume holds this directory, and /etc/gitconfig is one file.
COPY packages/agent/gitconfig /usr/local/share/orcie/gitconfig
# The tool hooks (D37, D39) as managed settings: root-owned, so the agent cannot change them, and they apply even though the
# CLI runs with --setting-sources "" (no user or project settings, which the agent could write).
COPY packages/agent/managed-settings.json /etc/claude-code/managed-settings.json
RUN chmod 0644 /etc/claude-code/managed-settings.json /etc/gitconfig && chmod 0755 /usr/local/bin/git-credential-orcie /usr/local/bin/gh \
 && [ "$(command -v gh)" = /usr/local/bin/gh ] && gh --version >/dev/null \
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
