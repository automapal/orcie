import { expect, test, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// #669 (owner) [automapal-orcie-fe-2]: on a wide view the takeover controls (type field, Type, the note, Hand back, Downloads)
// sit in a column on the right, so the picture can grow; at 390 px, and in the default 380 px floating view, they stay below
// the picture as before. The browser sidecar needs Docker, so the browser routes are answered by the page's own network layer
// (as in p568-downloads-ui), with the owner holding control.
const srv = ownServer("qa-takeover-column");
const T0 = "2026-12-05T10:00:00.000Z";

async function fake(page: Page, agentId: string) {
  await page.route("**/api/session", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    await route.fulfill({ response: res, json: { ...body, features: { ...(body.features ?? {}), browser: true } } });
  });
  await page.route("**/api/agents", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    const body = (await res.json()) as { agents: Array<{ id: string }> };
    await route.fulfill({ response: res, json: { ...body, agents: body.agents.map((a) => (a.id === agentId ? { ...a, browserStatus: "running" } : a)) } });
  });
  await page.route(`**/api/agents/${agentId}/browser`, (route) => route.fulfill({ json: { agentId, running: true, active: true, holder: "owner", since: T0, helpPending: false, session: 1, host: "files.example", title: "Files" } }));
  await page.route(`**/api/agents/${agentId}/browser/live`, (route) => route.abort());
  await page.route(`**/api/agents/${agentId}/browser/screenshot*`, (route) => route.fulfill({ status: 404, body: "" }));
  await page.route(`**/api/agents/${agentId}/browser/downloads`, (route) => route.fulfill({ json: { files: [{ name: "report.pdf", size: 2_621_440, savedAt: T0 }], maxMb: 100 } }));
}

type Box = { x: number; y: number; width: number; height: number };
async function box(page: Page, id: string): Promise<Box> {
  const b = await page.getByTestId(id).boundingBox();
  expect(b, `${id} is shown`).not.toBeNull();
  return b!;
}
async function screen(page: Page): Promise<Box> {
  const b = await page.getByTestId("browser-panel").locator(".bp-screen").boundingBox();
  expect(b).not.toBeNull();
  return b!;
}
/** The controls are to the right of the picture, top aligned with it, and the picture is taller than with the controls below. */
async function expectColumn(page: Page) {
  const s = await screen(page), side = await box(page, "browser-side"), panel = await box(page, "browser-panel");
  expect(side.x).toBeGreaterThanOrEqual(s.x + s.width - 1);
  expect(Math.abs(side.y - s.y)).toBeLessThan(2);
  expect(side.x + side.width).toBeLessThanOrEqual(panel.x + panel.width + 1);
  for (const id of ["browser-type-text", "browser-type-send", "browser-release-note", "browser-release", "downloads"]) {
    const b = await box(page, id);
    expect(b.x, `${id} is in the column`).toBeGreaterThanOrEqual(side.x - 1);
  }
}
/** As before #669: the controls under the picture, full width. */
async function expectStacked(page: Page) {
  const s = await screen(page), c = await box(page, "browser-type"), panel = await box(page, "browser-panel");
  expect(c.y).toBeGreaterThanOrEqual(s.y + s.height - 1);
  expect(c.width).toBeGreaterThan(panel.width - 40);
  expect((await box(page, "browser-release")).y).toBeGreaterThan(c.y);
}

test.describe("takeover controls column (#669)", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeAll(async () => { await srv.setup(); });
  test.afterAll(async () => { await srv.teardown(); });

  for (const [width, height] of [[1280, 800], [390, 844]] as const) {
    test(`floating and expanded views (${width})`, async ({ page }) => {
      const { request, csrf, cookies } = await srv.owner();
      const a = await (await request.post("/api/agents", { data: { name: `Col${Math.random().toString(36).slice(2, 7)}`, providerId: "fake" }, headers: { [CSRF]: csrf } })).json();
      for (const k of ["web", "browser"]) expect((await request.patch(`/api/agents/${a.id}`, { data: { [k]: true }, headers: { [CSRF]: csrf } })).status()).toBe(200);
      await page.context().addCookies(cookies);
      await page.addInitScript(() => { try { localStorage.removeItem("orcie.browserPip"); } catch { /* none */ } });
      await fake(page, a.id);
      await page.setViewportSize({ width, height });
      await page.goto(`${srv.base()}/c/${a.dmId}`);
      if (!(await page.getByTestId("browser-panel").isVisible())) await page.getByTestId("browser-open").click();
      await expect(page.getByTestId("browser-release")).toBeVisible();
      await expect(page.getByTestId("downloads")).toBeVisible();
      const noScroll = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

      // The floating view at its first size is narrow: unchanged.
      await expectStacked(page);
      expect(await noScroll()).toBe(true);
      await page.screenshot({ path: test.info().outputPath(`pip-${width}.png`) });

      // Expanded: a column on a desktop, stacked on a phone.
      await page.getByRole("button", { name: "Expand the browser view" }).click();
      await expect(page.getByTestId("downloads-cap")).toBeVisible();
      if (width > 640) {
        await expectColumn(page);
        // The picture takes the panel's height, less the header and the picture's own one-line note (the live view is off in
        // this test, so the screenshot note shows): none of the controls is stacked under it.
        const s = await screen(page), panel = await box(page, "browser-panel"), head = await box(page, "browser-head"), note = await box(page, "browser-live-off");
        expect(Math.abs(note.y - (s.y + s.height))).toBeLessThan(2);
        expect(note.y + note.height).toBeGreaterThan(panel.y + panel.height - 3);
        expect(s.height).toBeGreaterThan(panel.height - head.height - note.height - 4);
        // Every control is inside the window.
        for (const id of ["browser-type-send", "browser-release", "downloads-cap-save"]) {
          const b = await box(page, id);
          expect(b.y + b.height, `${id} fits`).toBeLessThanOrEqual(height);
        }
      } else {
        await expectStacked(page);
      }
      expect(await noScroll()).toBe(true);
      await page.screenshot({ path: test.info().outputPath(`expanded-${width}.png`) });

      // Typing and handing back still work from the column.
      await page.getByTestId("browser-type-text").fill("hello");
      await expect(page.getByTestId("browser-type-send")).toBeEnabled();
      await page.getByRole("button", { name: "Shrink the browser view" }).click();

      if (width > 640) {
        // A floating view widened past 640 px gets the column too; its picture keeps 16:10 of its own column.
        const resize = page.getByTestId("browser-resize");
        await resize.focus();
        for (let i = 0; i < 9; i++) await resize.press("ArrowLeft");
        await expect.poll(async () => (await box(page, "browser-panel")).width).toBeGreaterThanOrEqual(700);
        await expectColumn(page);
        const s = await screen(page);
        expect(Math.abs(s.width / s.height - 1.6)).toBeLessThan(0.05);
        const panel = await box(page, "browser-panel");
        expect(panel.y).toBeGreaterThanOrEqual(0);
        expect(await noScroll()).toBe(true);
        await page.screenshot({ path: test.info().outputPath(`pip-wide-${width}.png`) });
      }
    });
  }
});
