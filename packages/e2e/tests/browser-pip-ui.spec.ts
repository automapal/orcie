import { expect, test, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// The owner's choice: the agent's browser is a floating picture-in-picture view, at the bottom right above the message box,
// that can be dragged anywhere on screen and never covers the message box at first. The browser sidecar needs Docker, so the
// browser routes are answered here by the page's own network layer: this spec is about the layout, not the browser.
const srv = ownServer("qa-browser-pip");
const T0 = "2026-12-05T10:00:00.000Z";

async function fakeBrowser(page: Page, agentId: string, shot: Buffer) {
  await page.route("**/api/session", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    await route.fulfill({ response: res, json: { ...body, features: { ...(body.features ?? {}), browser: true } } });
  });
  await page.route(`**/api/agents/${agentId}/browser`, (route) => route.fulfill({ json: { running: true, active: true, holder: "agent", since: T0, helpPending: false, session: 1, host: "login.example", title: "Sign in" } }));
  await page.route(`**/api/agents/${agentId}/browser/live`, (route) => route.abort());
  await page.route(`**/api/agents/${agentId}/browser/screenshot*`, (route) => route.fulfill({ contentType: "image/png", body: shot }));
}

test.describe("browser picture in picture", () => {
  test.describe.configure({ mode: "serial" });
  let shot: Buffer;
  test.beforeAll(async ({ browser }) => {
    await srv.setup();
    const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await p.setContent("<body style='font:24px sans-serif;display:grid;place-items:center;height:100vh;margin:0;background:#f4f6fb'><div style='padding:32px;background:#fff;border:1px solid #ccd;border-radius:12px'><h2>Sign in</h2><p>Email</p><div style='border:1px solid #99a;height:40px;width:360px'></div></div></body>");
    shot = await p.screenshot();
    await p.close();
  });
  test.afterAll(async () => { await srv.teardown(); });

  for (const [width, height] of [[1280, 800], [390, 844]] as const) {
    test(`floats bottom right above the message box, and drags (${width})`, async ({ page }) => {
      const { request, csrf, cookies } = await srv.owner();
      const a = await (await request.post("/api/agents", { data: { name: `Pip${Math.random().toString(36).slice(2, 7)}`, providerId: "fake" }, headers: { [CSRF]: csrf } })).json();
      expect((await request.patch(`/api/agents/${a.id}`, { data: { web: true }, headers: { [CSRF]: csrf } })).status()).toBe(200);
      expect((await request.patch(`/api/agents/${a.id}`, { data: { browser: true }, headers: { [CSRF]: csrf } })).status()).toBe(200);
      await page.context().addCookies(cookies);
      await fakeBrowser(page, a.id, shot);
      await page.setViewportSize({ width, height });
      await page.goto(`${srv.base()}/c/${a.dmId}`);
      await page.getByTestId("browser-open").click();
      const panel = page.getByTestId("browser-panel");
      await expect(panel).toBeVisible();
      await expect(panel).toHaveClass(/pip/);
      await expect(page.getByTestId("browser-shot")).toBeVisible();

      const box = (await panel.boundingBox())!;
      const mbox = (await page.locator("form.mbox").boundingBox())!;
      const chat = (await page.locator("main.chat").boundingBox())!;
      expect(box.y + box.height, "above the message box").toBeLessThanOrEqual(mbox.y);
      expect(chat.x + chat.width - (box.x + box.width), "at the right of the conversation").toBeGreaterThanOrEqual(7);
      expect(chat.x + chat.width - (box.x + box.width)).toBeLessThanOrEqual(24);
      expect(box.width, "small, not the full width").toBeLessThanOrEqual(Math.min(400, width - 16));
      await page.screenshot({ path: test.info().outputPath(`pip-${width}.png`) });

      // Drag by the top bar: the view follows, and stays on screen when pushed past an edge.
      const hb = (await page.getByTestId("browser-move").boundingBox())!; // the grip in the top bar
      await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
      await page.mouse.down();
      await page.mouse.move(hb.x + hb.width / 2 - 40, hb.y + hb.height / 2 - 120, { steps: 5 });
      await page.mouse.up();
      const moved = (await panel.boundingBox())!;
      expect(Math.round(box.x - moved.x)).toBe(40);
      expect(Math.round(box.y - moved.y)).toBe(120);
      const grip = (await page.getByTestId("browser-move").boundingBox())!;
      await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
      await page.mouse.down();
      await page.mouse.move(-500, -500, { steps: 5 });
      await page.mouse.up();
      const pinned = (await panel.boundingBox())!;
      expect([Math.round(pinned.x), Math.round(pinned.y)]).toEqual([8, 8]);
      // The rest of the top bar drags too, but not its buttons.
      const holder = (await page.getByTestId("browser-holder").boundingBox())!;
      await page.mouse.move(holder.x + 10, holder.y + holder.height / 2);
      await page.mouse.down();
      await page.mouse.move(holder.x + 30, holder.y + holder.height / 2 + 50, { steps: 3 });
      await page.mouse.up();
      expect([Math.round((await panel.boundingBox())!.x), Math.round((await panel.boundingBox())!.y)]).toEqual([28, 58]);

      // Expand fills the window; shrinking puts it back where it was.
      await page.getByRole("button", { name: "Expand the browser view" }).click();
      await expect(panel).toHaveClass(/max/);
      await page.getByRole("button", { name: "Shrink the browser view" }).click();
      expect(Math.round((await panel.boundingBox())!.y)).toBe(58);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

      if (width >= 1280) {
        // Desktop: the top-left corner resizes it (drag left to widen), and the picture keeps its shape.
        const before = (await panel.boundingBox())!;
        const corner = (await page.getByTestId("browser-resize").boundingBox())!;
        await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
        await page.mouse.down();
        await page.mouse.move(corner.x + corner.width / 2 - 120, corner.y + corner.height / 2, { steps: 5 });
        await page.mouse.up();
        const after = (await panel.boundingBox())!;
        expect(Math.round(after.width - before.width)).toBe(120);
        expect(after.height).toBeGreaterThan(before.height);
        // A reload puts it back at the same place and size.
        await page.reload();
        await page.getByTestId("browser-open").click();
        await expect(panel).toBeVisible();
        const back = (await panel.boundingBox())!;
        expect([Math.round(back.x), Math.round(back.width)]).toEqual([Math.round(after.x), Math.round(after.width)]);
        await page.screenshot({ path: test.info().outputPath("pip-resized-1280.png") });
      } else {
        await expect(page.getByTestId("browser-resize")).toHaveCount(0); // a phone keeps its fixed size
      }
    });
  }
});
