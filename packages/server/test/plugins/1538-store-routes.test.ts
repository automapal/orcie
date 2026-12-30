// #1538 step 2 [automapal-orcie-be]: GET /api/plugins/store (docs/design/plugin-store.md §5, §7) and the index wired into be-4's
// POST /api/plugins/store/:id/install as pluginStoreInstall {index, download}, against a real server and an in-memory store.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ed25519Raw } from "@orcie/plugin-sdk";
import { pluginStoreConfig, startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import { INDEX_URL, index, keys, memFetch, plugin, release, serveIndex } from "../../test-support/plugin-store-fixture.js";
import { STORE_DEFAULT_KEY, STORE_DEFAULT_URL } from "../../src/domain/plugin-store-index.js";

let srv: RunningServer | undefined, dir: string | undefined, keyDir: string | undefined;
afterEach(async () => {
  await srv?.stop(); srv = undefined;
  for (const d of [dir, keyDir]) if (d) rmSync(d, { recursive: true, force: true });
  dir = keyDir = undefined;
});

type Who = { cookie: string; csrf: string };
const j = async (r: Response) => JSON.parse(await r.text() || "null");
const call = (who: Who, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
  method, headers: { cookie: who.cookie, "x-csrf-token": who.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
const auditOf = async (o: Who, kind: string) => ((await j(await call(o, "GET", `/api/audit?kind=${kind}&limit=200`))).entries as Array<{ kind: string; detail: string }>)
  .filter((e) => e.kind.startsWith(kind)).map((e) => `${e.kind} ${e.detail}`).reverse();

async function world(o: { enroll?: boolean; key?: boolean } = {}) {
  const k = keys();
  const files = new Map<string, Uint8Array>();
  const mf = memFetch(files);
  dir = mkdtempSync(join(tmpdir(), "orcie-1538r-"));
  keyDir = mkdtempSync(join(tmpdir(), "orcie-1538r-key-"));
  srv = await startServer({
    port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "automapal-orcie", "server.key"),
    pluginOrcieKeys: k.orcieKeys, pluginHooks: { start: () => {}, stop: () => {} },
    pluginStoreIndex: { url: INDEX_URL, ...(o.key === false ? {} : { key: k.indexPub }), fetch: mf.fetch },
  });
  const owner = await ownerSession(srv.url, dir, o.enroll ?? true);
  return { k, files, asked: mf.asked, owner };
}

describe("#1538 the store list and the index behind install (§5)", () => {
  it("lists the store, installs into the upload path (pendingId), and approve makes a store plugin", async () => {
    const w = await world();
    const r1 = release(w.k, { version: "1.0.0" });
    w.files.set(r1.url, r1.bytes);
    serveIndex(w.files, index(w.k, { seq: 3, plugins: [plugin(w.k, [r1])] }));

    const v = await j(await call(w.owner, "GET", "/api/plugins/store"));
    expect(v).toMatchObject({ seq: 3, stale: false, autoUpdate: true, plugins: [{ id: "acme-chat", latest: { version: "1.0.0", badge: "verified" } }] });
    expect(v.plugins[0].installed).toBeUndefined();

    const r = await call(w.owner, "POST", "/api/plugins/store/acme-chat/install");
    expect(r.status).toBe(201); // as the upload answers
    const up = await j(r);
    expect(up).toMatchObject({ pendingId: expect.any(String), badge: "verified", manifest: { id: "acme-chat", version: "1.0.0" }, store: { version: "1.0.0", seq: 3 } });
    expect((await call(w.owner, "GET", `/api/plugins/packages/${up.pendingId}`)).status).toBe(200);
    const ok = await call(w.owner, "POST", "/api/plugins/acme-chat/approve", { pendingId: up.pendingId, secrets: { ACME_TOKEN: "x" } });
    expect(ok.status).toBe(200);
    const ws = readdirSync(join(dir!, "plugins"))[0]!;
    expect(JSON.parse(readFileSync(join(dir!, "plugins", ws, "state.json"), "utf8"))).toMatchObject([{ id: "acme-chat", source: "store", current: { version: "1.0.0" } }]);
    const after = await j(await call(w.owner, "GET", "/api/plugins/store"));
    expect(after.plugins[0]).toMatchObject({ installed: { version: "1.0.0" } });
    expect(after.plugins[0].update).toBeUndefined();
    expect(await auditOf(w.owner, "plugin.store.download")).toEqual(["plugin.store.download acme-chat 1.0.0 github.com 200 5"]);
    expect(await auditOf(w.owner, "plugin.store.refreshed")).toEqual(["plugin.store.refreshed seq 3"]);
  });

  it("answers 503 store_offline with no index, and offline/store_disabled with no key", async () => {
    const w = await world({ key: false });
    const v = await j(await call(w.owner, "GET", "/api/plugins/store?refresh=1"));
    expect(v).toMatchObject({ seq: null, offline: true, lastError: "store_disabled", plugins: [] });
    const r = await call(w.owner, "POST", "/api/plugins/store/acme-chat/install", {});
    expect({ status: r.status, body: await j(r) }).toEqual({ status: 503, body: { error: "store_offline", code: "store_offline" } });
    expect(w.asked).toEqual([]);
  });

});

describe("#1538 pluginStoreConfig (§3.1)", () => {
  it("needs the env pair together, a raw Ed25519 key and an https URL; a mirror's host joins the list", () => {
    const k = keys();
    const raw = ed25519Raw(k.indexPub);
    expect(() => pluginStoreConfig(undefined, { ORCIE_PLUGIN_STORE_URL: "https://mirror.example/index.json" })).toThrow(/together/);
    expect(() => pluginStoreConfig(undefined, { ORCIE_PLUGIN_STORE_URL: "https://mirror.example/index.json", ORCIE_PLUGIN_STORE_KEY: "nope" })).toThrow(/Ed25519/);
    expect(() => pluginStoreConfig(undefined, { ORCIE_PLUGIN_STORE_URL: "http://mirror.example/index.json", ORCIE_PLUGIN_STORE_KEY: raw })).toThrow(/https/);
    const c = pluginStoreConfig(undefined, { ORCIE_PLUGIN_STORE_URL: "https://mirror.example/index.json", ORCIE_PLUGIN_STORE_KEY: raw });
    expect(c.hosts).toContain("mirror.example");
    expect(c.hosts).toContain("github.com");
    expect(c.key?.equals(k.indexPub)).toBe(true);
    const none = pluginStoreConfig(undefined, {});
    expect(none.key?.equals(pluginStoreConfig(undefined, { ORCIE_PLUGIN_STORE_URL: STORE_DEFAULT_URL, ORCIE_PLUGIN_STORE_KEY: STORE_DEFAULT_KEY }).key!)).toBe(true); // [automapal-orcie-lead] pinned official key
    expect(none.hosts).not.toContain("mirror.example");
  });
});
