import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #453 item 3: while an upgrade waits for running turns, the owner sees a banner on every page with the count, the
// names still working, and Update now (POST /api/drain/skip). GET /api/drain and the `server-drain` SSE event
// are stubbed with page.route in the agreed shape; en + zh-CN at 1280px and 390px. [automapal-orcie-fe-4]
interface RunningTurn { readonly agentId: string; readonly name: string }
interface DrainState { readonly draining: boolean; readonly running: readonly RunningTurn[] }

/** Stubs GET /api/drain, POST /api/drain/skip and the `server-drain` events on /api/events (one event per connection). */
async function mockDrain(page: Page, initial: DrainState = { draining: false, running: [] }) {
  const seen = { gets: 0, skips: 0, events: 0, skipBody: "", skipCsrf: "" };
  let state: DrainState = initial;
  let closed = false;
  let conflictOnce = false;
  let eventId = 0;
  const queue: DrainState[] = [];
  const waiters: Array<(v: DrainState | undefined) => void> = [];
  const deliver = (payload: DrainState) => { const w = waiters.shift(); if (w) w(payload); else queue.push(payload); };

  // The real server has no /api/drain yet: say the optional route is served so the web app reads GET /api/drain at load.
  await page.route("**/api/session", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    const body = await res.json() as { features?: Record<string, unknown> };
    return route.fulfill({ response: res, json: { ...body, features: { ...(body.features ?? {}), drain: true } } });
  });

  await page.route("**/api/events", async (route) => {
    const payload = await new Promise<DrainState | undefined>((resolve) => {
      if (closed) return resolve(undefined);
      const queued = queue.shift();
      if (queued) return resolve(queued);
      waiters.push(resolve);
    });
    try {
      if (closed || !payload) return await route.abort();
      const id = ++eventId;
      seen.events++;
      await route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
        body: `retry: 40\n\nid: ${id}\ndata: ${JSON.stringify({ id, type: "server-drain", draining: payload.draining, running: payload.running })}\n\n` });
    } catch { /* the page closed while a connection was pending */ }
  });

  await page.route("**/api/drain**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === "/api/drain" && req.method() === "GET") {
      seen.gets++;
      return route.fulfill({ json: { draining: state.draining, running: state.running } });
    }
    if (path === "/api/drain/skip" && req.method() === "POST") {
      seen.skips++;
      seen.skipBody = req.postData() ?? "";
      seen.skipCsrf = req.headers()["x-csrf-token"] ?? "";
      if (conflictOnce) {
        conflictOnce = false;
        return route.fulfill({ status: 409, json: { error: "Orcie is not updating", code: "not_draining" } });
      }
      state = { draining: false, running: [] };
      return route.fulfill({ status: 202, json: { draining: false, running: [] } });
    }
    return route.continue();
  });

  return {
    seen, set: (next: DrainState) => { state = next; },
    push: (next: DrainState) => { state = next; deliver(next); },
    conflictOnce: () => { conflictOnce = true; },
    close: async () => { closed = true; while (waiters.length) waiters.shift()!(undefined); },
  };
}

const LANGS = [
  ["en", {
    one: "Updating Orcie, waiting for 1 running turn",
    two: "Updating Orcie, waiting for 2 running turns",
    oneNames: "Still working: Echo",
    twoNames: "Still working: Echo, Ada",
    skip: "Update now",
  }],
  ["zh-CN", {
    one: "正在更新 Orcie，等待 1 个运行中的回合",
    two: "正在更新 Orcie，等待 2 个运行中的回合",
    oneNames: "仍在工作：Echo",
    twoNames: "仍在工作：Echo，Ada",
    skip: "立即更新",
  }],
] as const;

