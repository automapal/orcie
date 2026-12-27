// #1538 step 2 [automapal-orcie-be]: the store index, and the install and auto-update over it (docs/design/plugin-store.md §2, §3, §5, §7).
// Install is be-4's installer (domain/plugin-store-install.ts) and auto-update be-4's runner (domain/plugin-store-update.ts), fed by the index.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openPluginStore } from "../../src/adapters/plugin-store.js";
import { openStoreSettings } from "../../src/adapters/plugin-store-settings.js";
import { createStoreInstaller } from "../../src/domain/plugin-store-install.js";
import { createStoreFetch, STORE_HOSTS, StoreFetchError } from "../../src/adapters/plugin-store-fetch.js";
import { createPluginHost, type PluginHooks } from "../../src/domain/plugins.js";
import { createPluginStoreIndex, validateIndex } from "../../src/domain/plugin-store-index.js";
import type { AuditEvent } from "../../src/ports.js";
import { INDEX_URL, T0, index, keys, memFetch, plugin, release, serveIndex, type Keys } from "../../test-support/plugin-store-fixture.js";

const HOSTS = new Set<string>(STORE_HOSTS);
let dir: string | undefined;
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; });

describe("#1538 validateIndex (§2.2, §2.3)", () => {
  const k = keys();
  const good = () => index(k, { seq: 5, plugins: [plugin(k, [release(k, { version: "1.1.0" }), release(k, { version: "1.0.0", verified: false })])] });
  const check = (ix: { bytes: Uint8Array; sig: Uint8Array }, cachedSeq?: number) =>
    validateIndex({ bytes: ix.bytes, sigBytes: ix.sig, key: k.indexPub, hosts: HOSTS, orcieKeys: k.orcieKeys, ...(cachedSeq !== undefined ? { cachedSeq } : {}) });

  it("takes a good index and computes each version's badge", () => {
    const c = check(good());
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    expect(c.index.seq).toBe(5);
    expect(c.index.plugins[0]!.versions.map((v) => [v.version, v.badge])).toEqual([["1.1.0", "verified"], ["1.0.0", "unverified"]]);
    expect(c.dropped).toEqual([]);
  });
  it("refuses a bad signature, another key, a lower seq, v other than 1 and an oversized file", () => {
    const ix = good();
    const flipped = new Uint8Array(ix.bytes); flipped[flipped.length - 2]! ^= 1;
    expect(check({ bytes: flipped, sig: ix.sig })).toMatchObject({ ok: false });
    expect(check(index(k, { seq: 5, plugins: [], signer: k.other }))).toEqual({ ok: false, code: "index_signature" });
    expect(check(index(k, { seq: 4, plugins: [] }), 5)).toEqual({ ok: false, code: "index_rollback" });
    expect(check(index(k, { seq: 5, plugins: [] }), 5).ok).toBe(true);
    expect(check(index(k, { seq: 5, plugins: [], v: 2 }))).toEqual({ ok: false, code: "index_version" });
    expect(check({ bytes: new Uint8Array(2 * 1024 * 1024 + 1), sig: ix.sig })).toEqual({ ok: false, code: "too_big" });
    expect(check(index(k, { seq: 5, plugins: [], lifeMs: 15 * 86400_000 }))).toMatchObject({ ok: false, code: "index_malformed" });
    expect(check(index(k, { seq: 5, plugins: [], extra: { ads: true } }))).toMatchObject({ ok: false, code: "index_malformed" });
  });
  it("refuses a malformed plugin: unordered versions, a prerelease, another author key, a long summary", () => {
    const a = release(k, { version: "1.0.0" }), b = release(k, { version: "1.1.0" });
    expect(check(index(k, { seq: 1, plugins: [plugin(k, [a, b])] }))).toMatchObject({ ok: false, code: "index_malformed" });
    expect(check(index(k, { seq: 1, plugins: [plugin(k, [release(k, { version: "2.0.0-rc.1" })])] }))).toMatchObject({ ok: false, code: "index_malformed" });
    expect(check(index(k, { seq: 1, plugins: [plugin(k, [b, release(k, { version: "1.0.0", signer: k.other })])] }))).toMatchObject({ ok: false, code: "index_malformed" });
    expect(check(index(k, { seq: 1, plugins: [plugin(k, [b], { summary: { en: "x".repeat(201) } })] }))).toMatchObject({ ok: false, code: "index_malformed" });
  });
  it("drops a version off the host list or with a signature that fails, and a plugin left with none", () => {
    const c = check(index(k, { seq: 1, plugins: [
      plugin(k, [release(k, { version: "1.2.0", url: "https://evil.example/acme.orcieplugin" }), release(k, { version: "1.1.0", unsigned: true }), release(k, { version: "1.0.0" })]),
      plugin(k, [release(k, { version: "1.0.0", over: { id: "acme-two" }, url: "http://github.com/x" })], { id: "acme-two" }),
    ] }));
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    expect(c.dropped).toEqual(["acme-chat 1.2.0 host", "acme-chat 1.1.0 signature", "acme-two 1.0.0 host"]);
    expect(c.index.plugins.map((p) => [p.id, p.versions.map((v) => v.version)])).toEqual([["acme-chat", ["1.0.0"]]]);
  });
});

