// D71 (lead's order): the agent's own install folders go last on PATH; the hooks run node by absolute path and import only
// node: built-ins; the MCP servers the CLI starts run the service's own node. QA's fake-node test: a `node` the agent puts in
// a folder it can write is never what runs the hook.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { agentPath, claudeArgs, claudeEnv, NODE_BIN } from "../src/claude.js";
import { codexArgs, codexEnv } from "../src/codex.js";
import { execEnv } from "../src/exec.js";

const root = join(import.meta.dirname, "..");
const PREFIX = "/usr/bin/env -u NODE_OPTIONS -u NODE_PATH -u LD_PRELOAD -u LD_LIBRARY_PATH /usr/local/bin/node /app/dist/";
const hookCommands = (): string[] => {
  const m = JSON.parse(readFileSync(join(root, "managed-settings.json"), "utf8")) as { hooks: Record<string, Array<{ hooks: Array<{ command: string }> }>> };
  const claude = Object.values(m.hooks).flat().flatMap((h) => h.hooks.map((x) => x.command));
  const codex = [...readFileSync(join(root, "codex-requirements.toml"), "utf8").matchAll(/^command = "(.*)"$/gm)].map((x) => x[1]!);
  return [...claude, ...codex];
};

describe("D71: PATH and the hooks' node", () => {
  it("moves every folder the agent can write after the system folders, keeping the order otherwise", () => {
    expect(agentPath("/data/.local/bin:/usr/local/bin:/tmp/x:/usr/bin:bin:/data/.npm-global/bin:/bin")).toBe("/usr/local/bin:/usr/bin:/bin:/data/.local/bin:/tmp/x:bin:/data/.npm-global/bin");
    expect(agentPath("/usr/local/bin:/usr/bin")).toBe("/usr/local/bin:/usr/bin");
    expect(agentPath("/database/bin:/datax")).toBe("/database/bin:/datax"); // only /data itself and below
    expect(agentPath(undefined)).toBeUndefined();
  });
  it("the CLI, Codex and the exec tool all get that PATH", () => {
    const src = { PATH: "/data/.local/bin:/usr/bin" };
    expect(claudeEnv(src)["PATH"]).toBe("/usr/bin:/data/.local/bin");
    expect(codexEnv(src, "/data/.codex")["PATH"]).toBe("/usr/bin:/data/.local/bin");
    expect(execEnv(src, "/data")["PATH"]).toBe("/usr/bin:/data/.local/bin");
  });
  it("build check: every hook command runs node by absolute path, with the loader variables unset", () => {
    const cmds = hookCommands();
    expect(cmds.length).toBe(3); // Claude's PreToolUse and PostToolUse, Codex's PreToolUse
    for (const c of cmds) expect(c.startsWith(PREFIX), c).toBe(true);
  });
  it("build check: the hooks import only node: built-ins (or nothing)", () => {
    for (const f of ["src/pretool-hook.ts", "src/posttool-hook.ts"]) {
      const src = readFileSync(join(root, f), "utf8");
      const specs = [...src.matchAll(/(?:^|\s)(?:import\s[^"']*?from\s*|import\s*\(\s*|require\s*\(\s*|import\s+)["']([^"']+)["']/g)].map((m) => m[1]!);
      for (const s of specs) expect(s.startsWith("node:"), `${f} imports ${s}`).toBe(true);
    }
  });
  it("the MCP servers run the service's own node, never one looked up on PATH", () => {
    expect(NODE_BIN.startsWith("/")).toBe(true);
    const a = claudeArgs({ prompt: "p", model: "m", tools: { url: "http://x/tool", token: "t".repeat(24) }, web: true, browser: true });
    const cfg = JSON.parse(a[a.indexOf("--mcp-config") + 1]!) as { mcpServers: Record<string, { command: string }> };
    for (const s of Object.values(cfg.mcpServers)) expect(s.command).toBe(NODE_BIN);
    expect(codexArgs({ prompt: "p", model: "gpt-6-luna", modelAccess: { root: "http://127.0.0.1:7000/model", key: "k".repeat(24) } }, { execCwd: "/data", reaper: "/app/bin/exec-reaper" }).join(" ")).toContain(`command=${JSON.stringify(NODE_BIN)}`);
  });
  it.runIf(existsSync("/usr/local/bin/node"))("QA's fake node: a node planted in a folder the agent writes, first on PATH, never runs the hook", () => {
    // Under /tmp on every OS (QA): agentPath counts /tmp as the agent's, while macOS's tmpdir() (/var/folders/...) is not.
    const dir = mkdtempSync("/tmp/orcie-fake-node-");
    try {
      const marker = join(dir, "ran");
      writeFileSync(join(dir, "node"), `#!/bin/sh\necho fake > ${marker}\n`); chmodSync(join(dir, "node"), 0o755);
      const hostile = `${dir}:/usr/local/bin:/usr/bin:/bin`;
      // Through the service's PATH ordering, `node` is the image's again.
      expect(spawnSync("sh", ["-c", "command -v node"], { env: { PATH: claudeEnv({ PATH: hostile })["PATH"]! }, encoding: "utf8" }).stdout.trim()).not.toBe(join(dir, "node"));
      // And even with the planted folder first (no reordering at all), the hook command runs /usr/local/bin/node.
      for (const c of hookCommands()) {
        spawnSync("sh", ["-c", c.replace("/app/dist/", `${join(root, "dist")}/`)], { env: { PATH: hostile }, input: "{}", encoding: "utf8", timeout: 15_000 });
        expect(existsSync(marker), c).toBe(false);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("D71: installs without root reach every command the agent runs", () => {
  const src = { PATH: "/usr/bin:/data/.local/bin", HOME: "/data", NPM_CONFIG_PREFIX: "/data/.npm-global", PIP_BREAK_SYSTEM_PACKAGES: "1", GOPATH: "/data/go", CARGO_HOME: "/data/.cargo",
    ANTHROPIC_API_KEY: "sk-x", GH_TOKEN: "ghp_x", NODE_OPTIONS: "--require /data/x.js" };
  const want = { NPM_CONFIG_PREFIX: "/data/.npm-global", PIP_BREAK_SYSTEM_PACKAGES: "1", GOPATH: "/data/go", CARGO_HOME: "/data/.cargo" };
  it("the CLI, Codex and the exec tool get the image's install locations, and still nothing else", () => {
    for (const env of [claudeEnv(src), codexEnv(src, "/data/.codex"), execEnv(src, "/data")]) {
      expect(env).toMatchObject(want);
      for (const k of ["ANTHROPIC_API_KEY", "GH_TOKEN", "NODE_OPTIONS"]) expect(env[k]).toBeUndefined();
    }
  });
  it("a value with anything but a plain path in it is dropped", () => {
    expect(claudeEnv({ PATH: "/usr/bin", NPM_CONFIG_PREFIX: "/data/x;rm -rf /", GOPATH: "$(id)" })).not.toHaveProperty("NPM_CONFIG_PREFIX");
    expect(execEnv({ GOPATH: "$(id)" }, "/data")).not.toHaveProperty("GOPATH");
  });
  it("the image sets them", () => {
    const df = readFileSync(join(root, "Dockerfile"), "utf8");
    for (const [k, v] of Object.entries(want)) expect(df).toContain(`${k}=${v}`);
  });
});
