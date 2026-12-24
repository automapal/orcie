// D139(c): the image builds' mirror settings (cli/mirrors.ts) and the Dockerfiles that take them. Author: automapal-backend-dev.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mirrorBuildArgs, mirrorsFromEnv, NODE_IMAGE_DIGEST, NODE_IMAGE_TAG } from "../../src/cli/mirrors.js";

const repo = join(__dirname, "../../../..");
const DOCKERFILES = ["packages/agent/Dockerfile", "packages/agent/Dockerfile.codex", "packages/agent/Dockerfile.gemini", "packages/browser/Dockerfile"];

describe("D139(c): mirror settings", () => {
  it("nothing set: no mirrors and no build args (the builds are exactly as before)", () => {
    expect(mirrorsFromEnv({})).toEqual({ ok: true, mirrors: {} });
    expect(mirrorsFromEnv({ ORCIE_NPM_REGISTRY: "  ", ORCIE_NODE_IMAGE: "" })).toEqual({ ok: true, mirrors: {} });
    expect(mirrorBuildArgs({})).toEqual([]);
    expect(mirrorBuildArgs(undefined)).toEqual([]);
  });

  it("plain addresses and a registry path to the pinned Node image are taken, trailing slashes dropped", () => {
    const r = mirrorsFromEnv({ ORCIE_NODE_IMAGE: `mirror.example.cn:5000/library/${NODE_IMAGE_TAG}`, ORCIE_NPM_REGISTRY: "https://registry.npmmirror.example/", ORCIE_APT_MIRROR: "http://mirrors.example.cn", ORCIE_PROTOC_BASE: "https://files.example.cn/github/protobuf/releases/download/", ORCIE_FFMPEG_BASE: "https://files.example.cn/github/ffmpeg-static/releases/download/", ORCIE_WHISPER_SRC_BASE: "https://files.example.cn/github/whisper.cpp/archive/refs/tags", ORCIE_WHISPER_BASE: "https://hf.example.cn/ggerganov/whisper.cpp/resolve/main/" });
    expect(r).toEqual({ ok: true, mirrors: { nodeImage: `mirror.example.cn:5000/library/${NODE_IMAGE_TAG}`, npmRegistry: "https://registry.npmmirror.example", aptMirror: "http://mirrors.example.cn", protocBase: "https://files.example.cn/github/protobuf/releases/download", ffmpegBase: "https://files.example.cn/github/ffmpeg-static/releases/download", whisperSrcBase: "https://files.example.cn/github/whisper.cpp/archive/refs/tags", whisperBase: "https://hf.example.cn/ggerganov/whisper.cpp/resolve/main" } });
    expect(mirrorBuildArgs(r.ok ? r.mirrors : undefined)).toEqual([
      "--build-arg", `NODE_IMAGE=mirror.example.cn:5000/library/${NODE_IMAGE_TAG}@${NODE_IMAGE_DIGEST}`, "--build-arg", "NPM_REGISTRY=https://registry.npmmirror.example",
      "--build-arg", "APT_MIRROR=http://mirrors.example.cn", "--build-arg", "PROTOC_BASE=https://files.example.cn/github/protobuf/releases/download",
      "--build-arg", "FFMPEG_BASE=https://files.example.cn/github/ffmpeg-static/releases/download",
      "--build-arg", "WHISPER_SRC_BASE=https://files.example.cn/github/whisper.cpp/archive/refs/tags", "--build-arg", "WHISPER_BASE=https://hf.example.cn/ggerganov/whisper.cpp/resolve/main",
    ]);
  });

  it("refuses anything but a plain address: credentials, a query, a fragment, spaces, quotes, shell characters, other schemes, a sed delimiter", () => {
    for (const v of ["https://user:pw@npm.example.org", "https://npm.example.org/?a=1", "https://npm.example.org/#x", "https://npm.example.org/a b", "https://npm.example.org/\"x", "https://npm.example.org/$(id)",
      "https://npm.example.org/;rm", "ftp://npm.example.org", "npm.example.org", "https://", "https://-bad.example", "https://npm.example.org/a#b", "https://npm.example.org/\nx", `https://${"a".repeat(300)}.org`]) {
      for (const key of ["ORCIE_NPM_REGISTRY", "ORCIE_APT_MIRROR", "ORCIE_PROTOC_BASE", "ORCIE_FFMPEG_BASE", "ORCIE_WHISPER_SRC_BASE", "ORCIE_WHISPER_BASE"]) {
        const r = mirrorsFromEnv({ [key]: v });
        expect(r.ok, `${key}=${v}`).toBe(false);
        if (!r.ok) expect(r.error).toContain(key);
      }
    }
  });

  it("the Node image must be the pinned tag from a registry path: another tag, no path, a digest swap or odd characters are refused", () => {
    for (const v of ["node:24.22.3-slim", "registry.example.org/library/node:22", "registry.example.org/library/node:latest", "registry.example.org/library/node:24.22.3-slim-evil",
      "registry.example.org/evil/notnode:24.22.3-slim", "Registry.example.org/library/node:24.22.3-slim", "registry.example.org/library/node:24.22.3-slim@sha256:00", "registry.example.org/ library/node:24.22.3-slim", "registry.example.org/library/node:22x23x4-slim"]) {
      const r = mirrorsFromEnv({ ORCIE_NODE_IMAGE: v });
      expect(r.ok, v).toBe(false);
      if (!r.ok) expect(r.error).toContain("ORCIE_NODE_IMAGE");
    }
  });
});

