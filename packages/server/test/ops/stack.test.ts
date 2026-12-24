import { describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stackLayout, stackOf, stackRefusal, withoutStack } from "../../src/cli/stack.js";
import { namespaceFor, reset, setup, up, type Deps, type ResetDeps } from "../../src/cli/ops.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";

describe("#192 a second isolated stack", () => {
  const main = "/home/u/orcie/.data/local";
  it("reads the stack from --stack= or ORCIE_STACK, and refuses a bad or reserved name", () => {
    expect(stackOf({}, ["up"])).toBeUndefined();
    expect(stackOf({ ORCIE_STACK: "trial" }, ["up"])).toBe("trial");
    expect(stackOf({ ORCIE_STACK: "trial" }, ["up", "--stack=other"])).toBe("other");
    for (const bad of ["Trial", "../x", "a b", "1x", "x".repeat(21), "main", "default"]) expect(() => stackOf({}, [`--stack=${bad}`])).toThrow();
  });
  it("--stack <name> (a space) works like --stack=<name>, and both tokens leave argv", () => {
    expect(stackOf({}, ["reset", "--stack", "trial"])).toBe("trial");
    expect(withoutStack(["reset", "--stack", "trial", "--yes"])).toEqual(["reset", "--yes"]);
    expect(withoutStack(["reset", "--stack=trial", "--yes"])).toEqual(["reset", "--yes"]);
  });
  it("a --stack with no name is refused instead of running on the main Orcie", () => {
    expect(() => stackOf({ ORCIE_STACK: "trial" }, ["reset", "--stack"])).toThrow(/needs a name/);
    expect(() => stackOf({}, ["reset", "--stack", "--yes"])).toThrow(/needs a name/);
    expect(() => stackOf({}, ["reset", "--stacks=x"])).toThrow();
  });
  it("autostart, watch, update and setup/uninstall --server are refused on a stack, and only there", () => {
    for (const [c, f] of [["autostart", []], ["watch", []], ["update", []], ["setup", ["--server"]], ["uninstall", ["--server"]]] as const) {
      expect(stackRefusal(stackLayout("trial", main), c, f)).toContain("not available on a --stack");
      expect(stackRefusal(undefined, c, f)).toBeUndefined();
    }
    for (const [c, f] of [["setup", []], ["up", []], ["reset", []], ["uninstall", []]] as const) expect(stackRefusal(stackLayout("trial", main), c, f)).toBeUndefined();
  });
  it("two stacks get a different data folder, port, peer port and Docker namespace, none the main one's", () => {
    const a = stackLayout("trial", main); const b = stackLayout("test", main);
    expect(new Set([a.dataDir, b.dataDir, main]).size).toBe(3);
    expect(new Set([a.port, b.port, 8088]).size).toBe(3);
    expect(new Set([a.peerPort, b.peerPort, 7792, a.port, b.port]).size).toBe(5);
    expect(new Set([namespaceFor(a.dataDir), namespaceFor(b.dataDir), namespaceFor(main)]).size).toBe(3);
    expect(stackLayout("trial", main)).toEqual(a); // the same name is the same stack every time
  });

  function world(dataDir: string, stack?: Deps["stack"]) {
    const logs: string[] = []; const ran: string[] = []; const spawned: Array<Record<string, string>> = [];
    const deps = {
      root: join(dataDir, "..", "install"), dataDir, workspaceId: "default", credentials: openFileCredentials(dataDir, "default"), runtime: new FakeRuntime(), nodeVersion: "v24.22.3",
      ...(stack ? { stack } : {}), interactive: true, home: join(dataDir, "..", "home"),
      log: (l: string) => logs.push(l), ask: async (_q: string, f: string) => f, confirm: async (_q: string, f: boolean) => f,
      run: async (cmd: string, args: readonly string[]) => { ran.push([cmd, ...args].join(" ")); return { code: 0, stdout: "orcie-agent:1\n", stderr: "" }; },
      portFree: async () => true, get: async () => undefined, post: async () => undefined,
      spawnServer: (env: Record<string, string>) => { spawned.push(env); return 4242; },
      alive: () => false, signal: () => {}, sleep: async () => {},
    } as unknown as Deps;
    return { deps, logs, ran, spawned };
  }

  it("setup on a stack refuses when its peer port is taken (two names can hash to the same ports)", async () => {
    const base = mkdtempSync(join(process.env["TMPDIR"] ?? tmpdir(), "stack-"));
    const l = stackLayout("trial", join(base, "local"));
    mkdirSync(l.dataDir, { recursive: true });
    const w = world(l.dataDir, { name: "trial", port: l.port, peerPort: l.peerPort });
    const busy = new Set([l.peerPort]);
    const deps = { ...w.deps, portFree: async (p: number) => !busy.has(p) } as Deps;
    expect(await setup(deps, { fake: true, yes: true })).toBe(1);
    expect(w.logs.join("\n")).toContain(`peer port for stack "trial"`);
    expect(w.spawned).toEqual([]);
  });

  it("up on a stack starts its server on its own port, peer port and data folder", async () => {
    const base = mkdtempSync(join(process.env["TMPDIR"] ?? tmpdir(), "stack-"));
    const l = stackLayout("trial", join(base, "local"));
    mkdirSync(l.dataDir, { recursive: true });
    writeFileSync(join(l.dataDir, "settings.json"), JSON.stringify({ version: 1, port: l.port, mode: "fake", image: "orcie-agent:1", model: "m" }));
    const w = world(l.dataDir, { name: "trial", port: l.port, peerPort: l.peerPort });
    mkdirSync(join(base, "install/packages/server/dist"), { recursive: true }); writeFileSync(join(base, "install/packages/server/dist/main.js"), "");
    await up(w.deps).catch(() => 1); // the fake server never answers; only what it was started with matters
    expect(w.spawned[0]).toMatchObject({ ORCIE_PORT: String(l.port), ORCIE_PEER_PORT: String(l.peerPort), ORCIE_DATA_DIR: l.dataDir });
    rmSync(base, { recursive: true, force: true });
  });

  it("reset on a stack removes only its own data folder: not the main folder, images, key, login item or VM", async () => {
    const base = mkdtempSync(join(process.env["TMPDIR"] ?? tmpdir(), "stack-"));
    const mainDir = join(base, "local"); const l = stackLayout("trial", mainDir);
    for (const d of [mainDir, l.dataDir]) { mkdirSync(d, { recursive: true }); writeFileSync(join(d, "settings.json"), "{}"); writeFileSync(join(d, "orcie.db"), "x"); }
    const keyPath = join(base, "server.key"); writeFileSync(keyPath, "k");
    const w = world(l.dataDir, { name: "trial", port: l.port, peerPort: l.peerPort });
    const order: string[] = [];
    const r: ResetDeps = {
      deregister: async () => "none", autostartOff: async () => { order.push("autostart"); }, deleteVm: async () => { order.push("vm"); return "deleted"; }, keyPath,
    };
    const code = await reset(w.deps, r, { yes: true }); expect(w.logs.join("\n")).not.toContain("Not resetting"); expect(code).toBe(0);
    expect(existsSync(l.dataDir)).toBe(false);
    expect(existsSync(mainDir)).toBe(true); expect(existsSync(keyPath)).toBe(true);
    expect(order).toEqual([]);
    expect(w.ran.filter((c) => c.startsWith("docker image"))).toEqual([]);
    expect(w.logs.at(-1)).toBe("To start again: orcie setup --stack=trial");
    rmSync(base, { recursive: true, force: true });
  });
});