describe("#1538 createStoreFetch (§3.1)", () => {
  const ok = (body = "hi", h: Record<string, string> = {}) => new Response(body, { status: 200, headers: h });
  const to = (loc: string) => new Response(null, { status: 302, headers: { location: loc } });
  const make = (answers: Response[], seen: string[] = []) => createStoreFetch({
    hosts: [...STORE_HOSTS], resolve: async () => ["93.184.216.34"], own: new Set(),
    request: async (_a, u) => { seen.push(u.href); const r = answers.shift(); if (!r) throw new Error("no more"); return r; },
  });
  it("follows a redirect to a listed host and names the first host", async () => {
    const seen: string[] = [];
    const r = await make([to("https://objects.githubusercontent.com/a"), ok("pkg")], seen)("https://github.com/a/b", 100);
    expect(Buffer.from(r.bytes).toString()).toBe("pkg");
    expect(r.host).toBe("github.com");
    expect(seen).toEqual(["https://github.com/a/b", "https://objects.githubusercontent.com/a"]);
  });
  it("refuses a redirect off the list, a fourth redirect, a URL off the list, a big body and a private address", async () => {
    const code = (p: Promise<unknown>) => p.then(() => "ok", (e: StoreFetchError) => e.code);
    expect(await code(make([to("https://evil.example/x")])("https://github.com/a", 100))).toBe("store_host_refused");
    expect(await code(make([to("https://github.com/1"), to("https://github.com/2"), to("https://github.com/3"), to("https://github.com/4")])("https://github.com/a", 100))).toBe("too_many_redirects");
    expect(await code(make([ok()])("https://evil.example/a", 100))).toBe("store_host_refused");
    expect(await code(make([ok()])("https://github.com:8443/a", 100))).toBe("store_host_refused");
    expect(await code(make([ok("x".repeat(101))])("https://github.com/a", 100))).toBe("too_big");
    expect(await code(make([ok("x", { "content-length": "101" })])("https://github.com/a", 100))).toBe("too_big");
    expect(await code(make([new Response("no", { status: 404 })])("https://github.com/a", 100))).toBe("bad_status");
    const priv = createStoreFetch({ hosts: [...STORE_HOSTS], resolve: async () => ["10.0.0.1"], own: new Set(), request: async () => ok() });
    expect(await code(priv("https://github.com/a", 100))).toBe("private_address");
  });
});

/** A real plugin host and the store over it. `starts` records each version started; a version in `failStart` throws on start. */
function world(k: Keys, o: { failStart?: string[]; key?: boolean; at?: () => Date } = {}) {
  dir ??= mkdtempSync(join(tmpdir(), "orcie-1538-"));
  const audit: AuditEvent[] = [], starts: string[] = [];
  const now = o.at ?? (() => T0);
  const hooks: PluginHooks = {
    start: (p) => { starts.push(p.version); if (o.failStart?.includes(p.version)) throw new Error("no ready"); },
    stop: () => {},
  };
  const store = openPluginStore(dir, "w1", () => Buffer.alloc(32, 7));
  const host = createPluginHost({
    store, audit: { record: (e: AuditEvent) => { audit.push(e); }, recent: () => [], page: () => [] } as never,
    notifier: { unregister: () => true } as never, prefs: { forgetChannel: () => {} } as never, now, orcieKeys: k.orcieKeys, hooks,
  });
  const files = new Map<string, Uint8Array>();
  const mf = memFetch(files);
  const settings = openStoreSettings(dir, "w1");
  /** The index, plus the install route's installer over its index and download, as the server wires them. */
  const mk = () => {
    const ix = createPluginStoreIndex({
      dataDir: dir!, url: INDEX_URL, ...(o.key === false ? {} : { key: k.indexPub }), hosts: [...STORE_HOSTS],
      fetch: mf.fetch, now, audit: (kind, detail) => { audit.push({ kind, detail } as AuditEvent); }, plugins: host, store, settings, orcieKeys: k.orcieKeys,
    });
    const inst = createStoreInstaller({ host, index: ix.current, download: ix.download, now: () => now().getTime(), audit: { record: (e) => { audit.push(e as AuditEvent); } } });
    return Object.assign(ix, { install: inst.install });
  };
  const lines = (kind: string) => audit.filter((e) => e.kind === kind).map((e) => e.detail);
  return { store, host, files, asked: mf.asked, mk, audit, lines, starts, settings };
}
/** Puts the releases at their URLs and an index of them at INDEX_URL. */
function publish(w: ReturnType<typeof world>, k: Keys, seq: number, rels: ReturnType<typeof release>[], over: Record<string, unknown> = {}, life?: number) {
  for (const r of rels) w.files.set(r.url, r.bytes);
  serveIndex(w.files, index(k, { seq, plugins: [plugin(k, rels, over)], ...(life ? { lifeMs: life } : {}) }));
}

