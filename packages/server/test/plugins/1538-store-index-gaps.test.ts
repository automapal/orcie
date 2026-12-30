// #1538 [automapal-orcie-be-3]: QA-1 of PR 1574. The store index cases 1538-store-index.test.ts doesn't cover (plugin-store.md §3.1-§3.3,
// §7): the exact offline shape, no key never fetching, the 6 h refresh, one refresh in flight, a tampered cache, rows' installed
// and update (stale turns auto off), and pluginStoreConfig's mirror host and refusals.
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openPluginStore } from "../../src/adapters/plugin-store.js";
import { openStoreSettings } from "../../src/adapters/plugin-store-settings.js";
import { createStoreInstaller } from "../../src/domain/plugin-store-install.js";
import { STORE_HOSTS } from "../../src/adapters/plugin-store-fetch.js";
import { createPluginHost, type PluginHooks } from "../../src/domain/plugins.js";
import { createPluginStoreIndex, STORE_DEFAULT_KEY, STORE_DEFAULT_URL, STORE_TIMING } from "../../src/domain/plugin-store-index.js";
import { pluginStoreConfig } from "../../src/adapters/http/server.js";
import type { AuditEvent } from "../../src/ports.js";
import { INDEX_URL, T0, index, keys, memFetch, plugin, release, serveIndex, type Keys } from "../../test-support/plugin-store-fixture.js";

let dir: string | undefined;
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; });

function world(k: Keys, o: { key?: boolean; at?: () => Date } = {}) {
  dir ??= mkdtempSync(join(tmpdir(), "orcie-qa1574-"));
  const audit: AuditEvent[] = [];
  const now = o.at ?? (() => T0);
  const hooks: PluginHooks = { start: () => {}, stop: () => {} };
  const store = openPluginStore(dir, "w1", () => Buffer.alloc(32, 7));
  const host = createPluginHost({
    store, audit: { record: (e: AuditEvent) => { audit.push(e); }, recent: () => [], page: () => [] } as never,
    notifier: { unregister: () => true } as never, prefs: { forgetChannel: () => {} } as never, now, orcieKeys: k.orcieKeys, hooks,
  });
  const files = new Map<string, Uint8Array>();
  const mf = memFetch(files);
  const settings = openStoreSettings(dir, "w1");
  const logs: string[] = [];
  const mk = () => {
    const ix = createPluginStoreIndex({
      dataDir: dir!, url: INDEX_URL, ...(o.key === false ? {} : { key: k.indexPub }), hosts: [...STORE_HOSTS],
      fetch: mf.fetch, now, audit: (kind, detail) => { audit.push({ kind, detail } as AuditEvent); }, store, settings, orcieKeys: k.orcieKeys,
      log: (l) => logs.push(l),
    });
    const inst = createStoreInstaller({ host, index: ix.current, download: ix.download, now: () => now().getTime(), audit: { record: (e) => { audit.push(e as AuditEvent); } } });
    return Object.assign(ix, { install: inst.install });
  };
  return { host, files, asked: mf.asked, mk, logs, settings };
}
const pub = (w: ReturnType<typeof world>, k: Keys, seq: number, rels: ReturnType<typeof release>[], life?: number) => {
  for (const r of rels) w.files.set(r.url, r.bytes);
  serveIndex(w.files, index(k, { seq, plugins: [plugin(k, rels)], ...(life ? { lifeMs: life } : {}) }));
};
const idx = (w: ReturnType<typeof world>) => w.asked.filter((u) => u === INDEX_URL).length;