describe("D139(c): the Dockerfiles take the mirrors", () => {
  it("nothing reaches an image by npm without a committed lockfile and its integrity hashes (lead's rule: a mirror is only a transport)", () => {
    expect(NODE_IMAGE_DIGEST).toMatch(/^sha256:[0-9a-f]{64}$/);
    for (const f of DOCKERFILES) {
      for (const line of readFileSync(join(repo, f), "utf8").split("\n").filter((l) => /\bnpm (install|i|add)\b/.test(l) && !l.trimStart().startsWith("#"))) expect.fail(`${f}: npm install without a lockfile: ${line}`);
    }
    for (const dir of ["packages/agent/image/build-tools", "packages/agent/image/claude-code", "packages/browser/mcp"]) {
      const lock = JSON.parse(readFileSync(join(repo, dir, "package-lock.json"), "utf8")) as { packages: Record<string, { version?: string; integrity?: string; resolved?: string }> };
      const deps = Object.entries(lock.packages).filter(([k]) => k !== "");
      expect(deps.length, dir).toBeGreaterThan(0);
      for (const [k, v] of deps) expect(v.integrity, `${dir} ${k}`).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/);
    }
    const claude = JSON.parse(readFileSync(join(repo, "packages/agent/image/claude-code/package-lock.json"), "utf8")) as { packages: Record<string, { version?: string }> };
    expect(claude.packages["node_modules/@anthropic-ai/claude-code"]?.version).toBe("2.1.335");
    expect(claude.packages["node_modules/@anthropic-ai/claude-code-linux-x64"]?.version).toBe("2.1.335");
    expect(claude.packages["node_modules/@anthropic-ai/claude-code-linux-arm64"]?.version).toBe("2.1.335");
    const agent = readFileSync(join(repo, "packages/agent/Dockerfile"), "utf8");
    expect(agent).toContain("cd /opt/claude-code && npm ci --omit=dev");
    expect(agent).toContain("ln -s /opt/claude-code/node_modules/.bin/claude /usr/local/bin/claude && claude --version");
  });

  it("each pins the same Node tag as mirrors.ts, and every stage that runs apt or npm runs the mirror script first", () => {
    for (const f of DOCKERFILES) {
      const text = readFileSync(join(repo, f), "utf8");
      expect(text, f).toContain(`ARG NODE_IMAGE=${NODE_IMAGE_TAG}\n`);
      // Split into stages: each FROM starts one, and ARGs before a FROM don't reach inside it.
      for (const stage of text.split(/^FROM /m).slice(1)) {
        // #1001: a RUN's continuation lines count, and so do the pinned CLI fetches (fetch-codex.sh/fetch-gemini.sh run `npm pack`),
        // which skipped the mirror script and so failed where only the mirror reaches npm. [automapal-orcie-be-4]
        const runs = stage.replace(/\\\n/g, " ").split("\n").filter((l) => /^RUN .*(apt-get update|npm (install|ci|pack)|fetch-(codex|gemini)\.sh)/.test(l));
        if (runs.length === 0) continue;
        expect(stage, f).toMatch(/^ARG APT_MIRROR=$/m);
        expect(stage, f).toMatch(/^ARG NPM_REGISTRY=$/m);
        expect(stage, f).toContain("COPY tools/docker-mirrors.sh /tmp/docker-mirrors.sh");
        for (const r of runs) expect(r, f).toMatch(/^RUN sh \/tmp\/docker-mirrors\.sh && /);
      }
      if (text.includes("fetch-protoc.sh")) expect(text, f).toMatch(/ARG PROTOC_BASE=\n[\s\S]*ORCIE_PROTOC_BASE="\$PROTOC_BASE" sh \/tmp\/protoc-tools\/fetch-protoc\.sh/);
      // #196: every agent image fetches the pinned ffmpeg, through the mirror when one is set.
      if (f.startsWith("packages/agent/")) expect(text, f).toMatch(/ARG FFMPEG_BASE=\n[\s\S]*ORCIE_FFMPEG_BASE="\$FFMPEG_BASE" sh \/tmp\/ffmpeg-tools\/fetch-ffmpeg\.sh/);
      // #196: whisper-cli is built from the pinned source through its mirror, and the model's mirror is written into the image.
      if (f.startsWith("packages/agent/")) {
        expect(text, f).toMatch(/AS whisper\n[\s\S]*ARG WHISPER_SRC_BASE=\n[\s\S]*ORCIE_WHISPER_SRC_BASE="\$WHISPER_SRC_BASE" sh \/tmp\/whisper-tools\/fetch-whisper-src\.sh/);
        expect(text, f).toMatch(/ARG WHISPER_BASE=\n[\s\S]*printf 'WHISPER_BASE=%s\\n' "\$WHISPER_BASE" > \/usr\/local\/share\/orcie\/whisper-base/);
        expect(text, f).toContain("COPY tools/versions.env /usr/local/share/orcie/versions.env");
      }
    }
  });

  it("the release carries the mirror script, and fetch-protoc keeps its SHA-256 check whatever the base", () => {
    expect(readFileSync(join(repo, "scripts/package-release.sh"), "utf8")).toMatch(/cp [^\n]*tools\/docker-mirrors\.sh[^\n]*"\$out\/tools\/"/);
    const protoc = readFileSync(join(repo, "tools/fetch-protoc.sh"), "utf8");
    expect(protoc).toContain('base="${ORCIE_PROTOC_BASE:-https://github.com/protocolbuffers/protobuf/releases/download}"');
    expect(protoc.indexOf('[ "$got" = "$want" ]')).toBeGreaterThan(protoc.indexOf("${base%/}"));
    // #196: the same for ffmpeg, whose download and unpacked binary are both checked after the fetch from the base.
    expect(readFileSync(join(repo, "scripts/package-release.sh"), "utf8")).toMatch(/cp [^\n]*tools\/fetch-ffmpeg\.sh[^\n]*"\$out\/tools\/"/);
    const ffmpeg = readFileSync(join(repo, "tools/fetch-ffmpeg.sh"), "utf8");
    expect(ffmpeg).toContain('base="${ORCIE_FFMPEG_BASE:-https://github.com/eugeneware/ffmpeg-static/releases/download}"');
    expect(ffmpeg.indexOf('[ "$got" = "$gz_sha" ]')).toBeGreaterThan(ffmpeg.indexOf("${base%/}"));
    expect(ffmpeg.indexOf('[ "$got" = "$sha" ]')).toBeGreaterThan(ffmpeg.indexOf('[ "$got" = "$gz_sha" ]'));
    expect(readFileSync(join(repo, "scripts/package-release.sh"), "utf8")).toMatch(/cp [^\n]*tools\/fetch-whisper-src\.sh[^\n]*"\$out\/tools\/"/);
    const whisper = readFileSync(join(repo, "tools/fetch-whisper-src.sh"), "utf8");
    expect(whisper).toContain('base="${ORCIE_WHISPER_SRC_BASE:-https://github.com/ggml-org/whisper.cpp/archive/refs/tags}"');
    expect(whisper.indexOf('[ "$got" = "$WHISPER_CPP_SRC_SHA256" ]')).toBeGreaterThan(whisper.indexOf("${base%/}"));
    const script = readFileSync(join(repo, "tools/docker-mirrors.sh"), "utf8");
    expect(script).toContain('if [ -n "${APT_MIRROR:-}" ]');
    expect(script).toContain('npm config set --global registry "$NPM_REGISTRY"');
  });
});
