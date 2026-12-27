// Author: automapal-orcie-be-4
// #351 QA (#191 QA-1): stopAll returned 0 when `docker ps` failed and didn't count a failed `stop`; server stop() and
// `orcie down` swallowed it (`.catch(() => 0)`), and passing the stop deadline was silent. So `systemctl stop orcie` or
// `orcie down` ended cleanly while agent containers ran on. Each of these tests fails on main.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDockerRuntime, WORKSPACE_LABEL, type Exec } from "../../src/adapters/docker-runtime.js";
import { startServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { down, up, type Deps } from "../../src/cli/ops.js";
import { restart } from "../../src/cli/fleet.js";
import { createAgentContainers } from "../../src/domain/agent-containers.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { ContainersLeftRunning } from "../../src/ports.js";

const A = "a".repeat(12), B = "b".repeat(12), C = "c".repeat(12);

/** A scripted Docker CLI: `ps` lists `ids` (or fails), inspect gives each its label (or fails), `stop` fails for `stopFails`. */
function docker(o: { psFails?: boolean; ids?: string[]; labels?: Record<string, string>; inspectFails?: string[]; stopFails?: string[]; goneAtInspect?: string[]; goneAtStop?: string[] }) {
  const stops: string[] = [];
  const exec: Exec = async (argv) => {
    if (argv[0] === "ps") return o.psFails ? { code: 1, stdout: "", stderr: "Cannot connect to the Docker daemon" } : { code: 0, stdout: `${(o.ids ?? []).join("\n")}\n`, stderr: "" };
    const id = argv.at(-1)!;
    const gone = { code: 1, stdout: "", stderr: `Error response from daemon: No such container: ${id}` };
    if (argv[0] === "container" && argv[1] === "inspect") return o.goneAtInspect?.includes(id) ? gone : o.inspectFails?.includes(id) ? { code: 1, stdout: "", stderr: "error" } : { code: 0, stdout: `${o.labels?.[id] ?? "default"}\n`, stderr: "" };
    if (argv[0] === "stop") { stops.push(id); return o.goneAtStop?.includes(id) ? gone : o.stopFails?.includes(id) ? { code: 1, stdout: "", stderr: "error" } : { code: 0, stdout: "", stderr: "" }; }
    return { code: 0, stdout: "", stderr: "" };
  };
  return { exec, stops };
}
const rt = (s: ReturnType<typeof docker>) => createDockerRuntime({ workspaceId: "default", exec: s.exec });

describe("#351 QA: stopAll reports containers it left running", () => {
  it("a failed `docker ps` rejects (left unknown) instead of returning 0", async () => {
    const e = await rt(docker({ psFails: true })).stopAll().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ContainersLeftRunning);
    expect((e as ContainersLeftRunning).left).toBeUndefined();
  });
  it("a failed `docker stop` or inspect on one of ours rejects with how many stopped and how many were left", async () => {
    const s = docker({ ids: [A, B, C], inspectFails: [C], stopFails: [B] });
    const e = await rt(s).stopAll().catch((x: unknown) => x) as ContainersLeftRunning;
    expect(e).toBeInstanceOf(ContainersLeftRunning);
    expect([e.stopped, e.left]).toEqual([1, 2]);
    expect(e.message).toBe("2 agent containers didn't stop");
  });
  it("#1297: one gone by the inspect or the stop (exited with --rm) is not running, so not counted as left", async () => {
    const s = docker({ ids: [A, B, C], goneAtInspect: [B], goneAtStop: [C] });
    expect(await rt(s).stopAll()).toBe(1);
    expect(s.stops).toEqual([A, C]);
  });
  it("another namespace's container is still left alone and is not counted as left running", async () => {
    const s = docker({ ids: [A, B], labels: { [B]: "other" } });
    expect(await rt(s).stopAll()).toBe(1);
    expect(s.stops).toEqual([A]);
    expect(WORKSPACE_LABEL).toBe("com.automapal.orcie.workspace");
  });
});

describe("#351 QA: server stop() logs containers left running", () => {
  afterEach(() => { vi.restoreAllMocks(); });
  async function stopWith(stopAll: () => Promise<number>, deadline = 300) {
    const dir = mkdtempSync(join(tmpdir(), "orcie-351qa-"));
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const providers = createProviderRegistry(); providers.register(new FakeProvider("claude"));
      const runtime = new FakeRuntime(); runtime.stopAll = stopAll;
      const containers = createAgentContainers({ runtime, credentials: openFileCredentials(dir, "default"), image: "orcie-agent:1", dataDir: dir });
      const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, containers, hrProviderId: "claude", containerStopDeadlineMs: deadline });
      err.mockClear();
      await srv.stop();
      return err.mock.calls.map((c) => c.join(" ")).filter((l) => l.startsWith("shutdown:"));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  it("a stopAll that left containers running is logged with its reason", async () => {
    expect(await stopWith(async () => { throw new ContainersLeftRunning(3, 2); })).toEqual(["shutdown: 2 agent containers didn't stop; stop them with `orcie down`"]);
  }, 20_000);
  it("passing the deadline is logged", async () => {
    expect(await stopWith(() => new Promise<number>(() => undefined))).toEqual(["shutdown: the agents' containers didn't stop within 0.3 s and may still be running; stop them with `orcie down`"]);
  }, 20_000);
  it("a clean stop logs nothing", async () => {
    expect(await stopWith(async () => 4)).toEqual([]);
  }, 20_000);
});

