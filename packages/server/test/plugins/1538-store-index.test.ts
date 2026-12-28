// #1538 step 2 [automapal-orcie-be]: the store index, its fetch and cache (docs/design/plugin-store.md §2, §3, §7), and be-4's
// installer (domain/plugin-store-install.ts) fed by the index's current() and download, as the server wires them.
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
function world(k: Keys, o: { failStart?: string[]; key?: boolean; at?: () => Date; auto?: boolean } = {}) {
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
      fetch: mf.fetch, now, audit: (kind, detail) => { audit.push({ kind, detail } as AuditEvent); }, store, settings, orcieKeys: k.orcieKeys,
      ...(o.auto ? { host } : {}),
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

describe("#1538 install through the index (§5)", () => {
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
});

describe("#1538 automatic updates after a refresh (§5.2) [automapal-orcie-be]", () => {
  it("a newer seq with a newer verified same-major version updates the store plugin; the same seq again changes nothing", async () => {
    const k = keys();
    let t = T0.getTime();
    const w = world(k, { at: () => new Date(t), auto: true });
    publish(w, k, 1, [release(k, { version: "1.0.0" })]);
    const s = w.mk();
    const up = await s.install("acme-chat", undefined);
    if (!up.ok) throw new Error("install");
    expect((await w.host.approve("acme-chat", { pendingId: up.value.pendingId, secrets: { ACME_TOKEN: "x" } }, "owner")).ok).toBe(true);
    expect(w.starts).toEqual(["1.0.0"]);

    t += 61_000;
    publish(w, k, 2, [release(k, { version: "1.1.0" }), release(k, { version: "1.0.0" })]);
    expect((await s.view(true)).seq).toBe(2);
    await s.settled();
    expect(w.store.get("acme-chat")).toMatchObject({ source: "store", current: { version: "1.1.0" }, enabled: true });
    expect(w.store.get("acme-chat")?.pending).toBeUndefined();
    expect(w.starts).toEqual(["1.0.0", "1.1.0"]);
    expect(w.lines("plugin.store.download")).toContain("acme-chat 1.1.0 github.com 200 5");

    // The same index again: nothing newer, nothing downloaded or started.
    const asked = w.asked.length;
    t += 61_000;
    expect((await s.view(true)).seq).toBe(2);
    await s.settled();
    expect(w.asked.slice(asked).every((u) => u.startsWith(INDEX_URL))).toBe(true);
    expect(w.starts).toEqual(["1.0.0", "1.1.0"]);
  });
  it("with the switch off, or a bad download, the refresh still succeeds and the plugin stays", async () => {
    const k = keys();
    let t = T0.getTime();
    const w = world(k, { at: () => new Date(t), auto: true });
    publish(w, k, 1, [release(k, { version: "1.0.0" })]);
    const s = w.mk();
    const up = await s.install("acme-chat", undefined);
    if (!up.ok) throw new Error("install");
    await w.host.approve("acme-chat", { pendingId: up.value.pendingId, secrets: { ACME_TOKEN: "x" } }, "owner");

    w.settings.setAutoUpdate(false);
    t += 61_000;
    const r2 = release(k, { version: "1.1.0" });
    publish(w, k, 2, [r2, release(k, { version: "1.0.0" })]);
    await s.view(true); await s.settled();
    expect(w.store.get("acme-chat")?.current?.version).toBe("1.0.0");

    w.settings.setAutoUpdate(true);
    w.files.set(r2.url, new Uint8Array(r2.bytes.length)); // same size, wrong digest
    t += 61_000;
    expect(await s.view(true)).toMatchObject({ seq: 2 });
    await s.settled();
    expect((await s.view(false)).lastError).toBeUndefined();
    expect(w.store.get("acme-chat")?.current?.version).toBe("1.0.0");
    expect(w.store.get("acme-chat")?.pending).toBeUndefined();
  });
  it("a version that asked for more grants (be-4's memo) shows update auto:false in the store list (lead #7029)", async () => {
    const k = keys();
    let t = T0.getTime();
    const w = world(k, { at: () => new Date(t), auto: true });
    publish(w, k, 1, [release(k, { version: "1.0.0" })]);
    const s = w.mk();
    const up = await s.install("acme-chat", undefined);
    if (!up.ok) throw new Error("install");
    await w.host.approve("acme-chat", { pendingId: up.value.pendingId, secrets: { ACME_TOKEN: "x" } }, "owner");

    w.settings.setAutoUpdate(false); // no automatic run while the index moves on
    t += 61_000;
    publish(w, k, 2, [release(k, { version: "1.1.0" }), release(k, { version: "1.0.0" })]);
    await s.view(true); await s.settled();
    w.settings.setAutoUpdate(true);
    expect((await s.view(false)).plugins[0]?.update).toEqual({ version: "1.1.0", auto: true });
    expect((await s.view(false)).held).toBe(0);

    w.settings.markMoreGrants("acme-chat", "1.1.0");
    expect((await s.view(false)).plugins[0]?.update).toEqual({ version: "1.1.0", auto: false });
    expect((await s.view(false)).held).toBe(1); // #1538 [automapal-orcie-be]: the Plugins tab count (§8 item 8)
    expect(w.store.get("acme-chat")?.current?.version).toBe("1.0.0");
  });

  it("a refresh whose index hint asks for more grants audits plugin.store.held once and counts it (#1538 [automapal-orcie-be])", async () => {
    const k = keys();
    let t = T0.getTime();
    const w = world(k, { at: () => new Date(t), auto: true });
    publish(w, k, 1, [release(k, { version: "1.0.0" })]);
    const s = w.mk();
    const up = await s.install("acme-chat", undefined);
    if (!up.ok) throw new Error("install");
    await w.host.approve("acme-chat", { pendingId: up.value.pendingId, secrets: { ACME_TOKEN: "x" } }, "owner");
    expect((await s.view(false)).held).toBe(0);
    const downloads = w.lines("plugin.store.download").length; // the install's

    const more = { net: ["api.acme.example", "files.acme.example"] };
    t += 61_000;
    publish(w, k, 2, [release(k, { version: "1.1.0", over: more }), release(k, { version: "1.0.0" })]);
    await s.view(true); await s.settled();
    t += 61_000;
    publish(w, k, 3, [release(k, { version: "1.1.0", over: more }), release(k, { version: "1.0.0" })]);
    const v = await s.view(true); await s.settled();
    expect(w.lines("plugin.store.held")).toEqual(["acme-chat 1.1.0"]);
    expect(w.lines("plugin.store.download").length).toBe(downloads); // held by the hint: never downloaded
    expect(v.plugins[0]?.update).toEqual({ version: "1.1.0", auto: false });
    expect((await s.view(false)).held).toBe(1);
    expect(w.store.get("acme-chat")?.current?.version).toBe("1.0.0");

    w.settings.setAutoUpdate(false); // the switch off holds nothing: every update waits for the owner
    expect((await s.view(false)).held).toBe(0);
  });
});