// #280: en at 1280 is covered by unit tests in apps/web/test/drain.test.tsx: "api: GET /api/drain reads the status…",
// "shows the running count (singular/plural)…" and "reads GET /api/drain at load, follows server-drain live events…";
// zh-CN and 390 stay here for layout. [automapal-orcie-fe-4]
for (const [lang, words] of LANGS) {
  for (const [w, h] of [[1280, 800], [390, 844]] as const) {
    if (lang === "en" && w === 1280) continue;
    test(`upgrade drain banner: live count and names, Update now at ${w} (${lang})`, async ({ page }, info) => {
      await signInAsOwner(page.request);
      await page.setViewportSize({ width: w, height: h });
      if (lang !== "en") await page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, lang);
      const mock = await mockDrain(page);
      const noSideways = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
      const phone = w <= 640;
      const rootId = phone ? "drain-banner-phone" : "drain-banner";
      try {
        // Home: on a phone this is the sidebar alone (phone banner at the top); on desktop it is the main column.
        await page.goto("/");
        await expect.poll(() => mock.seen.gets).toBeGreaterThanOrEqual(1);
        await expect(page.getByTestId(rootId)).toHaveCount(0);

        // SSE: one running turn, then two names still working (the title is plural and names update live).
        mock.push({ draining: true, running: [{ agentId: "a_echo", name: "Echo" }] });
        const banner = page.getByTestId(rootId);
        await expect(banner).toBeVisible();
        await expect(banner).toContainText(words.one);
        await expect(page.getByTestId(`${rootId}-running`)).toHaveText(words.oneNames);
        await expect(page.getByTestId(`${rootId}-skip`)).toHaveText(words.skip);
        expect(await noSideways()).toBe(true);

        mock.push({ draining: true, running: [{ agentId: "a_echo", name: "Echo" }, { agentId: "a_ada", name: "Ada" }] });
        await expect(banner).toContainText(words.two);
        await expect(page.getByTestId(`${rootId}-running`)).toHaveText(words.twoNames);
        expect(await noSideways()).toBe(true);
        await page.screenshot({ path: info.outputPath(`drain-banner-${lang}-${w}.png`) });

        // SSE: the drain ended (all turns finished): the banner goes.
        mock.push({ draining: false, running: [] });
        await expect(banner).toHaveCount(0);

        // SSE again, then Update now: POST /api/drain/skip with the CSRF token, and the banner goes.
        mock.push({ draining: true, running: [{ agentId: "a_echo", name: "Echo" }, { agentId: "a_ada", name: "Ada" }] });
        await expect(banner).toBeVisible();
        await expect(page.getByTestId(`${rootId}-skip`)).toHaveText(words.skip);
        await page.getByTestId(`${rootId}-skip`).click();
        await expect.poll(() => mock.seen.skips).toBe(1);
        await expect(banner).toHaveCount(0);
        expect(mock.seen.skipBody).toBe("{}");
        expect(mock.seen.skipCsrf).not.toBe("");

        // A phone with a conversation open hides the sidebar, so the banner must also fit in the main column.
        if (phone) {
          mock.set({ draining: true, running: [{ agentId: "a_echo", name: "Echo" }, { agentId: "a_ada", name: "Ada" }] });
          await page.goto("/c/dm-echo");
          const main = page.getByTestId("drain-banner");
          await expect(main).toBeVisible();
          await expect(main).toContainText(words.two);
          await expect(page.getByTestId("drain-banner-running")).toHaveText(words.twoNames);
          await expect(page.getByTestId("drain-banner-skip")).toHaveText(words.skip);
          expect(await noSideways()).toBe(true);
          await page.screenshot({ path: info.outputPath(`drain-banner-chat-${lang}-${w}.png`) });
          await page.getByTestId("drain-banner-skip").click();
          await expect.poll(() => mock.seen.skips).toBe(2);
          await expect(main).toHaveCount(0);
        }
        await expect.poll(() => mock.seen.events).toBe(4);
      } finally { await mock.close(); }
    });
  }
}

// 409 `not_draining` from POST /api/drain/skip means the drain ended before the click: no error, clear the banner and
// read GET /api/drain again (here served from the initial GET, with no SSE event needed).
// #280: the en 1280 case is covered by apps/web/test/drain.test.tsx "treats POST /api/drain/skip 409 not_draining as no drain…".
// [automapal-orcie-fe-4]
const CONFLICT_CASES = [
  [LANGS[1][0], 390, 844, LANGS[1][1]],
] as ReadonlyArray<readonly [string, number, number, (typeof LANGS)[number][1]]>;
for (const [lang, w, h, words] of CONFLICT_CASES) {
  test(`upgrade drain banner: 409 not_draining clears and rereads GET at ${w} (${lang})`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    if (lang !== "en") await page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, lang);
    const mock = await mockDrain(page, { draining: true, running: [{ agentId: "a_echo", name: "Echo" }, { agentId: "a_ada", name: "Ada" }] });
    const rootId = w <= 640 ? "drain-banner-phone" : "drain-banner";
    try {
      await page.goto("/");
      const banner = page.getByTestId(rootId);
      await expect(banner).toBeVisible();
      await expect(banner).toContainText(words.two);
      await expect(page.getByTestId(`${rootId}-running`)).toHaveText(words.twoNames);
      const gets = mock.seen.gets;
      mock.set({ draining: false, running: [] });
      mock.conflictOnce();
      await page.getByTestId(`${rootId}-skip`).click();
      await expect.poll(() => mock.seen.skips).toBe(1);
      await expect(banner).toHaveCount(0);
      await expect(page.getByTestId(`${rootId}-error`)).toHaveCount(0);
      await expect.poll(() => mock.seen.gets).toBeGreaterThan(gets);
    } finally { await mock.close(); }
  });
}