describe("#1538 store index gaps (QA-1 of 1574)", () => {
  it("offline shape has exact nulls (§7)", async () => {
    const w = world(keys());
    const v = JSON.parse(JSON.stringify(await w.mk().view(false)));
    expect(v).toEqual({ seq: null, generatedAt: null, fetchedAt: null, autoUpdate: true, stale: false, offline: true, lastError: "bad_status", plugins: [], held: 0 });
  });
  it("no key: neither view(true) nor tick fetches", async () => {
    const w = world(keys(), { key: false });
    const s = w.mk();
    await s.view(true); await s.tick(); await s.current();
    expect(w.asked).toEqual([]);
  });
  it("refreshes again only after 6 h (§3.2)", async () => {
    const k = keys(); let t = T0.getTime();
    const w = world(k, { at: () => new Date(t) });
    pub(w, k, 1, [release(k, { version: "1.0.0" })]);
    const s = w.mk();
    await s.view(false); expect(idx(w)).toBe(1);
    t += STORE_TIMING.dueMs - 1; await s.tick(); expect(idx(w)).toBe(1);
    t += 1; await s.tick(); expect(idx(w)).toBe(2);
  });
  it("restart after 6 h refreshes from the cache mtime", async () => {
    const k = keys(); let t = T0.getTime();
    const w = world(k, { at: () => new Date(t) });
    pub(w, k, 1, [release(k, { version: "1.0.0" })]);
    await w.mk().view(false);
    t += STORE_TIMING.dueMs;
    await w.mk().tick();
    expect(idx(w)).toBe(2);
  });
  it("shares one in-flight refresh", async () => {
    const k = keys();
    const w = world(k);
    pub(w, k, 1, [release(k, { version: "1.0.0" })]);
    const s = w.mk();
    const [a, b] = await Promise.all([s.view(true), s.view(true), s.tick()]);
    expect(idx(w)).toBe(1);
    expect(a.seq).toBe(1); expect(b.seq).toBe(1);
  });
  it("a cached index whose .sig no longer verifies is refused at restart", async () => {
    const k = keys();
    const w = world(k);
    pub(w, k, 3, [release(k, { version: "1.0.0" })]);
    await w.mk().view(false);
    const p = join(dir!, "plugin-store", "index.json");
    const doc = JSON.parse(readFileSync(p, "utf8")); doc.seq = 99;
    writeFileSync(p, JSON.stringify(doc));
    w.files.clear();
    const v = await w.mk().view(false);
    expect(v).toMatchObject({ seq: null, offline: true });
    expect(w.logs.some((l) => l.includes("cached index is refused"))).toBe(true);
  });
  it("rows carry installed and update {version, auto}; stale turns auto off (§3.3, §7)", async () => {
    const k = keys(); let t = T0.getTime();
    const w = world(k, { at: () => new Date(t) });
    const r1 = release(k, { version: "1.0.0" });
    pub(w, k, 1, [r1], 86400_000);
    const s = w.mk();
    const up = await s.install("acme-chat", undefined);
    if (!up.ok) throw new Error(JSON.stringify(up));
    expect((await w.host.approve("acme-chat", { pendingId: up.value.pendingId, secrets: { ACME_TOKEN: "x" } }, "owner")).ok).toBe(true);
    t += 61_000;
    pub(w, k, 2, [release(k, { version: "1.1.0" }), r1], 86400_000);
    const v = await s.view(true);
    expect(v.plugins[0]).toMatchObject({ installed: { version: "1.0.0", badge: "verified" }, latest: { version: "1.1.0" }, update: { version: "1.1.0", auto: true } });
    t += 2 * 86400_000; w.files.clear();
    const st = await s.view(false);
    expect(st.stale).toBe(true);
    expect(st.plugins[0]).toMatchObject({ update: { version: "1.1.0", auto: false } });
  });
  it("pluginStoreConfig: mirror host joins the list; bad pairs, http, ports and bad keys throw (§3.1)", () => {
    const k = keys();
    const c = pluginStoreConfig({ url: "https://mirror.example/ix.json", key: k.indexPub }, {});
    expect(c.hosts).toEqual([...STORE_HOSTS, "mirror.example"]);
    // [automapal-orcie-lead] with no env pair the official index key is pinned (kid index-2027); options with no key stay offline.
    const d = pluginStoreConfig(undefined, {});
    expect(d.url).toBe(STORE_DEFAULT_URL);
    expect(d.key?.asymmetricKeyType).toBe("ed25519");
    expect(Buffer.from(d.key!.export({ format: "jwk" }).x as string, "base64url").toString("base64url")).toBe(STORE_DEFAULT_KEY);
    expect(pluginStoreConfig({}, {}).key).toBeUndefined();
    expect(pluginStoreConfig(undefined, { ORCIE_PLUGIN_STORE_URL: "https://m.example/i.json", ORCIE_PLUGIN_STORE_KEY: k.indexPub.export({ format: "jwk" }).x as string }).key?.equals(k.indexPub)).toBe(true);
    expect(() => pluginStoreConfig(undefined, { ORCIE_PLUGIN_STORE_URL: "https://m.example/i.json" })).toThrow();
    expect(() => pluginStoreConfig({ url: "http://m.example/i.json", key: k.indexPub }, {})).toThrow();
    expect(() => pluginStoreConfig({ url: "https://m.example:8443/i.json", key: k.indexPub }, {})).toThrow();
    expect(() => pluginStoreConfig({ url: "https://127.0.0.1/i.json", key: k.indexPub }, {})).toThrow();
    expect(() => pluginStoreConfig({ key: "not-a-key" }, {})).toThrow();
  });
});
