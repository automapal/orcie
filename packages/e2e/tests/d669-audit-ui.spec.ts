import { expect, test, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// #669 audit [automapal-orcie-fe-2]: one check per Done-when box. (a) At 1440 the expanded view fills the left side at full
// height; (b) the controls sit in a ~320px column on the right; (c) the resize handle still works; (d) 390 is unchanged
// (stacked, no resizer, no extra box); (e) screenshots. The browser sidecar needs Docker, so its routes are answered here.
const srv = ownServer("qa-d669-audit");
const T0 = "2026-12-05T10:00:00.000Z";

async function fakeBrowser(page: Page, agentId: string, shot: Buffer) {
  await page.route("**/api/session", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    await route.fulfill({ response: res, json: { ...body, features: { ...(body.features ?? {}), browser: true } } });
  });
  await page.route(`**/api/agents/${agentId}/browser`, (route) => route.fulfill({ json: { running: true, active: true, holder: "owner", since: T0, helpPending: false, session: 1, host: "login.example", title: "Sign in" } }));
  await page.route(`**/api/agents/${agentId}/browser/live`, (route) => route.abort());
  await page.route(`**/api/agents/${agentId}/browser/screenshot*`, (route) => route.fulfill({ contentType: "image/png", body: shot }));
  await page.route(`**/api/agents/${agentId}/browser/downloads*`, (route) => route.fulfill({ json: { files: [{ name: "invoice-2026-12.pdf", size: 48213, savedAt: T0 }], maxMb: 100 } }));
}

