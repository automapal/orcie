// #1440 slice 3: a plugin's `fetch` JSON-RPC call through the supervisor (docs/design/plugin-host.md §4, §5). [automapal-orcie-be-4]
// A fake process stands in for the container; the real pluginFetcher runs with a fake wire and a fake DNS lookup.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginGrants } from "@orcie/contract";
import { createNotifier } from "../../src/domain/notifications.js";
import { createPluginHost, type InstalledPlugin, type PluginHostDeps } from "../../src/domain/plugin-host.js";
import { pluginFetcher, PLUGIN_FETCH_LIMITS } from "../../src/adapters/plugin-fetch.js";
import { openSqlitePlugins } from "../../src/adapters/sqlite-plugins.js";
import { openSqliteNotificationPrefs } from "../../src/adapters/sqlite-notification-prefs.js";
import type { AuditEvent, PluginProcess, PluginProcessSpec } from "../../src/ports.js";

const CANARY = "plugin-canary-7f1c2a9e";
type Msg = Record<string, unknown> & { result?: Record<string, unknown>; error?: { code: number; message: string; data?: { code?: string } } };

/** A plugin that says ready on initialize and lets the test make calls to the host. */
class FakePlugin implements PluginProcess {
  private out?: (c: string) => void;
  private exit?: (c: number | null) => void;
  private next = 1;
  private waiting = new Map<number, (m: Msg) => void>();
  constructor(readonly spec: PluginProcessSpec) {}
  write(line: string) {
    const m = JSON.parse(line) as Msg;
    if (typeof m.method === "string") {
      this.send({ jsonrpc: "2.0", id: m.id, result: {} });
      if (m.method === "initialize") void this.call("ready", {});
    } else this.waiting.get(m.id as number)?.(m);
  }
  private send(m: object) { this.out?.(`${JSON.stringify(m)}\n`); }
  call(method: string, params: unknown): Promise<Msg> {
    const id = this.next++;
    return new Promise((ok) => { this.waiting.set(id, ok); this.send({ jsonrpc: "2.0", id, method, params }); });
  }
  die() { this.exit?.(1); }
  onStdout(cb: (c: string) => void) { this.out = cb; }
  onStderr() {}
  onExit(cb: (c: number | null) => void) { this.exit = cb; }
  kill() { this.exit?.(null); }
}

const grants = (extra: Partial<PluginGrants> = {}): PluginGrants => ({ ports: {}, net: ["open.example.com"], secrets: ["APP_SECRET"], people: [], ...extra });
const plugin = (g = grants()): InstalledPlugin => ({
  pluginId: "feishu", packageDir: "/srv/plugins/feishu", entry: "index.js", grants: g,
  secretSlots: [{ name: "APP_SECRET", hosts: ["open.example.com"] }, { name: "NOT_GRANTED", hosts: ["open.example.com"] }],
});

