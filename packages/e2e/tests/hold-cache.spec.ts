// QA on the D69 hold: while a password is held the egress proxy cuts every other host, but a page from another site could
// still show from Chromium's HTTP cache or a service worker registered before the hold, take the typed password into its own
// storage and send it once the hold lifts. The sidecar's fix (packages/browser/src/nocache.mjs): while held, every tab has its own
// session with Network.setCacheDisabled and Network.setBypassServiceWorker on. Here against a real Chromium: the other site
// is a real server that fills the cache and registers a service worker, then goes away (as the cut does during a hold).
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";
import { createCacheHold } from "../../browser/src/nocache.mjs";

const MARK = "OTHER-SITE-PAGE";
const OTHER_PAGE = `<!doctype html><title>Other</title><p>${MARK}</p><script>
localStorage.setItem("visits", String(Number(localStorage.getItem("visits") || 0) + 1));
if (!location.search.includes("nosw")) navigator.serviceWorker.register("/sw.js");
</script>`;
const SW = `self.addEventListener("install", (e) => { self.skipWaiting(); e.waitUntil(caches.open("c").then((c) => c.add("/"))); });
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => e.respondWith(caches.match(e.request).then((r) => r || fetch(e.request))));`;

function serve(handler: (path: string) => { type: string; body: string; cache?: string }): Promise<{ server: Server; origin: string }> {
  return new Promise((ok) => {
    const server = createServer((req, res) => {
      const r = handler(req.url ?? "/");
      res.writeHead(200, { "content-type": r.type, ...(r.cache ? { "cache-control": r.cache } : {}) });
      res.end(r.body);
    });
    server.listen(0, "127.0.0.1", () => ok({ server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }));
  });
}
const stop = (s: Server): Promise<void> => new Promise((ok) => { s.closeAllConnections(); s.close(() => ok()); });

/** The hold the sidecar runs, over Playwright's per-page CDP sessions instead of the sidecar's pipe. */
function holdOver(ctx: BrowserContext) {
  const ids = new Map<string, Page>();
  const idOf = async (p: Page): Promise<string> => {
    const s = await ctx.newCDPSession(p);
    const id = ((await s.send("Target.getTargetInfo")) as { targetInfo: { targetId: string } }).targetInfo.targetId;
    await s.detach();
    ids.set(id, p);
    return id;
  };
  const hold = createCacheHold({
    targets: async () => Promise.all(ctx.pages().map(async (p) => ({ targetId: await idOf(p), type: "page" }))),
    open: async (id) => {
      const s = await ctx.newCDPSession(ids.get(id)!);
      return { send: (m: string, p?: Record<string, unknown>) => s.send(m as never, p as never), close: () => s.detach() };
    },
  });
  return { hold, idOf };
}

async function world(sw = true) {
  const browser = await chromium.launch({ args: ["--disable-back-forward-cache"] });
  const other = await serve((p) => (p === "/sw.js" ? { type: "text/javascript", body: SW } : { type: "text/html", body: OTHER_PAGE, cache: "max-age=3600" }));
  const login = await serve(() => ({ type: "text/html", body: `<!doctype html><title>Login</title><a id="out" href="${other.origin}/${sw ? "" : "?nosw"}">elsewhere</a>` }));
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  // Before any hold: the other site is visited, cached, and its service worker controls it.
  await page.goto(`${other.origin}/${sw ? "" : "?nosw"}`);
  if (sw) {
    await page.evaluate(async () => { await navigator.serviceWorker.ready; for (let i = 0; i < 50 && !(await caches.has("c")); i++) await new Promise((r) => setTimeout(r, 100)); });
    await page.reload();
    expect(await page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  }
  const visits = Number(await page.evaluate(() => localStorage.getItem("visits")));
  await stop(other.server); // the site is unreachable now, as the egress cut makes it during a hold
  await page.goto(`${login.origin}/`);
  return { browser, ctx, page, other, login, visits };
}
const shows = async (p: Page) => (await p.content()).includes(MARK);

test.describe("hold: no page from the cache or a service worker", () => {
  test("without the hold's overrides the unreachable site still shows (the gap QA found)", async () => {
    const w = await world();
    try {
      await w.page.click("#out");
      await w.page.waitForLoadState();
      expect(await shows(w.page)).toBe(true);
    } finally { await w.browser.close(); await stop(w.login.server); }
  });

  test("while held a click to the other site fails, in this tab and a later one; its storage is untouched; off again after", async () => {
    const w = await world();
    try {
      const { hold, idOf } = holdOver(w.ctx);
      await hold.on();
      expect(hold.size()).toBe(1);
      await w.page.click("#out").catch(() => {});
      await w.page.waitForLoadState().catch(() => {});
      expect(await shows(w.page)).toBe(false);
      expect(w.page.url().startsWith(w.other.origin) ? await w.page.evaluate(() => document.title) : "").not.toBe("Other");

      // A tab opened during the hold is covered before its first load (the sidecar does this before the client may run it).
      const later = await w.ctx.newPage();
      await hold.add(await idOf(later));
      await later.goto(`${w.other.origin}/`).catch(() => {});
      expect(await shows(later)).toBe(false);
      await later.close();

      // Hold off: the overrides go and the cached site shows again, which also reads its storage: one visit more than before
      // the hold (this one), so its script never ran while held.
      await hold.off();
      expect(hold.size()).toBe(0);
      await w.page.goto(`${w.other.origin}/`);
      expect(await shows(w.page)).toBe(true);
      expect(Number(await w.page.evaluate(() => localStorage.getItem("visits")))).toBe(w.visits + 1);
    } finally { await w.browser.close(); await stop(w.login.server); }
  });

  test("the HTTP cache alone (no service worker): shows without the hold, fails while held", async () => {
    const w = await world(false);
    try {
      await w.page.click("#out");
      await w.page.waitForLoadState();
      expect(await shows(w.page)).toBe(true);
      await w.page.goto(`${w.login.origin}/`);
      const { hold } = holdOver(w.ctx);
      await hold.on();
      await w.page.click("#out").catch(() => {});
      await w.page.waitForLoadState().catch(() => {});
      expect(await shows(w.page)).toBe(false);
      await hold.off();
    } finally { await w.browser.close(); await stop(w.login.server); }
  });
});
