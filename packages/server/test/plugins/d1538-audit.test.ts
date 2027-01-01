// #1538 acceptance audit [automapal-orcie-frontend]: one test per box of issue 1538's acceptance list (the plugin store), on main as
// it stands. A box main meets is a plain test; a box it misses is `it.fails` with its reason in the title. The two gaps read the live
// store release (STORE_DEFAULT_URL) with the pinned key, so they need the network; offline they also fail, as expected.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ed25519PublicKey } from "@orcie/plugin-sdk";
import { STORE_HOSTS } from "../../src/adapters/plugin-store-fetch.js";
import { STORE_DEFAULT_KEY, STORE_DEFAULT_URL, validateIndex, type IndexCheck } from "../../src/domain/plugin-store-index.js";
import { index, keys, plugin, release } from "../../test-support/plugin-store-fixture.js";

const ROOT = join(__dirname, "../../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const HOSTS = new Set<string>(STORE_HOSTS);

/** The live store index as a server with no store settings reads it: the default URL, its `.sig`, the pinned key. */
async function liveIndex(): Promise<IndexCheck> {
  const get = async (url: string) => {
    const r = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  };
  const key = ed25519PublicKey(STORE_DEFAULT_KEY.key);
  if (!key) throw new Error("STORE_DEFAULT_KEY is not an Ed25519 key");
  return validateIndex({ bytes: await get(STORE_DEFAULT_URL), sigBytes: await get(`${STORE_DEFAULT_URL}.sig`), key, hosts: HOSTS });
}

describe("#1538 acceptance audit", () => {
  it("1. the design note covers the index, fetch and cache, publish, install and updates, routes, delivery and open choices", () => {
    const d = read("docs/design/plugin-store.md");
    for (const h of [/^## 2\. /m, /^## 3\. /m, /^## 4\. /m, /^## 5\. /m, /^## 6\. /m, /^## 7\. /m, /^## 8\. /m, /^## 9\. Open choices/m]) {
      expect(d).toMatch(h);
    }
    expect(d).toMatch(/Recommend/);
  });

  it("2. the server has the store routes, and its index check takes a signed index and refuses a tampered one", () => {
    const s = read("packages/server/src/adapters/http/server.ts");
    expect(s).toContain("/api/plugins/store");
    expect(s).toContain("/api/plugins/store/auto-update");
    expect(s).toMatch(/\/api\/plugins\/store\/:id\/install/);
    const lan = read("packages/server/src/domain/lan-routes.ts");
    expect(lan).toContain("/api/plugins/store");
    const k = keys();
    const ix = index(k, { seq: 3, plugins: [plugin(k, [release(k, { version: "1.0.0" })])] });
    const ok = validateIndex({ bytes: ix.bytes, sigBytes: ix.sig, key: k.indexPub, hosts: HOSTS, orcieKeys: k.orcieKeys });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.index.plugins).toHaveLength(1);
    const flipped = new Uint8Array(ix.bytes); flipped[flipped.length - 2]! ^= 1;
    expect(validateIndex({ bytes: flipped, sigBytes: ix.sig, key: k.indexPub, hosts: HOSTS }).ok).toBe(false);
    expect(ed25519PublicKey(STORE_DEFAULT_KEY.key)).toBeDefined();
  });

  it.fails("3. the orcie-plugins store release lists its plugins: it lists 0, as webhook-notify and hello-notify have no author.json/releases/*.sig", async () => {
    // The index lists manifest ids: "webhook" (fixtures/webhook-notify) and "hello" (docs/guide/examples/hello-notify), not folder names.
    const c = await liveIndex();
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    expect(c.index.plugins.map((p) => p.id)).toEqual(expect.arrayContaining(["webhook", "hello"]));
  }, 40_000);

  it("4. the web app has the Browse tab with search, categories, badge, install and update, in both languages", () => {
    expect(existsSync(join(ROOT, "apps/web/src/PluginStoreBrowse.tsx"))).toBe(true);
    expect(read("apps/web/src/PluginsTabs.tsx")).toContain("plugins-panel-browse");
    const spec = read("docs/spec/08-clients-web-and-mobile.md");
    for (const id of ["plugins-tabs", "plugins-tab-browse", "plugins-store", "plugins-store-search", "plugins-store-category", "plugins-store-badge", "plugins-store-install", "plugins-store-update", "plugins-store-autoupdate"]) {
      expect(spec).toContain(id);
    }
    expect(JSON.parse(read("apps/web/src/i18n/zh-CN.json"))["plugins.store.heading"]).toBeTruthy();
    for (const img of ["browse", "install", "stale", "update"]) {
      expect(existsSync(join(ROOT, `docs/guide/images/install-plugin-store-${img}.png`))).toBe(true);
      expect(existsSync(join(ROOT, `docs/guide/images/install-plugin-store-${img}.zh-CN.png`))).toBe(true);
    }
  });

  it("5. an e2e installs from a store and takes its update at 1280 and 390, and the publish guide is in both languages", () => {
    const e2e = read("packages/e2e/tests/fe3-1538-store-update.spec.ts");
    expect(e2e).toMatch(/install from the store/);
    expect(e2e).toMatch(/width: 1280/);
    expect(e2e).toMatch(/width: 390/);
    expect(read("packages/plugin-sdk/src/cli.ts")).toMatch(/orcie plugin publish/);
    expect(existsSync(join(ROOT, "docs/guide/publish-plugin.md"))).toBe(true);
    expect(existsSync(join(ROOT, "docs/guide/publish-plugin.zh-CN.md"))).toBe(true);
    expect(read("docs/guide/install-plugin.md")).toContain("publish-plugin.md");
  });

  it.fails("goal: a second workspace can install a published plugin from the default store: the live index has no plugin to install", async () => {
    const c = await liveIndex();
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    expect(c.index.plugins.length).toBeGreaterThan(0);
    expect(c.index.plugins[0]!.versions.length).toBeGreaterThan(0);
  }, 40_000);
});