describe("#351 QA: `orcie down` says when containers were left running", () => {
  it("exits non-zero and says so instead of 'Nothing was running'", async () => {
    const root = mkdtempSync(join(tmpdir(), "orcie-351qa-down-"));
    try {
      const dataDir = join(root, ".data"); mkdirSync(dataDir, { recursive: true });
      mkdirSync(join(root, "packages/server/dist"), { recursive: true }); writeFileSync(join(root, "packages/server/dist/main.js"), "");
      writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ version: 1, mode: "docker", port: 8097, model: "m", image: "orcie-agent:1" }));
      const runtime = new FakeRuntime(); runtime.stopAll = async () => { throw new ContainersLeftRunning(0, undefined); };
      const logs: string[] = [];
      const d: Deps = {
        root, dataDir, workspaceId: "default", credentials: openFileCredentials(dataDir, "default"), runtime, nodeVersion: "v22.23.4",
        log: (l) => logs.push(l), ask: async (_q, f) => f, confirm: async (_q, f) => f,
        run: async () => ({ code: 0, stdout: "", stderr: "" }), portFree: async () => true,
        get: async () => undefined, post: async () => undefined,
        spawnServer: () => 1, alive: () => false, signal: () => {}, sleep: async () => {}, signInClaude: async () => {},
      };
      expect(await down(d, 0)).toBe(1);
      expect(logs.join("\n")).toMatch(/only in part: Docker didn't list the agents' containers, so they may still be running\. Check that Docker is running/);
      expect(logs.join("\n")).not.toMatch(/Nothing was running/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

// 1297 review (lead): a restart must go on to up() when containers were left running, or one failed docker call during an
// auto-update leaves Orcie offline. Only `orcie down` itself exits 1. These fail on 3c90d25b.
describe("#351 QA: restarts still start Orcie when containers were left running", () => {
  let root: string; let dataDir: string;
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });
  function world(o: { buildId?: string; build?: string } = {}) {
    root = mkdtempSync(join(tmpdir(), "orcie-351qa-restart-")); dataDir = join(root, ".data");
    mkdirSync(join(root, "packages/server/dist"), { recursive: true }); writeFileSync(join(root, "packages/server/dist/main.js"), "");
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ version: 1, mode: "docker", port: 8097, model: "m", image: "orcie-agent:1" }));
    writeFileSync(join(dataDir, "server.pid"), "7\n");
    const alive = new Set([7]); let healthy = true; let spawned = 0; const logs: string[] = [];
    const runtime = new FakeRuntime(); runtime.stopAll = async () => { throw new ContainersLeftRunning(1, 2); };
    const d: Deps = {
      root, dataDir, workspaceId: "default", credentials: openFileCredentials(dataDir, "default"), runtime, nodeVersion: "v22.23.4",
      ...(o.buildId ? { buildId: o.buildId } : {}),
      log: (l) => logs.push(l), ask: async (_q, f) => f, confirm: async (_q, f) => f,
      run: async () => ({ code: 0, stdout: "1.0\n", stderr: "" }), portFree: async () => true,
      get: async (u) => u.endsWith("/api/health") ? (healthy ? { status: 200, body: {} } : undefined)
        : u.endsWith("/api/status") ? { status: 200, body: { version: "0.0.1", build: o.build ?? o.buildId ?? "dev" } }
        : u.includes("/api/fleet") ? { status: 200, body: { agents: [] } } : undefined,
      post: async () => undefined,
      spawnServer: () => { spawned++; alive.add(8); healthy = true; return 8; },
      alive: (pid) => alive.has(pid), signal: (pid) => { alive.delete(pid); healthy = false; }, sleep: async () => {}, signInClaude: async () => {},
    };
    return { d, logs, get spawned() { return spawned; } };
  }
  it("`orcie restart` warns and starts the server again", async () => {
    const w = world();
    const code = await restart(w.d, { now: true });
    expect(w.spawned).toBe(1);
    expect(code).toBe(0);
    expect(w.logs.join("\n")).toMatch(/only in part: 2 agent containers didn't stop\. 1 agent container stopped\. Starting Orcie again anyway/);
  });
  it("`orcie up` on a new build warns and starts the server again", async () => {
    const w = world({ buildId: "new", build: "old" });
    await up(w.d, { drainTimeoutMs: 0 });
    expect(w.spawned).toBe(1);
    expect(w.logs.join("\n")).toMatch(/Starting Orcie again anyway/);
  });
  it("`orcie down` itself still exits 1", async () => {
    const w = world();
    expect(await down(w.d, 0)).toBe(1);
    expect(w.logs.join("\n")).toMatch(/run `orcie down` again/);
  });
});
