// #1440 slice 2: the plugin supervisor, its JSON-RPC peer, personRef and the Docker flags (docs/design/plugin-host.md §3, §4).
// The plugin runs in-process: a fake PluginProcess whose other end is a second RPC peer. [automapal-orcie-be]
import { mkdtempSync, rmSync } from "node:fs";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLUGIN_API_VERSION, type PluginGrants } from "@orcie/contract";
import { createNotifier } from "../../src/domain/notifications.js";
import { buildPluginChannel } from "../../src/domain/plugin-channel.js";
import { newPluginInstallId, pluginPersonRef } from "../../src/domain/plugin-person-ref.js";
import { createRpcPeer, RPC, RpcError, type RpcHandler, type RpcPeer } from "../../src/domain/plugin-rpc.js";
import {
  createPluginSupervisor, pluginDockerArgs, SUPERVISOR_LIMITS, type PluginProcess, type PluginRunSpec,
} from "../../src/domain/plugin-supervisor.js";
import { dockerPluginSpawn } from "../../src/adapters/plugin-spawn.js";
import { openSqliteNotificationPrefs } from "../../src/adapters/sqlite-notification-prefs.js";
import type { AuditEvent } from "../../src/ports.js";

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

describe("#1440 plugin RPC peer (§4)", () => {
  function pair(handleA: RpcHandler, handleB: RpcHandler, maxBytes = 1024 * 1024) {
    const broken: string[] = [];
    let a!: RpcPeer; let b!: RpcPeer;
    a = createRpcPeer({ write: (l) => b.feed(l), handle: handleA, timeoutMs: 1000, maxBytes, onBroken: (r) => broken.push(`a ${r}`) });
    b = createRpcPeer({ write: (l) => a.feed(l), handle: handleB, timeoutMs: 1000, maxBytes, onBroken: (r) => broken.push(`b ${r}`) });
    return { a, b, broken };
  }

  it("calls both ways, passes an RpcError through and hides any other error's text", async () => {
    const { a, b } = pair(
      (m) => { if (m === "boom") throw new Error("secret path /data/x"); return { from: "a", m }; },
      (m, p) => { if (m === "no") throw new RpcError(RPC.refused, "not granted"); return { from: "b", p }; },
    );
    await expect(a.call("hi", { x: 1 })).resolves.toEqual({ from: "b", p: { x: 1 } });
    await expect(b.call("yo", {})).resolves.toEqual({ from: "a", m: "yo" });
    await expect(a.call("no", {})).rejects.toMatchObject({ code: RPC.refused, message: "not granted" });
    const e = await b.call("boom", {}).catch((x: RpcError) => x);
    expect(e).toMatchObject({ code: RPC.internal, message: "internal error" });
  });

  it("reassembles lines split across chunks and bytes split inside a character", async () => {
    const got: unknown[] = [];
    const out: string[] = [];
    const p = createRpcPeer({ write: (l) => out.push(l), handle: (_m, params) => { got.push(params); return 1; }, timeoutMs: 1000, maxBytes: 1000, onBroken: () => {} });
    const bytes = Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "m", params: { s: "日本" } })}\n`);
    for (let i = 0; i < bytes.length; i += 3) p.feed(bytes.subarray(i, i + 3));
    await flush();
    expect(got).toEqual([{ s: "日本" }]);
    expect(JSON.parse(out[0]!)).toEqual({ jsonrpc: "2.0", id: 1, result: 1 });
  });

  it("a line over the cap, or not JSON-RPC, closes the peer and rejects its open calls", async () => {
    for (const bad of ["x".repeat(200), "not json\n", `${JSON.stringify({ id: 1, method: "m" })}\n`]) {
      const broken: string[] = [];
      const p = createRpcPeer({ write: () => {}, handle: () => 1, timeoutMs: 1000, maxBytes: 100, onBroken: (r) => broken.push(r) });
      const open = p.call("wait", {});
      p.feed(bad);
      expect(p.closed).toBe(true);
      expect(broken).toHaveLength(1);
      await expect(open).rejects.toMatchObject({ code: RPC.closed });
      await expect(p.call("again", {})).rejects.toMatchObject({ code: RPC.closed });
    }
  });

  it("times a call out and ignores its late answer", async () => {
    vi.useFakeTimers();
    try {
      const out: string[] = [];
      const p = createRpcPeer({ write: (l) => out.push(l), handle: () => 1, timeoutMs: 50, maxBytes: 1000, onBroken: () => { throw new Error("broken"); } });
      const c = p.call("slow", {});
      const caught = c.catch((e: RpcError) => e);
      await vi.advanceTimersByTimeAsync(60);
      expect(await caught).toMatchObject({ code: RPC.timeout });
      p.feed(`${JSON.stringify({ jsonrpc: "2.0", id: 1, result: "late" })}\n`);
      expect(p.closed).toBe(false);
    } finally { vi.useRealTimers(); }
  });
});

describe("#1440 personRef (§4)", () => {
  const key = Buffer.alloc(32, 7);
  it("is stable for one install and differs across plugins, installs and people", () => {
    const install = newPluginInstallId();
    expect(install).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const r = pluginPersonRef(key, "feishu", install, "p1");
    expect(r).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(pluginPersonRef(key, "feishu", install, "p1")).toBe(r);
    expect(pluginPersonRef(key, "slack", install, "p1")).not.toBe(r);
    expect(pluginPersonRef(key, "feishu", newPluginInstallId(), "p1")).not.toBe(r);
    expect(pluginPersonRef(key, "feishu", install, "p2")).not.toBe(r);
    expect(pluginPersonRef(Buffer.alloc(32, 8), "feishu", install, "p1")).not.toBe(r);
    // length prefixes: moving a character between fields changes the ref
    expect(pluginPersonRef(key, "ab", "c", "p")).not.toBe(pluginPersonRef(key, "a", "bc", "p"));
  });
  it("refuses a short key", () => {
    expect(() => pluginPersonRef(Buffer.alloc(16), "a", "b", "c")).toThrow(/32 bytes/);
  });
});

describe("#1440 buildPluginChannel label (§2, lead's nit on #1463)", () => {
  it("refuses control, bidi and zero-width characters in the label", () => {
    for (const bad of ["Fei\u202eshu", "a\u200bb", "line\nbreak", "\u0007bell", "\ufeffbom", "x\u2066y"]) {
      expect(() => buildPluginChannel("feishu", { port: "notify", id: "bot", label: bad }, () => {})).toThrow(/control, direction or zero-width/);
    }
    expect(buildPluginChannel("feishu", { port: "notify", id: "bot", label: "Feishu 机器人" }, () => {}).label).toBe("Feishu 机器人");
  });
});

// ---- the supervisor ----

const grants: PluginGrants = { ports: { notify: [{ id: "bot", label: "Feishu" }] }, net: [], secrets: [], people: [] } as unknown as PluginGrants;
const spec: PluginRunSpec = { id: "feishu", installId: "inst1", grants, packageDir: "/data/plugins/feishu/1.0.0", entry: "dist/main.js", image: "orcie-plugin-node:1" };

/** One fake container: `plugin` is the plugin's RPC end; `exit()` ends it. */
interface FakeRun { plugin: RpcPeer; exit(code?: number | null): void; stderr(s: string): void; raw(s: string): void; killed: boolean; initialize?: unknown }

let dir = "";
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-26T10:00:00Z")); });
afterEach(() => { vi.useRealTimers(); if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

function setup(behave: (run: FakeRun, n: number) => RpcHandler = () => () => ({}), opts: { spawnThrows?: boolean } = {}) {
  dir = mkdtempSync(join(tmpdir(), "orcie-1440s-"));
  const audit: AuditEvent[] = [];
  const auditLog = { record: (e: AuditEvent) => { audit.push(e); }, recent: () => [] } as never;
  const notifier = createNotifier({ prefs: openSqliteNotificationPrefs(dir, "w1"), audit: auditLog, now: () => new Date() });
  const logs: string[] = [];
  const runs: FakeRun[] = [];
  const spawn = (): PluginProcess => {
    if (opts.spawnThrows) throw new Error("no docker");
    let out!: (c: string) => void; let err!: (c: string) => void; let onExit!: (c: number | null) => void;
    const run: FakeRun = {
      plugin: undefined as unknown as RpcPeer, killed: false,
      exit: (code = 1) => onExit(code), stderr: (s) => err(s), raw: (s) => out(s),
    };
    const h = behave(run, runs.length);
    run.plugin = createRpcPeer({
      write: (l) => queueMicrotask(() => out(l)),
      handle: (m, p) => { if (m === "initialize") run.initialize = p; return h(m, p); },
      timeoutMs: 60_000, maxBytes: 1024 * 1024, onBroken: () => {},
    });
    runs.push(run);
    return {
      write: (l) => queueMicrotask(() => run.plugin.feed(l)),
      kill: () => { run.killed = true; },
      onStdout: (cb) => { out = cb; }, onStderr: (cb) => { err = cb; }, onExit: (cb) => { onExit = cb; },
    };
  };
  const sup = createPluginSupervisor(spec, {
    spawn, notifier, audit: auditLog, now: () => new Date(),
    personRef: (id) => pluginPersonRef(Buffer.alloc(32, 1), spec.id, spec.installId, id),
    log: (lvl, t) => logs.push(`${lvl} ${t}`),
  });
  return { sup, notifier, audit, logs, runs };
}

/** A well-behaved plugin: registers its port, then sends ready. */
const good = (sent: unknown[] = []) => (run: FakeRun): RpcHandler => (m, p) => {
  if (m === "initialize") {
    void (async () => {
      await run.plugin.call("register", { port: "notify", id: "bot", label: "Feishu bot" });
      await run.plugin.call("ready", {});
    })();
    return {};
  }
  if (m === "notify.send") { sent.push(p); return { ok: true }; }
  throw new RpcError(RPC.methodNotFound, m);
};

describe("#1440 plugin supervisor: handshake (§4)", () => {
  it("sends initialize, adds the channel at ready (off by default) and sends notices with a personRef", async () => {
    const sent: unknown[] = [];
    const { sup, notifier, runs, audit } = setup(good(sent));
    sup.start();
    expect(sup.state()).toBe("starting");
    await flush();
    expect(runs[0]!.initialize).toEqual({ api: PLUGIN_API_VERSION, pluginId: "feishu", grants });
    expect(sup.state()).toBe("running");
    expect(notifier.list("p1")).toContainEqual(expect.objectContaining({ id: "feishu--bot", label: "Feishu bot", on: false }));
    expect(audit.map((e) => e.kind)).toContain("plugin.started");

    notifier.setOn("p1", "feishu--bot", true);
    await notifier.notify(["p1"], { title: "T", text: "X", link: "/c/1" });
    await flush();
    expect(sent).toEqual([{ id: "bot", personRef: pluginPersonRef(Buffer.alloc(32, 1), "feishu", "inst1", "p1"), notice: { title: "T", text: "X", link: "/c/1" } }]);
    expect(JSON.stringify(sent)).not.toContain("p1\"");
  });

  it("refuses an ungranted id, an unsafe label, defaultOn, other ports, a repeat and a register after ready", async () => {
    const answers: Record<string, unknown> = {};
    const { sup, notifier } = setup((run) => (m) => {
      if (m !== "initialize") return {};
      void (async () => {
        const tryCall = async (k: string, method: string, p: unknown) => {
          answers[k] = await run.plugin.call(method, p).then(() => "ok", (e: RpcError) => e.code);
        };
        await tryCall("ungranted", "register", { port: "notify", id: "other", label: "X" });
        await tryCall("unsafe", "register", { port: "notify", id: "bot", label: "Fei\u202eshu" });
        await tryCall("defaultOn", "register", { port: "notify", id: "bot", label: "X", defaultOn: true });
        await tryCall("signin", "register", { port: "signin", id: "bot", label: "X" });
        await tryCall("hooks", "register", { port: "hooks", events: ["message"] });
        await tryCall("first", "register", { port: "notify", id: "bot", label: "Feishu" });
        await tryCall("repeat", "register", { port: "notify", id: "bot", label: "Feishu" });
        await tryCall("ready", "ready", {});
        await tryCall("late", "register", { port: "notify", id: "bot", label: "Feishu" });
        await tryCall("ready2", "ready", {});
        await tryCall("fetch", "fetch", { url: "https://x" });
        await tryCall("kv", "kv.get", { key: "a" });
        await tryCall("nope", "nope", {});
        await tryCall("log", "log", { level: "info", text: "hi" });
        await tryCall("badlog", "log", { level: "loud", text: "hi" });
      })();
      return {};
    });
    sup.start();
    for (let i = 0; i < 20 && !("badlog" in answers); i++) await flush();
    expect(answers).toEqual({
      ungranted: RPC.refused, unsafe: RPC.invalidParams, defaultOn: RPC.invalidParams, signin: RPC.notAvailable, hooks: RPC.notAvailable,
      first: "ok", repeat: RPC.refused, ready: "ok", late: RPC.refused, ready2: RPC.refused, fetch: RPC.notAvailable, kv: RPC.notAvailable,
      nope: RPC.methodNotFound, log: "ok", badlog: RPC.invalidParams,
    });
    expect(notifier.list("p1").filter((c) => c.id.startsWith("feishu--")).map((c) => [c.id, c.on])).toEqual([["feishu--bot", false]]);
  });

  it("no channel reaches the notifier before ready, and a plugin that never sends ready is a crash after 20 s", async () => {
    const { sup, notifier, runs, audit } = setup((run) => (m) => {
      if (m === "initialize") void run.plugin.call("register", { port: "notify", id: "bot", label: "Feishu" });
      return {};
    });
    sup.start();
    await flush();
    expect(notifier.list("p1").some((c) => c.id === "feishu--bot")).toBe(false);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(sup.state()).toBe("starting");
    await vi.advanceTimersByTimeAsync(1);
    expect(sup.state()).toBe("backoff");
    expect(runs[0]!.killed).toBe(true);
    expect(audit).toContainEqual(expect.objectContaining({ kind: "plugin.crashed", detail: "feishu no_ready" }));
  });

  it("a protocol error (a non-JSON line) is a crash", async () => {
    const { sup, runs, audit, notifier } = setup(good());
    sup.start();
    await flush();
    expect(sup.state()).toBe("running");
    runs[0]!.raw("not json\n");
    expect(sup.state()).toBe("backoff");
    expect(runs[0]!.killed).toBe(true);
    expect(notifier.list("p1").some((c) => c.id === "feishu--bot")).toBe(false);
    expect(audit).toContainEqual(expect.objectContaining({ kind: "plugin.crashed", detail: "feishu protocol" }));
  });

  it("an initialize the plugin answers with an error is a crash", async () => {
    const { sup, audit } = setup(() => () => { throw new RpcError(RPC.internal, "nope"); });
    sup.start();
    await flush();
    expect(sup.state()).toBe("backoff");
    expect(audit).toContainEqual(expect.objectContaining({ kind: "plugin.crashed", detail: "feishu initialize_failed" }));
  });
});

describe("#1440 plugin supervisor: restarts (§3)", () => {
  it("restarts after 1 s, 2 s, 4 s, 8 s and is failing at the 5th crash in 10 min", async () => {
    const { sup, runs, audit, notifier } = setup(good());
    sup.start();
    await flush();
    expect(sup.state()).toBe("running");
    const delays = [1000, 2000, 4000, 8000];
    for (let i = 0; i < 4; i++) {
      runs[i]!.exit(1);
      expect(sup.state()).toBe("backoff");
      expect(notifier.list("p1").some((c) => c.id === "feishu--bot")).toBe(false);
      await vi.advanceTimersByTimeAsync(delays[i]! - 1);
      expect(runs).toHaveLength(i + 1);
      await vi.advanceTimersByTimeAsync(1);
      await flush();
      expect(runs).toHaveLength(i + 2);
      expect(sup.state()).toBe("running");
      expect(notifier.list("p1").some((c) => c.id === "feishu--bot")).toBe(true);
    }
    runs[4]!.exit(1);
    expect(sup.state()).toBe("failing");
    expect(audit.filter((e) => e.kind === "plugin.failing")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(SUPERVISOR_LIMITS.backoffMaxMs);
    expect(runs).toHaveLength(5);
    // the owner turns it on again: a fresh count
    sup.start();
    await flush();
    expect(sup.state()).toBe("running");
  });

  it("crashes spread over more than 10 min never reach failing, and the delay caps at 5 min", async () => {
    const { sup, runs } = setup(good());
    sup.start();
    await flush();
    for (let i = 0; i < 12; i++) {
      runs[i]!.exit(1);
      expect(sup.state()).toBe("backoff");
      await vi.advanceTimersByTimeAsync(SUPERVISOR_LIMITS.backoffMaxMs);
      await flush();
    }
    expect(sup.state()).toBe("running");
    // 9th restart onward waits the cap: 1,2,4,...,256 s then 300 s
    const at = runs.length;
    runs[at - 1]!.exit(1);
    await vi.advanceTimersByTimeAsync(SUPERVISOR_LIMITS.backoffMaxMs - 1);
    expect(runs).toHaveLength(at);
    await vi.advanceTimersByTimeAsync(1);
    expect(runs).toHaveLength(at + 1);
  });

  it("a spawn that throws is a crash with backoff, and stop() cancels the restart", async () => {
    const { sup, audit } = setup(good(), { spawnThrows: true });
    sup.start();
    expect(sup.state()).toBe("backoff");
    expect(audit).toContainEqual(expect.objectContaining({ kind: "plugin.crashed", detail: "feishu spawn_failed" }));
    sup.stop();
    expect(sup.state()).toBe("stopped");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sup.state()).toBe("stopped");
  });

  it("stop() kills the container, takes the channel off and keeps members' choices; a late exit is ignored", async () => {
    const { sup, runs, notifier } = setup(good());
    sup.start();
    await flush();
    notifier.setOn("p1", "feishu--bot", true);
    sup.stop();
    expect(runs[0]!.killed).toBe(true);
    expect(notifier.list("p1").some((c) => c.id === "feishu--bot")).toBe(false);
    await expect(sup.call("x", {})).rejects.toMatchObject({ code: RPC.closed });
    runs[0]!.exit(137);
    expect(sup.state()).toBe("stopped");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(runs).toHaveLength(1);
    sup.start();
    await flush();
    expect(notifier.list("p1")).toContainEqual(expect.objectContaining({ id: "feishu--bot", on: true }));
  });
});

describe("#1440 plugin supervisor: stderr (§3)", () => {
  it("goes to the log, capped at 64 KB a minute, with one note when the cap is hit", async () => {
    const { sup, runs, logs, audit } = setup(good());
    sup.start();
    await flush();
    const chunk = "e".repeat(10 * 1024);
    for (let i = 0; i < 10; i++) runs[0]!.stderr(chunk);
    const kept = logs.filter((l) => l.includes("stderr: ")).map((l) => l.split("stderr: ")[1]!).join("");
    expect(kept.length).toBe(SUPERVISOR_LIMITS.stderrBytesPerMinute);
    expect(logs.filter((l) => l.includes("over 64 KB"))).toHaveLength(1);
    expect(audit.some((e) => e.detail.includes("eeee"))).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    runs[0]!.stderr("next minute");
    expect(logs.at(-1)).toContain("stderr: next minute");
  });
});

describe("#1440 Docker flags (§3)", () => {
  it("has no network, no capabilities, a read-only root, a non-root user, caps, and only the package mounted", () => {
    const a = pluginDockerArgs(spec);
    const s = a.join(" ");
    for (const f of ["--network none", "--cap-drop ALL", "--security-opt no-new-privileges", "--read-only", "--user 65534:65534", "--pids-limit 64", "--memory 256m", "--cpus 0.5", "--name orcie-plugin-feishu"]) {
      expect(s).toContain(f);
    }
    expect(s).toContain("--tmpfs /tmp:rw,noexec,nosuid,size=16m");
    expect(a.filter((x) => x === "--mount")).toHaveLength(1);
    expect(s).toContain("type=bind,source=/data/plugins/feishu/1.0.0,target=/plugin,readonly");
    expect(a.filter((x) => x === "-v" || x === "--volume" || x === "--privileged" || x.includes("docker.sock"))).toEqual([]);
    const env = a.flatMap((x, i) => (a[i - 1] === "-e" ? [x] : []));
    expect(env).toEqual(["ORCIE_PLUGIN_ID=feishu", `ORCIE_API=${PLUGIN_API_VERSION}`]);
    expect(a.slice(-3)).toEqual(["orcie-plugin-node:1", "node", "/plugin/dist/main.js"]);
  });
  it("refuses a bad id, entry or package dir", () => {
    expect(() => pluginDockerArgs({ ...spec, id: "Bad;id" })).toThrow();
    expect(() => pluginDockerArgs({ ...spec, entry: "../x.js" })).toThrow();
    expect(() => pluginDockerArgs({ ...spec, entry: "/etc/x.js" })).toThrow();
    expect(() => pluginDockerArgs({ ...spec, packageDir: "/a,target=/,b" })).toThrow();
    expect(() => pluginDockerArgs({ ...spec, packageDir: "rel/dir" })).toThrow();
  });
  it("dockerPluginSpawn runs docker with those args and removes the container by name on kill", () => {
    const seen: string[][] = []; const removed: string[] = [];
    const fake = Object.assign(new EventEmitter(), { stdin: null, stdout: null, stderr: null, kill: () => true });
    const p = dockerPluginSpawn({ run: (argv) => { seen.push(argv); return fake as never; }, remove: (n) => removed.push(n) })(spec);
    expect(seen[0]).toEqual(pluginDockerArgs(spec));
    p.kill(); p.kill();
    expect(removed).toEqual(["orcie-plugin-feishu"]);
  });
});
