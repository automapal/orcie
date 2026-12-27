// [automapal-orcie-be-3] #1470: `orcie disk-cleanup on|off|status` is the owner's switch; `up` passes "off" to the server as
// ORCIE_DISK_CLEANUP, and a server install's env file can set it too.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { diskCleanupCommand, passthroughEnv, readSettings, up, type Deps } from "../../src/cli/ops.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";

let root: string, dataDir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "orcie-diskcli-")); dataDir = join(root, "data"); mkdirSync(dataDir);
  mkdirSync(join(root, "packages/server/dist"), { recursive: true }); writeFileSync(join(root, "packages/server/dist/main.js"), "");
  writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ version: 1, port: 8089, mode: "fake", image: "orcie-agent:1", model: "m" }));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function world() {
  const out: string[] = []; const spawned: Record<string, string>[] = []; let healthy = false;
  const deps: Deps = {
    root, dataDir, workspaceId: "default", credentials: openFileCredentials(dataDir, "default"), runtime: new FakeRuntime(), nodeVersion: "v24.1.0",
    log: (l) => out.push(l), ask: async (_q, f) => f, confirm: async (_q, f) => f,
    run: async () => ({ code: 0, stdout: "", stderr: "" }), portFree: async () => true,
    get: async (u) => (u.endsWith("/api/health") && healthy ? { status: 200, body: { ok: true } } : undefined), post: async () => undefined,
    spawnServer: (env) => { spawned.push(env); writeFileSync(join(dataDir, "service-token"), "tok\n"); healthy = true; return 4001; },
    alive: () => false, signal: () => {}, sleep: async () => {}, signInClaude: async () => {},
  };
  return { deps, out, spawned };
}

describe("orcie disk-cleanup", () => {
  it("on by default; off saves it and says it applies after a restart; on removes it again", () => {
    const w = world();
    expect(diskCleanupCommand(w.deps, ["status"])).toBe(0);
    expect(w.out.at(-1)).toMatch(/is on.*never touches memory/);
    expect(diskCleanupCommand(w.deps, ["off"])).toBe(0);
    expect(readSettings(w.deps)?.diskCleanup).toBe(false);
    expect(w.out.at(-1)).toMatch(/off after `orcie restart`.*85%/);
    diskCleanupCommand(w.deps, ["status"]);
    expect(w.out.at(-1)).toMatch(/is off/);
    expect(diskCleanupCommand(w.deps, ["on"])).toBe(0);
    expect(JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8"))).not.toHaveProperty("diskCleanup");
  });

  it("refuses an unknown word, and before setup", () => {
    const w = world();
    expect(diskCleanupCommand(w.deps, ["sideways"])).toBe(1);
    rmSync(join(dataDir, "settings.json"));
    expect(diskCleanupCommand(w.deps, ["off"])).toBe(1);
  });

  it("up passes off to the server, and nothing while it is on; the env file's switch passes through", async () => {
    let w = world();
    expect(await up(w.deps)).toBe(0);
    expect(w.spawned[0]!["ORCIE_DISK_CLEANUP"]).toBeUndefined();
    diskCleanupCommand(w.deps, ["off"]);
    rmSync(join(dataDir, "server.pid"), { force: true });
    w = world();
    expect(await up(w.deps)).toBe(0);
    expect(w.spawned[0]!["ORCIE_DISK_CLEANUP"]).toBe("off");
    expect(passthroughEnv({ ORCIE_DISK_CLEANUP: "off", HOME: "/h" })).toEqual({ ORCIE_DISK_CLEANUP: "off" });
  });
});