describe("#1538 the index on the server (§3.2, §3.3)", () => {
  it("caches a good index, reloads it, and keeps the last good one when a refresh is refused", async () => {
    const k = keys();
    let t = T0.getTime();
    const w = world(k, { at: () => new Date(t) });
    publish(w, k, 7, [release(k, { version: "1.0.0" })]);
    const s = w.mk();
    const v = await s.view(false);
    expect(v).toMatchObject({ seq: 7, stale: false, autoUpdate: true, fetchedAt: T0.toISOString() });
    expect(v.offline).toBeUndefined();
    expect(v.plugins).toEqual([expect.objectContaining({ id: "acme-chat", latest: expect.objectContaining({ version: "1.0.0", badge: "verified" }) })]);
    expect(existsSync(join(dir!, "plugin-store", "index.json")) && existsSync(join(dir!, "plugin-store", "index.json.sig"))).toBe(true);
    expect(w.lines("plugin.store.refreshed")).toEqual(["seq 7"]);

    // A lower seq, a bad signature, v 2 and an oversized index are each refused; seq 7 stays.
    const bad = [index(k, { seq: 6, plugins: [] }), index(k, { seq: 8, plugins: [], signer: k.other }), index(k, { seq: 8, plugins: [], v: 2 })];
    for (const ix of bad) {
      t += 61_000;
      serveIndex(w.files, ix);
      expect((await s.view(true)).seq).toBe(7);
    }
    t += 61_000;
    w.files.set(INDEX_URL, new Uint8Array(2 * 1024 * 1024 + 1));
    const last = await s.view(true);
    expect(last).toMatchObject({ seq: 7, lastError: "too_big" });
    expect(w.lines("plugin.store.refreshed")).toEqual(["seq 7", "failed index_rollback", "failed index_signature", "failed index_version", "failed too_big"]);
    expect(JSON.parse(readFileSync(join(dir!, "plugin-store", "index.json"), "utf8")).seq).toBe(7);

    // A restart reads the cache without fetching, and refreshes again only when 6 hours are up.
    const asked = w.asked.length;
    const again = w.mk();
    expect((await again.view(false)).seq).toBe(7);
    expect(w.asked.length).toBe(asked);
  });
  it("throttles a forced refresh to one a minute", async () => {
    const k = keys();
    let t = T0.getTime();
    const w = world(k, { at: () => new Date(t) });
    publish(w, k, 1, [release(k, { version: "1.0.0" })]);
    const s = w.mk();
    await s.view(true); await s.view(true);
    expect(w.asked.filter((u) => u === INDEX_URL)).toHaveLength(1);
    t += 60_000;
    await s.view(true);
    expect(w.asked.filter((u) => u === INDEX_URL)).toHaveLength(2);
  });
  it("is offline with no index (install 503), store_disabled with no key, and stale past expiresAt", async () => {
    const k = keys();
    let t = T0.getTime();
    const w = world(k, { at: () => new Date(t) });
    const s = w.mk();
    expect(await s.view(false)).toMatchObject({ seq: null, offline: true, lastError: "bad_status", plugins: [] });
    expect(await s.install("acme-chat", undefined)).toEqual({ ok: false, status: 503, code: "store_offline" });
    expect(await world(k, { key: false }).mk().view(true)).toMatchObject({ offline: true, lastError: "store_disabled" });

    t += 61_000;
    publish(w, k, 1, [release(k, { version: "1.0.0" })], {}, 86400_000);
    expect((await s.view(true)).stale).toBe(false);
    t += 2 * 86400_000;
    w.files.delete(INDEX_URL);
    const v = await s.view(false);
    expect(v).toMatchObject({ seq: 1, stale: true });
    // Stale still installs (§3.3).
    expect((await s.install("acme-chat", undefined)).ok).toBe(true);
  });
});

