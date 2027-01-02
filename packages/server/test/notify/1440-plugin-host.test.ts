// #1440 slice 2 [automapal-orcie-be]: the plugin supervisor, JSON-RPC link, Docker flags, personRef, person.forget queue and
// "Link my account" (docs/design/plugin-host.md §3, §4, §7). A fake process stands in for the container.
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginGrants } from "@orcie/contract";
import { createNotifier } from "../../src/domain/notifications.js";
import { createPluginHost, escapeLogText, PLUGIN_STDERR, type InstalledPlugin } from "../../src/domain/plugin-host.js";
import { createPluginRpc, PluginRpcError } from "../../src/domain/plugin-rpc.js";
import { dockerPluginProcesses, pluginDockerArgs } from "../../src/adapters/plugin-docker.js";
import { openSqlitePlugins } from "../../src/adapters/sqlite-plugins.js";
import { openSqliteNotificationPrefs } from "../../src/adapters/sqlite-notification-prefs.js";
import { startServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import type { AuditEvent, PluginProcess, PluginProcessSpec } from "../../src/ports.js";

/** Set to make the next 32-byte randomBytes (the link state) these bytes; every other call stays random. */
let forcedState: Buffer | undefined;
vi.mock("node:crypto", async (orig) => {
  const real = await orig<typeof import("node:crypto")>();
  const randomBytes = ((n: number, ...rest: unknown[]) => {
    if (n === 32 && forcedState && rest.length === 0) { const b = forcedState; forcedState = undefined; return b; }
    return (real.randomBytes as (...a: unknown[]) => unknown)(n, ...rest);
  }) as typeof real.randomBytes;
  return { ...real, default: { ...real, randomBytes }, randomBytes };
});

type Handler = (params: Record<string, unknown>, fp: FakePlugin) => unknown;
/** A fake plugin: answers the host's calls from `handlers` and can call the host. */
class FakePlugin implements PluginProcess {
  calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  killed = false;
  private out?: (c: string) => void;
  private err?: (c: string) => void;
  private exit?: (c: number | null) => void;
  private next = 1000;
  private waiting = new Map<number, (m: Record<string, unknown>) => void>();
  constructor(readonly spec: PluginProcessSpec, readonly handlers: Record<string, Handler>) {}
  write(line: string) {
    const m = JSON.parse(line) as Record<string, unknown>;
    if (typeof m.method === "string") {
      this.calls.push({ method: m.method, params: m.params as Record<string, unknown> });
      const h = this.handlers[m.method];
      if (!h) return; // never answers: the host's call times out
      void Promise.resolve().then(async () => {
        try { this.reply({ jsonrpc: "2.0", id: m.id, result: await h(m.params as Record<string, unknown>, this) }); } catch (e) {
          this.reply({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: String((e as Error).message), data: { code: (e as Error).message } } });
        }
      });
    } else this.waiting.get(m.id as number)?.(m);
  }
  reply(m: object) { this.out?.(`${JSON.stringify(m)}\n`); }
  call(method: string, params: object): Promise<Record<string, unknown>> {
    const id = this.next++;
    return new Promise((ok) => { this.waiting.set(id, ok); this.reply({ jsonrpc: "2.0", id, method, params }); });
  }
  stdout(c: string) { this.out?.(c); }
  stderr(c: string) { this.err?.(c); }
  die(code: number | null = 1) { this.exit?.(code); }
  onStdout(cb: (c: string) => void) { this.out = cb; }
  onStderr(cb: (c: string) => void) { this.err = cb; }
  onExit(cb: (c: number | null) => void) { this.exit = cb; }
  kill() { if (this.killed) return; this.killed = true; this.exit?.(null); }
}

const grants = (extra: Partial<PluginGrants> = {}): PluginGrants => ({
  ports: { notify: [{ id: "bot", label: "Bot", link: true }, { id: "plain", label: "Plain" }] }, net: ["open.example.com"], secrets: [], people: [], ...extra,
});
const plugin = (pluginId = "feishu", g = grants()): InstalledPlugin => ({ pluginId, packageDir: `/srv/plugins/${pluginId}`, entry: "index.js", grants: g });
/** Registers `bot` and `plain` then says ready, as a well-behaved plugin does after initialize. */
const boot = (ids = ["bot", "plain"]): Handler => (_p, fp) => {
  void (async () => {
    for (const id of ids) await fp.call("register", { port: "notify", id, label: id });
    await fp.call("ready", {});
  })();
  return {};
};

