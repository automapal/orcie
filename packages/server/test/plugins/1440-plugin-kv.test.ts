// #1440 slice 3: a plugin's `kv.get`, `kv.put` and `kv.delete` calls (docs/design/plugin-host.md §4, §7). [automapal-orcie-be-4]
// One store per plugin in the plugins SQLite, 1 MB in total, `kv_full` over it, wiped on remove. A fake process stands in for the container.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLUGIN_LIMITS } from "@orcie/contract";
import { createNotifier } from "../../src/domain/notifications.js";
import { createPluginHost, PLUGIN_KV, type InstalledPlugin } from "../../src/domain/plugin-host.js";
import { openSqlitePlugins } from "../../src/adapters/sqlite-plugins.js";
import { openSqliteNotificationPrefs } from "../../src/adapters/sqlite-notification-prefs.js";
import type { AuditEvent, PluginProcess, PluginProcessSpec } from "../../src/ports.js";

type Msg = Record<string, unknown> & { result?: Record<string, unknown>; error?: { data?: { code?: string } } };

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

const plugin = (pluginId: string): InstalledPlugin => ({
  pluginId, packageDir: `/srv/plugins/${pluginId}`, entry: "index.js", grants: { ports: {}, net: [], secrets: [], people: [] },
});

let dir = "";
beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); });
afterEach(() => { vi.useRealTimers(); if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

function setup(ids = ["feishu"]) {
  dir = mkdtempSync(join(tmpdir(), "orcie-1440kv-"));
  const prefs = openSqliteNotificationPrefs(dir, "w1");
  const audit = { record: (_e: AuditEvent) => {}, recent: () => [] } as never;
  const now = () => new Date("2026-12-27T10:00:00Z");
  const store = openSqlitePlugins(dir, "w1");
  const procs = new Map<string, FakePlugin[]>();
  const host = createPluginHost({
    notifier: createNotifier({ prefs, audit, now }), prefs, store, audit, now, serverKey: { load: () => Buffer.alloc(32, 7) },
    processes: (spec) => { const p = new FakePlugin(spec); procs.set(spec.pluginId, [...(procs.get(spec.pluginId) ?? []), p]); return p; },
  });
  for (const id of ids) host.add(plugin(id));
  const proc = (id = "feishu") => procs.get(id)!.at(-1)!;
  const kv = async (method: string, params: unknown, id = "feishu") => {
    const m = await proc(id).call(method, params);
    return m.error ? { code: m.error.data?.code } : m.result;
  };
  return { host, store, proc, kv };
}

describe("#1440 plugin kv over JSON-RPC (§4)", () => {
  it("puts, gets and deletes a value; a key never set is null", async () => {
    const { kv } = setup();
    await settle();
    expect(await kv("kv.get", { key: "ou_1" })).toEqual({ value: null });
    expect(await kv("kv.put", { key: "ou_1", value: "chat-42" })).toEqual({ ok: true });
    expect(await kv("kv.get", { key: "ou_1" })).toEqual({ value: "chat-42" });
    expect(await kv("kv.put", { key: "ou_1", value: "" })).toEqual({ ok: true });
    expect(await kv("kv.get", { key: "ou_1" })).toEqual({ value: "" });
    expect(await kv("kv.delete", { key: "ou_1" })).toEqual({ ok: true });
    expect(await kv("kv.get", { key: "ou_1" })).toEqual({ value: null });
    expect(await kv("kv.delete", { key: "never" })).toEqual({ ok: true });
  });

  it("keeps each plugin's store apart", async () => {
    const { kv } = setup(["feishu", "slack"]);
    await settle();
    await kv("kv.put", { key: "k", value: "from-feishu" }, "feishu");
    expect(await kv("kv.get", { key: "k" }, "slack")).toEqual({ value: null });
    await kv("kv.put", { key: "k", value: "from-slack" }, "slack");
    expect(await kv("kv.get", { key: "k" }, "feishu")).toEqual({ value: "from-feishu" });
  });

  it("refuses kv_full past 1 MB of keys and values in total, writing nothing, and a replaced value isn't counted twice", async () => {
    const { kv } = setup(["feishu", "slack"]);
    await settle();
    const cap = PLUGIN_LIMITS.kvBytes;
    expect(cap).toBe(1024 * 1024);
    // One RPC line is at most 1 MB too, so fill the store in quarters: each key (1 byte) plus value is cap / 4, exactly the cap in all.
    const q = cap / 4;
    for (const key of ["a", "b", "c", "d"]) expect(await kv("kv.put", { key, value: "x".repeat(q - 1) })).toEqual({ ok: true });
    expect(await kv("kv.put", { key: "e", value: "" })).toEqual({ code: "kv_full" });
    expect(await kv("kv.get", { key: "e" })).toEqual({ value: null });
    // Replacing "a" with the same size again fits, since its old value is not counted; one byte more doesn't.
    expect(await kv("kv.put", { key: "a", value: "y".repeat(q - 1) })).toEqual({ ok: true });
    expect(await kv("kv.put", { key: "a", value: "z".repeat(q) })).toEqual({ code: "kv_full" });
    expect(await kv("kv.get", { key: "a" })).toEqual({ value: "y".repeat(q - 1) });
    // UTF-8 bytes count, not characters: "é" is 2 bytes.
    await kv("kv.delete", { key: "a" });
    expect(await kv("kv.put", { key: "a", value: "é".repeat(q / 2) })).toEqual({ code: "kv_full" });
    expect(await kv("kv.put", { key: "a", value: "é".repeat(q / 2 - 1) })).toEqual({ ok: true });
    // The cap is per plugin: another plugin still has its own 1 MB.
    expect(await kv("kv.put", { key: "a", value: "x".repeat(q - 1) }, "slack")).toEqual({ ok: true });
    // Deleting frees the room again.
    await kv("kv.delete", { key: "b" });
    expect(await kv("kv.put", { key: "e", value: "x".repeat(q - 1) })).toEqual({ ok: true });
  });

  it("refuses a bad key or value", async () => {
    const { kv } = setup();
    await settle();
    for (const params of [{}, { key: "" }, { key: 1 }, { key: "k".repeat(PLUGIN_KV.keyBytes + 1) }, { key: "é".repeat(PLUGIN_KV.keyBytes / 2 + 1) }, null, [1]]) {
      expect(await kv("kv.get", params)).toEqual({ code: "bad_key" });
      expect(await kv("kv.delete", params)).toEqual({ code: "bad_key" });
    }
    expect(await kv("kv.put", { key: "k".repeat(PLUGIN_KV.keyBytes), value: "v" })).toEqual({ ok: true });
    expect(await kv("kv.put", { key: "k" })).toEqual({ code: "bad_value" });
    expect(await kv("kv.put", { key: "k", value: 5 })).toEqual({ code: "bad_value" });
    expect(await kv("kv.put", { key: "k", value: { a: 1 } })).toEqual({ code: "bad_value" });
  });

  it("keeps the store across a restart and wipes it on remove, so a new install starts empty", async () => {
    const { host, store, proc, kv } = setup();
    await settle();
    await kv("kv.put", { key: "ou_1", value: "chat-42" });
    proc().die();
    await settle();
    vi.advanceTimersByTime(1000);
    await settle();
    expect(host.status("feishu")).toBe("running");
    expect(await kv("kv.get", { key: "ou_1" })).toEqual({ value: "chat-42" });
    host.disable("feishu");
    expect(store.kvGet("feishu", "ou_1")).toBe("chat-42");
    host.remove("feishu");
    expect(store.kvGet("feishu", "ou_1")).toBeUndefined();
    host.add(plugin("feishu"));
    await settle();
    expect(await kv("kv.get", { key: "ou_1" })).toEqual({ value: null });
    host.stopAll();
  });

  it("keeps the data in the plugins SQLite file across a reopen", () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-1440kv-"));
    const a = openSqlitePlugins(dir, "w1");
    expect(a.kvPut("feishu", "k", "v", PLUGIN_LIMITS.kvBytes)).toBe(true);
    a.close();
    const b = openSqlitePlugins(dir, "w1");
    expect(b.kvGet("feishu", "k")).toBe("v");
    const c = openSqlitePlugins(dir, "w2");
    expect(c.kvGet("feishu", "k")).toBeUndefined();
    c.close();
    b.close();
  });
});