describe("#1538 install from the store (§5)", () => {
  it("downloads the newest version, checks its digest and hands it to upload; approve makes the record a store plugin", async () => {
    const k = keys();
    const w = world(k);
    const r1 = release(k, { version: "1.0.0" });
    publish(w, k, 1, [r1]);
    const s = w.mk();
    const up = await s.install("acme-chat", undefined);
    expect(up.ok).toBe(true);
    if (!up.ok) return;
    expect(up.value).toMatchObject({ manifest: expect.objectContaining({ id: "acme-chat", version: "1.0.0" }), badge: "verified", pendingId: expect.any(String), store: { version: "1.0.0", seq: 1 } });
    expect(w.lines("plugin.store.download")).toEqual(["acme-chat 1.0.0 github.com 200 5"]);
    const ok = await w.host.approve("acme-chat", { pendingId: up.value.pendingId, secrets: { ACME_TOKEN: "x" } }, "owner");
    expect(ok.ok).toBe(true);
    expect(w.store.get("acme-chat")).toMatchObject({ source: "store", current: { version: "1.0.0" }, enabled: true });
  });
  it("refuses a digest mismatch before upload, an unknown id or version, and a bad body", async () => {
    const k = keys();
    const w = world(k);
    const r1 = release(k, { version: "1.0.0" });
    publish(w, k, 1, [r1]);
    w.files.set(r1.url, new Uint8Array(Buffer.concat([Buffer.from(r1.bytes.subarray(0, r1.bytes.length - 1)), Buffer.from([1])])));
    const s = w.mk();
    expect(await s.install("acme-chat", undefined)).toEqual({ ok: false, status: 502, code: "digest_mismatch" });
    expect(w.lines("plugin.refused")).toEqual(["acme-chat digest_mismatch"]);
    expect(w.store.get("acme-chat")).toBeUndefined();
    expect(await s.install("acme-nope", undefined)).toMatchObject({ status: 404, code: "not_in_store" });
    expect(await s.install("acme-chat", { version: "9.9.9" })).toMatchObject({ status: 404, code: "not_in_store" });
    expect(await s.install("acme-chat", { version: 1 })).toMatchObject({ status: 400, code: "bad_body" });
    expect(await s.install("acme-chat", { other: 1 })).toMatchObject({ status: 400, code: "bad_body" });
  });
  it("answers api_mismatch for a named version this server can't run", async () => {
    const k = keys();
    const w = world(k);
    publish(w, k, 1, [release(k, { version: "2.0.0", over: { orcieApi: "^9" } }), release(k, { version: "1.0.0" })]);
    const s = w.mk();
    expect(await s.install("acme-chat", { version: "2.0.0" })).toMatchObject({ status: 400, code: "api_mismatch" });
    const up = await s.install("acme-chat", undefined);
    expect(up.ok && up.value.manifest.version).toBe("1.0.0");
  });
});

