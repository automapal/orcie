import { expect, test, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// D133 (owner-reported, 0.1.92; Author: automapal-frontend-dev): the floating browser view got stuck where it couldn't be dragged.
// The browser routes are answered by the page's own network layer (the sidecar needs Docker): this spec is about placement.
// (1) A spot saved in a bigger window opens inside this one. (2) Taking control grows the view upwards; its header stays on
// screen and still drags while the owner holds control. (3) Reset position puts it back at the bottom right. At 1280 and 390.
const srv = ownServer("fe-d133-pip");
const T0 = "2026-12-16T10:00:00.000Z";
const view = (holder: "agent" | "owner") => ({ running: true, active: true, holder, since: T0, helpPending: false, session: 1, host: "login.example", title: "Sign in" });

async function fakeBrowser(page: Page, agentId: string, shot: Buffer) {
  await page.route("**/api/session", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    await route.fulfill({ response: res, json: { ...body, features: { ...(body.features ?? {}), browser: true } } });
  });
  await page.route(`**/api/agents/${agentId}/browser`, (route) => route.fulfill({ json: view("agent") }));
  await page.route(`**/api/agents/${agentId}/browser/take`, (route) => route.fulfill({ json: view("owner") }));
  await page.route(`**/api/agents/${agentId}/browser/live`, (route) => route.abort());
  await page.route(`**/api/agents/${agentId}/browser/screenshot*`, (route) => route.fulfill({ contentType: "image/png", body: shot }));
}
// Retried for a few seconds: the view is placed again when its size changes (the picture loading, taking control), and that
// lands a frame after the change, so a box read at once can still be the old place (e2e full run on e14cbd8: top -62 at 390).
// A view that never gets back inside the window still fails.
const inWindow = async (page: Page, testId: string) => {
  let b = { x: 0, y: 0, width: 0, height: 0 };
  await expect(async () => {
    b = (await page.getByTestId(testId).boundingBox())!;
    const vp = page.viewportSize()!;
    expect(b.y, `${testId} top`).toBeGreaterThanOrEqual(0);
    expect(b.x, `${testId} left`).toBeGreaterThanOrEqual(0);
    expect(b.y + b.height, `${testId} bottom`).toBeLessThanOrEqual(vp.height);
    expect(b.x + b.width, `${testId} right`).toBeLessThanOrEqual(vp.width);
  }).toPass({ timeout: 5_000 });
  return b;
};

test.describe("D133: the floating browser view never gets stuck", () => {
  test.describe.configure({ mode: "serial" });
  let shot: Buffer;
  test.beforeAll(async ({ browser }) => {
    await srv.setup();
    const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await p.setContent("<body style='font:24px sans-serif;display:grid;place-items:center;height:100vh;margin:0;background:#f4f6fb'><div style='padding:32px;background:#fff;border:1px solid #ccd;border-radius:12px'><h2>Sign in</h2></div></body>");
    shot = await p.screenshot();
    await p.close();
  });
  test.afterAll(async () => { await srv.teardown(); });

  // A small desktop window and a phone, each with a spot saved in a much bigger window.
  for (const [width, height] of [[1280, 560], [390, 664]] as const) {
    test(`a stale saved spot, taking control, dragging and Reset position (${width}x${height})`, async ({ page }) => {
      const { request, csrf, cookies } = await srv.owner();
      const a = await (await request.post("/api/agents", { data: { name: `Pip${Math.random().toString(36).slice(2, 7)}`, providerId: "fake" }, headers: { [CSRF]: csrf } })).json();
      for (const data of [{ web: true }, { browser: true }]) expect((await request.patch(`/api/agents/${a.id}`, { data, headers: { [CSRF]: csrf } })).status()).toBe(200);
      await page.context().addCookies(cookies);
      await fakeBrowser(page, a.id, shot);
      // Saved on a big screen: far from the right edge, high up, and wide.
      await page.addInitScript(() => { try { localStorage.setItem("orcie.browserPip", JSON.stringify({ right: 2400, bottom: 1300, width: 960 })); } catch { /* */ } });
      await page.setViewportSize({ width, height });
      await page.goto(`${srv.base()}/c/${a.dmId}`);
      await page.getByTestId("browser-open").click();
      await expect(page.getByTestId("browser-shot")).toBeVisible();

      // (1) It opens inside this window, header and all.
      await inWindow(page, "browser-panel");
      await inWindow(page, "browser-head");

      // (2) Push it to the top, then take control: the view grows, and its header stays on screen.
      const grip = async () => (await page.getByTestId("browser-move").boundingBox())!;
      let g = await grip();
      await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
      await page.mouse.down();
      await page.mouse.move(g.x + g.width / 2, 2, { steps: 6 });
      await page.mouse.up();
      await page.getByTestId("browser-take").click();
      await expect(page.getByTestId("browser-panel")).toHaveClass(/owner/);
      await expect.poll(async () => (await page.getByTestId("browser-head").boundingBox())!.y).toBeGreaterThanOrEqual(0);
      const head = await inWindow(page, "browser-head");
      await inWindow(page, "browser-release"); // the whole panel fits: Hand back is reachable, not cut off below the window
      expect(await page.getByTestId("browser-panel").evaluate((e) => e.scrollHeight - e.clientHeight), "nothing hidden inside the view").toBeLessThanOrEqual(1);

      // Still draggable by its header while the owner holds control.
      const before = (await page.getByTestId("browser-panel").boundingBox())!;
      g = await grip();
      await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
      await page.mouse.down();
      // Towards the top right: at its tallest it already sits at the bottom edge, and at its widest at the left one.
      await page.mouse.move(g.x + g.width / 2 + 60, g.y + g.height / 2 - 40, { steps: 6 });
      await page.mouse.up();
      const after = (await page.getByTestId("browser-panel").boundingBox())!;
      expect(Math.abs(after.x - before.x) + Math.abs(after.y - before.y), "it moved").toBeGreaterThan(20);
      await inWindow(page, "browser-head");
      await inWindow(page, "browser-release");
      // Clickable, not just inside the window: a trial click checks it is visible, enabled and not covered (commander on d6eafb9f).
      await expect(page.getByTestId("browser-release")).toBeVisible();
      await page.getByTestId("browser-release").click({ trial: true, timeout: 2000 });
      expect(head.height).toBeGreaterThan(0);
      await page.screenshot({ path: test.info().outputPath(`d133-pip-owner-${width}.png`) });

      // (3) Reset position: back at the bottom right of the conversation, and the saved spot is the new one.
      await inWindow(page, "browser-reset-spot");
      await page.getByTestId("browser-reset-spot").click();
      const reset = (await page.getByTestId("browser-panel").boundingBox())!;
      const chat = (await page.locator("main.chat").boundingBox())!;
      expect(chat.x + chat.width - (reset.x + reset.width), "at the right of the conversation").toBeLessThanOrEqual(24);
      await inWindow(page, "browser-head");
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("orcie.browserPip") ?? "null") as { right: number; bottom: number } | null);
      expect(saved!.right).toBeLessThan(width);
      if (width < 700) { // the phone touch target (QA on 732aed63)
        const b = (await page.getByTestId("browser-reset-spot").boundingBox())!;
        expect(Math.min(b.width, b.height), "Reset position is a 44 px target on a phone").toBeGreaterThanOrEqual(44);
      }
      await page.screenshot({ path: test.info().outputPath(`d133-pip-reset-${width}.png`) });
    });
  }
});