let dir = "";
let clock = new Date("2026-12-27T10:00:00Z");
beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); clock = new Date("2026-12-27T10:00:00Z"); });
afterEach(() => { vi.useRealTimers(); if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

function setup(handlers: Record<string, Handler> = { initialize: boot() }, key = Buffer.alloc(32, 7)) {
  dir = mkdtempSync(join(tmpdir(), "orcie-1440h-"));
  const prefs = openSqliteNotificationPrefs(dir, "w1");
  const store = openSqlitePlugins(dir, "w1");
  const log: AuditEvent[] = [];
  const audit = { record: (e: AuditEvent) => { log.push(e); }, recent: () => [] } as never;
  const notifier = createNotifier({ prefs, audit, now: () => clock });
  const procs: FakePlugin[] = [];
  const host = createPluginHost({
    notifier, prefs, store, audit, now: () => clock, serverKey: { load: () => key },
    processes: (spec) => { const p = new FakePlugin(spec, handlers); procs.push(p); return p; },
  });
  const lines = (kind: string) => log.filter((e) => e.kind === kind).map((e) => e.detail);
  return { host, notifier, prefs, store, procs, lines, log };
}
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

describe("#1440 plugin JSON-RPC link (§4)", () => {
  const peer = (over: Partial<Parameters<typeof createPluginRpc>[0]> = {}) => {
    const out: string[] = [], broke: string[] = [];
    const rpc = createPluginRpc({ write: (l) => out.push(l), onCall: () => ({}), onProtocolError: (c) => broke.push(c), ...over });
    return { rpc, out, broke };
  };
  it("ends the link on a line over 1 MB, even one never finished", () => {
    const a = peer();
    a.rpc.feed("x".repeat(1024 * 1024 + 1));
    expect(a.broke).toEqual(["too_large"]);
    expect(a.rpc.closed).toBe(true);
    const b = peer();
    b.rpc.feed(`${"y".repeat(1024 * 1024 + 1)}\n`);
    expect(b.broke).toEqual(["too_large"]);
  });
  it("times a call out after 10 s and rejects pending calls on close", async () => {
    const { rpc } = peer();
    const p = rpc.call("person.forget", {});
    vi.advanceTimersByTime(10_000);
    await expect(p).rejects.toMatchObject({ code: "timeout" });
    const q = rpc.call("person.forget", {});
    rpc.close();
    await expect(q).rejects.toMatchObject({ code: "closed" });
  });
  it("keeps a plugin's error code only when it is a short plain word", async () => {
    const { rpc, out } = peer();
    const a = rpc.call("m", {}), b = rpc.call("m", {});
    rpc.feed(`${JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: 1, message: "x", data: { code: "rate_limited" } } })}\n`);
    rpc.feed(`${JSON.stringify({ jsonrpc: "2.0", id: 2, error: { code: 1, message: "Bearer abc.def leaked!" } })}\n`);
    await expect(a).rejects.toMatchObject({ code: "rate_limited" });
    await expect(b).rejects.toMatchObject({ code: "error" });
    expect(out).toHaveLength(2);
  });
  it("breaks on bad JSON or a bad shape, and answers the plugin's calls with the code only", async () => {
    const a = peer(); a.rpc.feed("{nope\n"); expect(a.broke).toEqual(["bad_json"]);
    const b = peer(); b.rpc.feed("[1]\n"); expect(b.broke).toEqual(["bad_message"]);
    const c = peer({ onCall: () => { throw new PluginRpcError("not_granted"); } });
    c.rpc.feed(`${JSON.stringify({ jsonrpc: "2.0", id: 9, method: "register", params: {} })}\n`);
    await settle();
    expect(JSON.parse(c.out[0]!)).toEqual({ jsonrpc: "2.0", id: 9, error: { code: -32000, message: "not_granted", data: { code: "not_granted" } } });
  });
});

describe("#1440 plugin container flags (§3)", () => {
  it("runs with no network, no capabilities, a read-only root, caps, the package read-only and two env vars", () => {
    const a = pluginDockerArgs({ pluginId: "feishu", packageDir: "/srv/p/feishu", entry: "dist/index.js" }, { workspaceId: "w1" }, "a1b2c3d4");
    const s = a.join(" ");
    for (const f of ["run -i --rm --init", "--name orcie-plugin-feishu-a1b2c3d4", "--network none", "--user 1000:1000", "--cap-drop ALL",
      "--security-opt no-new-privileges", "--read-only", "--tmpfs /tmp:rw,nosuid,nodev,size=16m", "--cpus 1", "--memory 256m",
      "--memory-swap 256m", "--pids-limit 64", "--mount type=bind,source=/srv/p/feishu,target=/plugin,readonly"]) expect(s).toContain(f);
    expect(a.filter((x, i) => a[i - 1] === "--env")).toEqual(["ORCIE_PLUGIN_ID=feishu", expect.stringMatching(/^ORCIE_API=/)]);
    expect(s).not.toMatch(/docker\.sock|--privileged|-v |--volume|--cap-add/);
    expect(a.slice(-3)).toEqual(["node:20-bookworm-slim", "node", "/plugin/dist/index.js"]);
    expect(() => pluginDockerArgs({ pluginId: "x1", packageDir: "/p", entry: "../etc/passwd" }, { workspaceId: "w1" }, "r")).toThrow();
    expect(() => pluginDockerArgs({ pluginId: "x1", packageDir: "/p", entry: "/etc/passwd" }, { workspaceId: "w1" }, "r")).toThrow();
  });
});

describe("#1440 plugin supervisor (§3, §4)", () => {
  it("initialize → register → ready, then its granted channels are in the notifier as <pluginId>--<id>", async () => {
    const { host, notifier, procs, lines } = setup();
    host.add(plugin());
    await settle();
    expect(procs[0]!.calls[0]).toMatchObject({ method: "initialize", params: { pluginId: "feishu" } });
    expect(host.status("feishu")).toBe("running");
    expect(lines("plugin.started")).toEqual(["feishu"]);
    expect(notifier.list("p1").map((c) => c.id).sort()).toEqual(["feishu--bot", "feishu--plain"]);
  });

  it("refuses a register not granted, signin and hooks, another port, and any register after ready", async () => {
    const got: unknown[] = [];
    const { host, notifier } = setup({ initialize: (_p, fp) => {
      void (async () => {
        got.push(await fp.call("register", { port: "notify", id: "other", label: "x" }));
        got.push(await fp.call("register", { port: "signin", id: "bot" }));
        got.push(await fp.call("register", { port: "hooks", id: "bot" }));
        got.push(await fp.call("register", { port: "vault", id: "bot" }));
        got.push(await fp.call("register", { port: "notify", id: "bot", label: "x", extra: 1 }));
        got.push(await fp.call("fetch", { url: "https://open.example.com/" }));
        await fp.call("ready", {});
        got.push(await fp.call("register", { port: "notify", id: "plain", label: "x" }));
      })();
      return {};
    } });
    host.add(plugin());
    await settle(); await settle();
    expect(got.map((m) => (m as { error?: { data: { code: string } } }).error?.data.code))
      .toEqual(["not_granted", "not_granted", "not_granted", "bad_port", "bad_register", "not_implemented", "after_ready"]);
    expect(notifier.list("p1")).toEqual([]);
  });

  it("a crash drops its channels, audits it and restarts after 1 s, 2 s, 4 s …; 5 crashes in 10 min is failing", async () => {
    const { host, notifier, procs, lines } = setup();
    host.add(plugin());
    await settle();
    procs[0]!.die(3);
    expect(notifier.list("p1")).toEqual([]);
    expect(lines("plugin.crashed")).toEqual(["feishu 3"]);
    expect(host.status("feishu")).toBe("stopped");
    vi.advanceTimersByTime(999); expect(procs).toHaveLength(1);
    vi.advanceTimersByTime(1); expect(procs).toHaveLength(2);
    await settle();
    expect(host.status("feishu")).toBe("running");
    procs[1]!.die(1);
    vi.advanceTimersByTime(1999); expect(procs).toHaveLength(2);
    vi.advanceTimersByTime(1); expect(procs).toHaveLength(3);
    procs[2]!.die(1); vi.advanceTimersByTime(4000); expect(procs).toHaveLength(4);
    procs[3]!.die(1); vi.advanceTimersByTime(8000); expect(procs).toHaveLength(5);
    procs[4]!.die(1);
    expect(host.status("feishu")).toBe("failing");
    expect(lines("plugin.failing")).toEqual(["feishu"]);
    vi.advanceTimersByTime(60 * 60_000);
    expect(procs).toHaveLength(5);
  });

  it("crashes spread over more than 10 minutes never make it failing", async () => {
    const { host, procs } = setup();
    host.add(plugin());
    for (let i = 0; i < 6; i++) {
      await settle();
      clock = new Date(clock.getTime() + 3 * 60_000);
      procs[i]!.die(1);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
    }
    expect(host.status("feishu")).not.toBe("failing");
  });

  it("no ready within 20 s is a crash (ready_timeout)", async () => {
    const { host, procs, lines } = setup({ initialize: () => ({}) });
    host.add(plugin());
    await settle();
    vi.advanceTimersByTime(19_999); expect(procs[0]!.killed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(procs[0]!.killed).toBe(true);
    expect(lines("plugin.crashed")).toEqual(["feishu ready_timeout"]);
  });

  it("a line over 1 MB on stdout kills it as too_large", async () => {
    const { host, procs, lines } = setup();
    host.add(plugin());
    await settle();
    procs[0]!.stdout("z".repeat(1024 * 1024 + 1));
    expect(procs[0]!.killed).toBe(true);
    expect(lines("plugin.crashed")).toEqual(["feishu too_large"]);
  });

  it("caps stderr at 64 KB a minute in its local log, never the audit", async () => {
    const { host, procs, log } = setup();
    host.add(plugin());
    await settle();
    procs[0]!.stderr("s".repeat(40 * 1024));
    procs[0]!.stderr("t".repeat(40 * 1024));
    procs[0]!.stderr("u".repeat(1024));
    const l = host.stderrLog("feishu");
    expect(l.length).toBeLessThan(PLUGIN_STDERR.bytesPerMinute + 200);
    expect(l).not.toContain("uuu");
    expect(l).toContain("over 64 KB");
    clock = new Date(clock.getTime() + 60_000);
    procs[0]!.stderr("v\n");
    expect(host.stderrLog("feishu").endsWith("v\n")).toBe(true);
    expect(JSON.stringify(log)).not.toContain("sss");
  });

  it("escapes each log and stderr record onto one line under a host prefix, so a plugin can't forge a line (#6426)", async () => {
    const { host, procs } = setup();
    host.add(plugin());
    await settle();
    await procs[0]!.call("log", { level: "info", text: "x\n[error] fake\r[orcie: fake]\u001b[2J\u202e\\u000a" });
    procs[0]!.stderr("ab");
    procs[0]!.stderr("c\r\n[orcie: stderr over 64 KB this minute, dropped until the next]\nde\u2028f");
    procs[0]!.die(1); // the unfinished line is written at exit
    const lines = host.stderrLog("feishu").split("\n");
    expect(lines.pop()).toBe("");
    expect(lines).toEqual([
      "[info] x\\u000a[error] fake\\u000d[orcie: fake]\\u001b[2J\\u202e\\\\u000a",
      "[stderr] abc",
      "[stderr] [orcie: stderr over 64 KB this minute, dropped until the next]",
      "[stderr] de\\u2028f",
    ]);
    expect(escapeLogText("\u0000\u007f\u0085\u061c\u200f\u2066\t")).toBe("\\u0000\\u007f\\u0085\\u061c\\u200f\\u2066\\u0009");
  });

  it("writes an endless stderr line in 4 KB records, and a record cut at the cap still ends its line", async () => {
    const { host, procs } = setup();
    host.add(plugin());
    await settle();
    procs[0]!.stderr("y".repeat(10_000));
    expect(host.stderrLog("feishu").split("\n").slice(0, -1).map((l) => l.length)).toEqual([4105, 4105]);
    procs[0]!.stderr(`${"z".repeat(70 * 1024)}\n`);
    procs[0]!.stderr("after\n");
    const l = host.stderrLog("feishu");
    expect(l.split("\n").every((x) => x === "" || x.startsWith("[stderr] ") || x.startsWith("[orcie: "))).toBe(true);
    expect(Math.max(...l.split("\n").map((x) => x.length))).toBe(4105);
    expect(l.endsWith("z\n[orcie: stderr over 64 KB this minute, dropped until the next]\n")).toBe(true);
  });

  it("disable stops it, keeps members' choices, and remove drops them, its queue and install id", async () => {
    const { host, notifier, prefs, store, procs } = setup();
    host.add(plugin());
    await settle();
    notifier.setOn("p1", "feishu--bot", true);
    const ref = host.personRef("feishu", "p1");
    host.disable("feishu");
    expect(procs[0]!.killed).toBe(true);
    expect(host.status("feishu")).toBe("disabled");
    expect(prefs.get("p1", "feishu--bot")).toBe(true);
    await host.forgetPerson("p2");
    expect(store.queuedForgets("feishu")).toHaveLength(1);
    host.remove("feishu");
    expect(prefs.get("p1", "feishu--bot")).toBeUndefined();
    expect(store.queuedForgets("feishu")).toEqual([]);
    host.add(plugin());
    expect(host.personRef("feishu", "p1")).not.toBe(ref);
    host.stopAll();
  });

  it("sends a notice to the plugin with a personRef, never the person id", async () => {
    const { host, notifier, procs } = setup({ initialize: boot(), "notify.send": () => ({ ok: true }) });
    host.add(plugin());
    await settle();
    notifier.setOn("p1", "feishu--bot", true);
    await notifier.notify(["p1"], { title: "T", text: "X", link: "/requests" });
    const sent = procs[0]!.calls.find((c) => c.method === "notify.send")!;
    expect(sent.params).toEqual({ id: "bot", personRef: host.personRef("feishu", "p1"), notice: { title: "T", text: "X", link: "/requests" } });
    // The personRef is 43 random base64url chars and may contain "p1" by chance: check the rest by text.
    const { personRef: _ref, ...rest } = sent.params as Record<string, unknown>;
    expect(JSON.stringify({ ...sent, params: rest })).not.toContain("p1");
  });
});

describe("#1440 personRef and person.forget (§4, §7)", () => {
  it("personRef is stable, differs per plugin, per install and per server key", async () => {
    const a = setup();
    a.host.add(plugin("feishu"), false);
    a.host.add(plugin("slackish"), false);
    const r = a.host.personRef("feishu", "p1");
    expect(r).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.host.personRef("feishu", "p1")).toBe(r);
    expect(a.host.personRef("feishu", "p2")).not.toBe(r);
    expect(a.host.personRef("slackish", "p1")).not.toBe(r);
    const install = a.store.installId("feishu");
    rmSync(dir, { recursive: true, force: true });
    const b = setup(undefined, Buffer.alloc(32, 8));
    b.host.add(plugin("feishu"), false);
    expect(b.host.personRef("feishu", "p1")).not.toBe(r);
    expect(b.store.installId("feishu")).not.toBe(install);
  });

  it("forgets at once when running, queues when stopped, and sends the queue before accepting ready", async () => {
    const order: string[] = [];
    const { host, store, procs, lines } = setup({
      initialize: (_p, fp) => { void (async () => { order.push("register"); await fp.call("register", { port: "notify", id: "bot", label: "b" }); const r = await fp.call("ready", {}); order.push(`ready ${r.result ? "ok" : "err"}`); })(); return {}; },
      "person.forget": (p) => { order.push(`forget ${String(p.personRef).slice(0, 4)}`); return { ok: true }; },
    });
    host.add(plugin(), false);
    await host.forgetPerson("p9");
    expect(lines("plugin.forget")).toEqual(["feishu queued"]);
    const ref = host.personRef("feishu", "p9");
    expect(store.queuedForgets("feishu")).toEqual([ref]);
    host.start("feishu");
    await settle(); await settle();
    expect(order).toEqual(["register", `forget ${ref.slice(0, 4)}`, "ready ok"]);
    expect(store.queuedForgets("feishu")).toEqual([]);
    await host.forgetPerson("p8");
    expect(procs[0]!.calls.filter((c) => c.method === "person.forget").map((c) => c.params)).toEqual([{ personRef: ref }, { personRef: host.personRef("feishu", "p8") }]);
    expect(lines("plugin.forget")).toEqual(["feishu queued", "feishu ok", "feishu ok"]);
  });

  it("a forget that times out stays queued; one the plugin refuses is audited as failed and kept", async () => {
    const a = setup({ initialize: boot() });
    a.host.add(plugin());
    await settle();
    const p = a.host.forgetPerson("p1");
    vi.advanceTimersByTime(10_000);
    await p;
    expect(a.lines("plugin.forget")).toEqual(["feishu queued"]);
    expect(a.store.queuedForgets("feishu")).toHaveLength(1);
    rmSync(dir, { recursive: true, force: true });
    const b = setup({ initialize: boot(), "person.forget": () => { throw new Error("db_down"); } });
    b.host.add(plugin());
    await settle();
    await b.host.forgetPerson("p1");
    expect(b.lines("plugin.forget")).toEqual(["feishu failed db_down"]);
    expect(b.store.queuedForgets("feishu")).toHaveLength(1);
  });

  it("the server calls forgetPerson on each of the 4 person-delete paths", () => {
    const src = readFileSync(join(__dirname, "../../src/adapters/http/server.ts"), "utf8");
    expect(src).toMatch(/notifyPrefs\.forget\(id\);\s*void pluginHost\.forgetPerson\(id\);/);
    expect(src).toMatch(/for \(const id of gone\) \{ notifyPrefs\.forget\(id\); void pluginHost\.forgetPerson\(id\);/);
    expect(src).toMatch(/notifyPrefs\.forget\(r\.tookOver\);\s*void pluginHost\.forgetPerson\(r\.tookOver\);/);
    // Q187 Remove person (DELETE /api/people/:id): plugins drop the removed person too (spec §7) [automapal-orcie-fe-2]
    expect(src).toMatch(/notifyPrefs\.forget\(person\.id\);\s*void pluginHost\.forgetPerson\(person\.id\);/);
    expect(src.match(/notifyPrefs\.forget\(/g)).toHaveLength(4);
  });
});

describe("#1440 Link my account (§4)", () => {
  const linker = (url: unknown = "https://open.example.com/oauth?x=1") => setup({
    initialize: boot(),
    "link.begin": (p) => ({ url: typeof url === "function" ? (url as (p: unknown) => unknown)(p) : url }),
    "link.complete": () => ({ ok: true }),
    "link.forget": () => ({ ok: true }),
    "person.forget": () => ({ ok: true }),
  });
  /** link.begin must not carry the session or person: only the plugin's id, the random state and the redirect. */
  const expectNoIds = (begin: Record<string, unknown>) => {
    // The state is 43 random base64url chars, so it alone may contain "s1" or "p1" by chance (~2% of runs): check it by shape, the rest by text.
    expect(Object.keys(begin).sort()).toEqual(["id", "redirect", "state"]);
    expect(String(begin.state)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const { state: _state, ...rest } = begin;
    expect(JSON.stringify(rest)).not.toMatch(/s1|p1/);
  };
  const stateOf = (procs: FakePlugin[]) => String(procs[0]!.calls.filter((c) => c.method === "link.begin").at(-1)!.params.state);

  it("only a running plugin's channel with link: true is linkable", async () => {
    const { host } = linker();
    host.add(plugin());
    expect(host.linkable("feishu--bot")).toBe(false);
    await settle();
    expect(host.linkable("feishu--bot")).toBe(true);
    expect(host.linkable("feishu--plain")).toBe(false);
    expect(host.linkable("inbox")).toBe(false);
    await expect(host.linkBegin({ channelId: "feishu--plain", sessionKey: "s1", personId: "p1" })).rejects.toMatchObject({ code: "not_linkable" });
  });

  it("begins with a callback redirect and completes once for the same session and person", async () => {
    const { host, procs, lines } = linker();
    host.add(plugin());
    await settle();
    const { url } = await host.linkBegin({ channelId: "feishu--bot", sessionKey: "s1", personId: "p1" });
    expect(url).toBe("https://open.example.com/oauth?x=1");
    const begin = procs[0]!.calls.find((c) => c.method === "link.begin")!.params;
    expect(begin).toMatchObject({ id: "bot", redirect: "/plugins/feishu/link/callback" });
    expectNoIds(begin);
    const state = stateOf(procs);
    const q = `state=${state}&code=abc`;
    expect(await host.linkComplete({ pluginId: "feishu", sessionKey: "s1", personId: "p1", query: q })).toEqual({ channelId: "feishu--bot", ok: true });
    expect(procs[0]!.calls.find((c) => c.method === "link.complete")!.params).toEqual({ id: "bot", personRef: host.personRef("feishu", "p1"), query: q });
    expect(await host.linkComplete({ pluginId: "feishu", sessionKey: "s1", personId: "p1", query: q })).toEqual({ channelId: "feishu--bot", ok: false, code: "state_used" });
    expect(lines("plugin.link")).toEqual(["feishu ok", "feishu refused state_used"]);
  });

  it("the no-ids check holds when the random state happens to contain the ids", async () => {
    const { host, procs } = linker();
    host.add(plugin());
    await settle();
    forcedState = Buffer.from("s1p1" + "A".repeat(39), "base64url");
    await host.linkBegin({ channelId: "feishu--bot", sessionKey: "s1", personId: "p1" });
    expect(forcedState).toBeUndefined();
    const begin = procs[0]!.calls.find((c) => c.method === "link.begin")!.params;
    expect(String(begin.state)).toMatch(/^s1p1/);
    expectNoIds(begin);
  });

  it("refuses another session, person or plugin, an expired or missing state, and the plugin never hears of it", async () => {
    const { host, procs } = linker();
    host.add(plugin());
    await settle();
    const tryWith = async (o: { pluginId?: string; sessionKey?: string; personId?: string; later?: number }) => {
      await host.linkBegin({ channelId: "feishu--bot", sessionKey: "s1", personId: "p1" });
      const state = stateOf(procs);
      if (o.later) clock = new Date(clock.getTime() + o.later);
      return host.linkComplete({ pluginId: o.pluginId ?? "feishu", sessionKey: o.sessionKey ?? "s1", personId: o.personId ?? "p1", query: `state=${state}` });
    };
    const refused = (code: string, channelId = "feishu--bot") => ({ channelId, ok: false, code });
    expect(await tryWith({ sessionKey: "s2" })).toEqual(refused("other_session"));
    expect(await tryWith({ personId: "p2" })).toEqual(refused("other_session"));
    expect(await tryWith({ pluginId: "other" })).toEqual(refused("other_session", "other"));
    expect(await tryWith({ later: 10 * 60_000 })).toEqual(refused("state_expired"));
    expect(await host.linkComplete({ pluginId: "feishu", sessionKey: "s1", personId: "p1", query: "code=1" })).toEqual(refused("state_expired"));
    expect(await host.linkComplete({ pluginId: "feishu", sessionKey: "s1", personId: "p1", query: "state=forged" })).toEqual(refused("state_expired"));
    // The callback with no signed-in session (the server passes neither) still spends the state.
    await host.linkBegin({ channelId: "feishu--bot", sessionKey: "s1", personId: "p1" });
    const q = `state=${stateOf(procs)}`;
    expect(await host.linkComplete({ pluginId: "feishu", query: q })).toEqual(refused("other_session"));
    expect(await host.linkComplete({ pluginId: "feishu", sessionKey: "s1", personId: "p1", query: q })).toEqual(refused("state_used"));
    expect(procs[0]!.calls.filter((c) => c.method === "link.complete")).toEqual([]);
  });

  it("a state seen by the wrong session is spent for the right one too", async () => {
    const { host, procs } = linker();
    host.add(plugin());
    await settle();
    await host.linkBegin({ channelId: "feishu--bot", sessionKey: "s1", personId: "p1" });
    const q = `state=${stateOf(procs)}`;
    await host.linkComplete({ pluginId: "feishu", sessionKey: "evil", personId: "p1", query: q });
    expect(await host.linkComplete({ pluginId: "feishu", sessionKey: "s1", personId: "p1", query: q })).toEqual({ channelId: "feishu--bot", ok: false, code: "state_used" });
  });

  it.each([
    ["http://open.example.com/x"], ["https://evil.example.net/x"], ["https://open.example.com:8443/x"],
    ["https://user:pw@open.example.com/x"], ["https://open.example.com.evil.net/x"], ["javascript:alert(1)"], [42],
  ])("refuses a link URL off the net grant: %s", async (url) => {
    const { host, procs, lines } = linker(url);
    host.add(plugin());
    await settle();
    await expect(host.linkBegin({ channelId: "feishu--bot", sessionKey: "s1", personId: "p1" })).rejects.toMatchObject({ code: "bad_url" });
    expect(lines("plugin.link")).toEqual(["feishu refused bad_url"]);
    expect(await host.linkComplete({ pluginId: "feishu", sessionKey: "s1", personId: "p1", query: `state=${stateOf(procs)}` })).toEqual({ channelId: "feishu--bot", ok: false, code: "state_expired" });
  });

  it("remove drops the plugin's pending link states", async () => {
    const { host, procs } = linker();
    host.add(plugin());
    await settle();
    await host.linkBegin({ channelId: "feishu--bot", sessionKey: "s1", personId: "p1" });
    const q = `state=${stateOf(procs)}`;
    host.remove("feishu");
    expect(await host.linkComplete({ pluginId: "feishu", sessionKey: "s1", personId: "p1", query: q })).toEqual({ channelId: "feishu", ok: false, code: "state_expired" });
  });

  it("a plugin_unavailable refusal when the plugin stopped between begin and callback", async () => {
    const { host, procs } = linker();
    host.add(plugin());
    await settle();
    await host.linkBegin({ channelId: "feishu--bot", sessionKey: "s1", personId: "p1" });
    const q = `state=${stateOf(procs)}`;
    host.disable("feishu");
    expect(await host.linkComplete({ pluginId: "feishu", sessionKey: "s1", personId: "p1", query: q })).toEqual({ channelId: "feishu--bot", ok: false, code: "plugin_unavailable" });
  });

  it.each([
    ["denied", "denied"], ["Bad-Code", "error"], // the RPC layer already makes that one "error"
    ["x".repeat(33), "plugin_error"], ["state_used", "plugin_error"],
  ])("passes the plugin's own code %s on as %s", async (code, want) => {
    const { host, procs } = setup({
      initialize: boot(),
      "link.begin": () => ({ url: "https://open.example.com/oauth" }),
      "link.complete": () => { throw new Error(code); },
    });
    host.add(plugin());
    await settle();
    await host.linkBegin({ channelId: "feishu--bot", sessionKey: "s1", personId: "p1" });
    const r = await host.linkComplete({ pluginId: "feishu", sessionKey: "s1", personId: "p1", query: `state=${stateOf(procs)}` });
    expect(r).toEqual({ channelId: "feishu--bot", ok: false, code: want });
    expect(host.linkInfo("feishu--bot", "p1")).toEqual({ linked: false });
  });

  it("linkInfo: linked after complete, per person, off again after unlink, forget person and remove", async () => {
    const { host, procs } = linker();
    host.add(plugin());
    expect(host.linkInfo("feishu--bot", "p1")).toEqual({ linked: false }); // a link channel before the plugin is up
    expect(host.linkInfo("feishu--plain", "p1")).toBeUndefined();
    expect(host.linkInfo("inbox", "p1")).toBeUndefined();
    await settle();
    const link = async (personId: string) => {
      await host.linkBegin({ channelId: "feishu--bot", sessionKey: "s1", personId });
      return host.linkComplete({ pluginId: "feishu", sessionKey: "s1", personId, query: `state=${stateOf(procs)}` });
    };
    await link("p1");
    expect(host.linkInfo("feishu--bot", "p1")).toEqual({ linked: true });
    expect(host.linkInfo("feishu--bot", "p2")).toEqual({ linked: false });
    await host.linkForget({ channelId: "feishu--bot", personId: "p1" });
    expect(host.linkInfo("feishu--bot", "p1")).toEqual({ linked: false });
    await link("p1");
    await host.forgetPerson("p1");
    expect(host.linkInfo("feishu--bot", "p1")).toEqual({ linked: false });
    await link("p2");
    host.remove("feishu");
    host.add(plugin());
    expect(host.linkInfo("feishu--bot", "p2")).toEqual({ linked: false });
  });
});

describe("#1440 Link my account over HTTP (plugins-settings-ui.md §6, #6455)", () => {
  beforeEach(() => { vi.useRealTimers(); });
  it("lists link:{linked}, begins, lands back on Notifications with core codes, and unlinks", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-1440s-"));
    const procs: FakePlugin[] = [];
    const handlers: Record<string, Handler> = {
      initialize: boot(), "link.begin": () => ({ url: "https://open.example.com/oauth" }), "link.complete": () => ({}), "link.forget": () => ({}),
    };
    const srv = await startServer({ port: 0, dataDir: dir, testLogin: true,
      plugins: { installed: [plugin()], processes: (spec) => { const p = new FakePlugin(spec, handlers); procs.push(p); return p; } } });
    try {
      const { cookie, csrf } = await ownerSession(srv.url, dir, false);
      const call = (method: string, path: string, c = cookie) => fetch(`${srv.url}${path}`, { method, redirect: "manual", headers: { cookie: c, "x-csrf-token": csrf } });
      const channels = async () => ((await (await call("GET", "/api/me/notifications")).json()) as { channels: Array<{ id: string; link?: unknown }> }).channels;
      for (let i = 0; i < 100 && !(await channels()).some((c) => c.id === "feishu--bot"); i++) await new Promise((r) => setTimeout(r, 20));
      const linkOf = async (id: string) => (await channels()).find((c) => c.id === id);
      expect(await linkOf("feishu--bot")).toMatchObject({ link: { linked: false } });
      expect(await linkOf("feishu--plain")).not.toHaveProperty("link");
      expect(await linkOf("inbox")).not.toHaveProperty("link");
      expect((await call("POST", "/api/me/notifications/feishu--plain/link")).status).toBe(404);
      const begin = async () => {
        expect(await (await call("POST", "/api/me/notifications/feishu--bot/link")).json()).toEqual({ url: "https://open.example.com/oauth" });
        return String(procs[0]!.calls.filter((c) => c.method === "link.begin").at(-1)!.params.state);
      };
      const back = async (state: string, c = cookie) => {
        const r = await call("GET", `/plugins/feishu/link/callback?state=${state}&code=1`, c);
        expect(r.status).toBe(302);
        return r.headers.get("location");
      };
      const state = await begin();
      expect(await back(state)).toBe("/settings/notifications?link=feishu--bot&result=ok");
      expect(await back(state)).toBe("/settings/notifications?link=feishu--bot&result=refused&code=state_used");
      expect(await back("forged")).toBe("/settings/notifications?link=feishu--bot&result=refused&code=state_expired");
      expect(await linkOf("feishu--bot")).toMatchObject({ link: { linked: true } });
      expect(await back(await begin(), "")).toBe("/settings/notifications?link=feishu--bot&result=refused&code=other_session");
      const del = await call("DELETE", "/api/me/notifications/feishu--bot/link");
      expect(await del.json()).toEqual({ id: "feishu--bot", linked: false });
      expect(await linkOf("feishu--bot")).toMatchObject({ link: { linked: false } });
    } finally { await srv.stop(); }
  });
});

describe("#1440 the Docker plugin process (§3, #6431)", () => {
  let d = "";
  beforeEach(() => { vi.useRealTimers(); }); // real child processes: the file's fake setTimeout would never fire
  afterEach(() => { if (d) rmSync(d, { recursive: true, force: true }); d = ""; });
  it("names each run's container on its own, removes only that one on kill, and reports the exit after the removal", async () => {
    d = mkdtempSync(join(tmpdir(), "orcie-plugdock-"));
    const docker = join(d, "docker");
    // A fake docker: `run` records its --name and waits; `rm` records its target, then takes a moment.
    writeFileSync(docker, `#!/bin/sh\nif [ "$1" = run ]; then\n  while [ "$1" != --name ]; do shift; done\n  echo "$2" >> "${d}/runs"\n  exec sleep 30\nfi\nsleep 0.3\necho "$3" >> "${d}/rms"\n`);
    chmodSync(docker, 0o755);
    const make = dockerPluginProcesses({ workspaceId: "w1", docker });
    const spec = { pluginId: "feishu", packageDir: d, entry: "index.js" };
    const waitFor = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 25)); };
    const a = make(spec);
    await waitFor(() => existsSync(join(d, "runs")));
    let exited = false;
    a.onExit(() => { exited = true; });
    a.kill();
    const b = make(spec); // the restart, while the old container is still being removed
    await waitFor(() => readFileSync(join(d, "runs"), "utf8").trim().split("\n").length === 2);
    await new Promise((r) => setTimeout(r, 100));
    expect(exited).toBe(false); // not before `docker rm` finished
    await waitFor(() => exited);
    expect(exited).toBe(true);
    const runs = readFileSync(join(d, "runs"), "utf8").trim().split("\n");
    expect(runs[0]).toMatch(/^orcie-plugin-feishu-[0-9a-f]{8}$/);
    expect(runs[1]).not.toBe(runs[0]);
    expect(readFileSync(join(d, "rms"), "utf8").trim().split("\n")).toEqual([runs[0]]);
    b.kill();
    await waitFor(() => readFileSync(join(d, "rms"), "utf8").trim().split("\n").length === 2);
  });
});