test.describe("#669 audit: expanded browser column", () => {
  test.describe.configure({ mode: "serial" });
  let shot: Buffer;
  test.beforeAll(async ({ browser }) => {
    await srv.setup();
    const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await p.setContent("<body style='font:24px sans-serif;display:grid;place-items:center;height:100vh;margin:0;background:#f4f6fb'><div style='padding:32px;background:#fff;border:1px solid #ccd;border-radius:12px'><h2>Sign in</h2><p>Email</p></div></body>");
    shot = await p.screenshot();
    await p.close();
  });
  test.afterAll(async () => { await srv.teardown(); });

  async function open(page: Page, width: number, height: number) {
    const { request, csrf, cookies } = await srv.owner();
    const a = await (await request.post("/api/agents", { data: { name: `A669${Math.random().toString(36).slice(2, 7)}`, providerId: "fake" }, headers: { [CSRF]: csrf } })).json();
    expect((await request.patch(`/api/agents/${a.id}`, { data: { web: true }, headers: { [CSRF]: csrf } })).status()).toBe(200);
    expect((await request.patch(`/api/agents/${a.id}`, { data: { browser: true }, headers: { [CSRF]: csrf } })).status()).toBe(200);
    await page.context().addCookies(cookies);
    await fakeBrowser(page, a.id, shot);
    await page.setViewportSize({ width, height });
    await page.goto(`${srv.base()}/c/${a.dmId}`);
    await page.getByTestId("browser-open").click();
    await expect(page.getByTestId("browser-release")).toBeVisible();
    return page.getByTestId("browser-panel");
  }

  test("(a)(b)(e) 1440: the picture fills the left at full height, the controls a 320px column on the right", async ({ page }) => {
    const panel = await open(page, 1440, 900);
    await page.getByTestId("browser-expand").click();
    await expect(panel).toHaveClass(/max/);
    await expect(page.getByTestId("browser-shot")).toBeVisible();
    const pb = (await panel.boundingBox())!;
    const head = (await panel.locator(".bp-head").boundingBox())!;
    const screen = (await panel.locator(".bp-screen").boundingBox())!;
    const side = (await page.getByTestId("browser-side").boundingBox())!;
    // (a) the panel fills the window (12px inset); the picture starts at its left edge, right under the top bar, and runs to the bottom.
    expect(pb.width).toBeGreaterThanOrEqual(1440 - 24 - 1);
    expect(pb.height).toBeGreaterThanOrEqual(900 - 24 - 1);
    expect(screen.x - pb.x, "picture at the panel's left").toBeLessThanOrEqual(2);
    expect(screen.y - (head.y + head.height), "picture right under the top bar").toBeLessThanOrEqual(2);
    // The left column runs to the bottom; the picture takes all of it but the one-line "live view off" note (live is aborted here).
    const main = (await panel.locator(".bp-main").boundingBox())!;
    const note = await page.getByTestId("browser-live-off").boundingBox();
    expect(pb.y + pb.height - (main.y + main.height), "left column runs to the bottom").toBeLessThanOrEqual(2);
    expect(main.height - screen.height - (note?.height ?? 0), "picture fills the column's height").toBeLessThanOrEqual(12);
    expect(screen.height, "full height, not a 16:9 strip").toBeGreaterThan(900 - 24 - head.height - 80);
    expect(screen.width + side.width, "picture takes all the width the column leaves").toBeGreaterThanOrEqual(pb.width - 4);
    // (b) a 320px column on the right edge, holding every takeover control.
    expect(Math.round(side.width)).toBe(320);
    expect(side.x).toBeGreaterThanOrEqual(screen.x + screen.width - 1);
    expect(Math.round(side.x + side.width)).toBeGreaterThanOrEqual(Math.round(pb.x + pb.width) - 2);
    for (const id of ["browser-type-text", "browser-type-enter", "browser-type-send", "browser-release-note", "browser-release", "downloads"]) {
      expect(await page.getByTestId("browser-side").getByTestId(id).count(), `${id} in the column`).toBe(1);
      const b = (await page.getByTestId(id).boundingBox())!;
      expect(b.x, id).toBeGreaterThanOrEqual(side.x - 1);
      expect(b.x + b.width, id).toBeLessThanOrEqual(side.x + side.width + 1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath("d669-expanded-1440.png") }); // (e)
  });

  test("(c) 1440: the resize handle still widens the floating view, and is back after Expand then Shrink", async ({ page }) => {
    const panel = await open(page, 1440, 900);
    await expect(panel).toHaveClass(/pip/);
    const handle = page.getByTestId("browser-resize");
    await expect(handle).toBeVisible();
    const drag = async (dx: number) => {
      const before = (await panel.boundingBox())!;
      const c = (await handle.boundingBox())!;
      await page.mouse.move(c.x + c.width / 2, c.y + c.height / 2);
      await page.mouse.down();
      await page.mouse.move(c.x + c.width / 2 + dx, c.y + c.height / 2, { steps: 5 });
      await page.mouse.up();
      return Math.round((await panel.boundingBox())!.width - before.width);
    };
    expect(await drag(-120)).toBe(120);
    await page.getByTestId("browser-expand").click();
    await expect(panel).toHaveClass(/max/);
    await expect(handle, "no resizer while expanded").toHaveCount(0);
    await page.getByTestId("browser-expand").click();
    await expect(panel).toHaveClass(/pip/);
    await expect(handle).toBeVisible();
    expect(await drag(-60)).toBe(60);
    await page.screenshot({ path: test.info().outputPath("d669-resized-1440.png") });
  });

  test("(d)(e) 390: unchanged, controls stacked under the picture, no resizer, no column box", async ({ page }) => {
    const panel = await open(page, 390, 844);
    await expect(page.getByTestId("browser-resize")).toHaveCount(0);
    await page.getByTestId("browser-expand").click();
    await expect(panel).toHaveClass(/max/);
    const screen = (await panel.locator(".bp-screen").boundingBox())!;
    const pb = (await panel.boundingBox())!;
    for (const cls of [".bp-body", ".bp-main", ".bp-side"]) expect(await panel.locator(cls).evaluate((e) => getComputedStyle(e).display), cls).toBe("contents");
    for (const id of ["browser-type-text", "browser-type-send", "browser-release-note", "browser-release"]) {
      const b = (await page.getByTestId(id).boundingBox())!;
      expect(b.y, `${id} under the picture`).toBeGreaterThanOrEqual(screen.y + screen.height - 1);
      expect(b.x, id).toBeGreaterThanOrEqual(pb.x - 1);
      expect(b.x + b.width, id).toBeLessThanOrEqual(pb.x + pb.width + 1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath("d669-expanded-390.png") });
  });
});