let dir = "";
let t = Date.parse("2026-12-27T10:00:00Z");
beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); t = Date.parse("2026-12-27T10:00:00Z"); });
afterEach(() => { vi.useRealTimers(); if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

function setup(o: { fetcher?: boolean; g?: PluginGrants } = {}) {
  dir = mkdtempSync(join(tmpdir(), "orcie-1440f-"));
  const prefs = openSqliteNotificationPrefs(dir, "w1");
  const log: string[] = [];
  const audit = { record: (e: AuditEvent) => { log.push(`${e.kind} ${e.detail}`); }, recent: () => [] } as never;
  const sent: Array<{ ip: string; host: string; headers: Record<string, string> }> = [];
  const fetcher = pluginFetcher({
    audit, own: new Set(), now: () => t, resolve: async () => ["93.184.216.34"],
    secretValue: (id, name) => (id === "feishu" && (name === "APP_SECRET" || name === "NOT_GRANTED") ? CANARY : undefined),
    request: async (a, _u, init) => {
      sent.push({ ip: a.ip, host: a.host, headers: { ...(init.headers ?? {}) } });
      return new Response(`{"echo":"${CANARY}"}`, { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  const procs: FakePlugin[] = [];
  const deps: PluginHostDeps = {
    notifier: createNotifier({ prefs, audit, now: () => new Date(t) }), prefs, store: openSqlitePlugins(dir, "w1"), audit,
    now: () => new Date(t), serverKey: { load: () => Buffer.alloc(32, 7) },
    processes: (spec) => { const p = new FakePlugin(spec); procs.push(p); return p; },
    ...(o.fetcher === false ? {} : { fetcher }),
  };
  const host = createPluginHost(deps);
  host.add(plugin(o.g));
  return { procs, log, sent };
}
const fetchCall = (p: FakePlugin, params: unknown) => p.call("fetch", params);

describe("#1440 plugin fetch over JSON-RPC", () => {
  it("answers a granted fetch with {status, headers, body}: the secret filled in on the wire, redacted in the reply, audited", async () => {
    const { procs, log, sent } = setup();
    await settle();
    const r = await fetchCall(procs[0]!, { method: "POST", url: "https://open.example.com/token", headers: { authorization: "Bearer {{secret:APP_SECRET}}" } });
    expect(r.error).toBeUndefined();
    expect(r.result?.["status"]).toBe(200);
    expect(r.result?.["headers"]).toMatchObject({ "content-type": "application/json" });
    expect(JSON.stringify(r.result)).not.toContain(CANARY);
    expect(JSON.stringify(r.result)).toContain("[secret]");
    expect(sent).toEqual([expect.objectContaining({ ip: "93.184.216.34", host: "open.example.com" })]);
    expect(sent[0]!.headers["authorization"]).toBe(`Bearer ${CANARY}`);
    expect(log.some((l) => /^plugin\.fetch feishu POST open\.example\.com 200 \d+$/.test(l))).toBe(true);
    expect(log.join("\n")).not.toContain(CANARY);
  });

  it("gives the plugin the refusal code: an ungranted host, a slot not in grants.secrets, bad params", async () => {
    const { procs, sent, log } = setup();
    await settle();
    const code = async (params: unknown) => (await fetchCall(procs[0]!, params)).error?.data?.code;
    expect(await code({ url: "https://evil.example/x" })).toBe("host_not_granted");
    expect(await code({ url: "https://open.example.com/x", headers: { "x-k": "{{secret:NOT_GRANTED}}" } })).toBe("unknown_secret");
    expect(await code(null)).toBe("bad_request");
    expect(await code([1])).toBe("bad_request");
    expect(await code({ url: "http://open.example.com/x" })).toBe("not_https");
    expect(sent).toEqual([]);
    expect(log).toContain("plugin.refused feishu host_not_granted");
  });

  it("answers not_implemented when the server has no fetcher", async () => {
    const { procs } = setup({ fetcher: false });
    await settle();
    expect((await fetchCall(procs[0]!, { url: "https://open.example.com/x" })).error?.data?.code).toBe("not_implemented");
  });

  it("keeps the per-minute limit across a crash and restart", async () => {
    const { procs, sent } = setup();
    await settle();
    for (let i = 0; i < PLUGIN_FETCH_LIMITS.perMinute; i++) await fetchCall(procs[0]!, { url: "https://open.example.com/x" });
    expect(sent).toHaveLength(PLUGIN_FETCH_LIMITS.perMinute);
    procs[0]!.die();
    vi.advanceTimersByTime(1000);
    await settle();
    expect(procs).toHaveLength(2);
    expect((await fetchCall(procs[1]!, { url: "https://open.example.com/x" })).error?.data?.code).toBe("rate_limited");
    t += 60_000;
    expect((await fetchCall(procs[1]!, { url: "https://open.example.com/x" })).result?.["status"]).toBe(200);
  });
});