describe("#1538 auto-update (§5.1, §5.2)", () => {
  /** Installs 1.0.0 from the store (or as a sideload), then publishes `next` at seq 2 and lets a refresh run. */
  async function installed(o: { next: Parameters<typeof release>[1]; sideload?: boolean; auto?: boolean; life?: number; after?: number; failStart?: string[]; authorKeyOf?: "other" }) {
    const k = keys();
    let t = T0.getTime();
    const w = world(k, { at: () => new Date(t), ...(o.failStart ? { failStart: o.failStart } : {}) });
    const r1 = release(k, { version: "1.0.0" });
    publish(w, k, 1, [r1], {}, o.life);
    const s = w.mk();
    if (o.sideload) {
      const up = await w.host.upload(r1.bytes, Buffer.from(JSON.stringify(r1.entry.sig)));
      if (!up.ok) throw new Error(up.code);
      await w.host.approve("acme-chat", { pendingId: up.value.pendingId, secrets: { ACME_TOKEN: "x" } }, "owner");
    } else {
      const up = await s.install("acme-chat", undefined);
      if (!up.ok) throw new Error(up.code);
      await w.host.approve("acme-chat", { pendingId: up.value.pendingId, secrets: { ACME_TOKEN: "x" } }, "owner");
    }
    if (o.auto === false) w.settings.setAutoUpdate(false);
    t += 6 * 3600_000 + (o.after ?? 0);
    const r2 = release(k, o.next);
    publish(w, k, 2, o.authorKeyOf === "other" ? [r2] : [r2, r1], {}, o.life);
    await s.tick();
    await s.settled();
    const rec = () => w.store.get("acme-chat")!;
    return { w, s, k, rec, setT: (x: number) => { t = x; }, t: () => t, r1, r2 };
  }

  it("updates a verified minor version that asks for nothing new, by auto, keeping the secret", async () => {
    const { rec, w } = await installed({ next: { version: "1.1.0" } });
    expect(rec().current?.version).toBe("1.1.0");
    expect(rec().source).toBe("store");
    expect(rec().pending).toBeUndefined();
    expect(w.store.secret("acme-chat", "ACME_TOKEN")).toBe("x");
    expect(w.starts).toEqual(["1.0.0", "1.1.0"]);
    expect(w.lines("plugin.approved").at(-1)).toMatch(/^acme-chat 1\.1\.0/);
  });
  it("shows an update in the row, with auto true only when it would fire", async () => {
    const { s, rec } = await installed({ next: { version: "2.0.0" } });
    expect(rec().current?.version).toBe("1.0.0");
    const row = (await s.view(false)).plugins[0]!;
    expect(row).toMatchObject({ installed: { version: "1.0.0", badge: "verified" }, update: { version: "2.0.0", auto: false } });
  });
  it("does not fire for unverified, a new major, more grants, another key, the switch off, a stale index, or a sideload", async () => {
    const cases: Array<[string, Parameters<typeof installed>[0]]> = [
      ["unverified", { next: { version: "1.1.0", verified: false } }],
      ["new major", { next: { version: "2.0.0" } }],
      ["more grants", { next: { version: "1.1.0", over: { net: ["api.acme.example", "cdn.acme.example"] } } }],
      ["switch off", { next: { version: "1.1.0" }, auto: false }],
      ["stale", { next: { version: "1.1.0" }, life: 3600_000 }],
      ["sideload", { next: { version: "1.1.0" }, sideload: true }],
    ];
    for (const [name, c] of cases) {
      const { rec, w } = await installed(c);
      expect([name, rec().current?.version]).toEqual([name, "1.0.0"]);
      if (name === "more grants") expect([name, rec().pending?.version]).toEqual([name, "1.1.0"]); // held for the owner
      else expect([name, rec().pending]).toEqual([name, undefined]);
      rmSync(dir!, { recursive: true, force: true }); dir = undefined;
      void w;
    }
    // Another author key: the index lists acme-chat under a new key, so no update is offered at all.
    const k = keys();
    const w = world(k);
    const r1 = release(k, { version: "1.0.0" });
    publish(w, k, 1, [r1]);
    const s = w.mk();
    const up = await s.install("acme-chat", undefined);
    if (!up.ok) throw new Error(up.code);
    await w.host.approve("acme-chat", { pendingId: up.value.pendingId, secrets: { ACME_TOKEN: "x" } }, "owner");
    const other = release(k, { version: "1.1.0", signer: k.other });
    w.files.set(other.url, other.bytes);
    serveIndex(w.files, index(k, { seq: 2, plugins: [plugin(k, [other])] }));
    await s.view(true).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 0));
    await s.settled();
    expect(w.store.get("acme-chat")!.current?.version).toBe("1.0.0");
    expect(w.store.get("acme-chat")!.pending).toBeUndefined();
  });
  it("a failed start rolls back to the running version, and that version isn't tried again", async () => {
    const { rec, w, s, setT, t } = await installed({ next: { version: "1.1.0" }, failStart: ["1.1.0"] });
    expect(rec().current?.version).toBe("1.0.0");
    expect(rec().pending).toBeUndefined();
    expect(w.starts).toEqual(["1.0.0", "1.1.0", "1.0.0"]);
    expect(JSON.parse(readFileSync(join(dir!, "plugins", "w1", "store.json"), "utf8")).failed).toEqual({ "acme-chat": ["1.1.0"] });
    const n = w.starts.length;
    setT(t() + 7 * 3600_000);
    await s.tick(); await s.settled();
    expect(w.starts.length).toBe(n);
    expect((await s.view(false)).plugins[0]!.update).toEqual({ version: "1.1.0", auto: false });
  });
});
