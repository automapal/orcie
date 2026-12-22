import { expect, test, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// #669 (owner #749): with the browser expanded on a wide screen, the takeover controls (type field, Press Enter / Type, the
// note, Hand back, Downloads) sit in a ~320px column right of the picture; at 390 they stay stacked under it. The browser
// sidecar needs Docker, so its routes are answered here by the page's network layer: this spec is about the layout.
const srv = ownServer("qa-browser-column");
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

test.describe("browser takeover column", () => {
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

  for (const locale of ["en", "zh-CN"] as const) {
    for (const [width, height] of [[1280, 800], [1024, 700], [390, 844]] as const) {
      test(`expanded: controls ${width >= 900 ? "in a right column" : "stacked"} (${locale}, ${width})`, async ({ page }) => {
        const { request, csrf, cookies } = await srv.owner();
        const a = await (await request.post("/api/agents", { data: { name: `Col${Math.random().toString(36).slice(2, 7)}`, providerId: "fake" }, headers: { [CSRF]: csrf } })).json();
        expect((await request.patch(`/api/agents/${a.id}`, { data: { web: true }, headers: { [CSRF]: csrf } })).status()).toBe(200);
        expect((await request.patch(`/api/agents/${a.id}`, { data: { browser: true }, headers: { [CSRF]: csrf } })).status()).toBe(200);
        await page.context().addCookies(cookies);
        await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), locale);
        await fakeBrowser(page, a.id, shot);
        await page.setViewportSize({ width, height });
        await page.goto(`${srv.base()}/c/${a.dmId}`);
        await page.getByTestId("browser-open").click();
        const panel = page.getByTestId("browser-panel");
        await expect(page.getByTestId("browser-release")).toBeVisible();
        const expand = page.getByTestId("browser-head").locator("button[aria-pressed]");
        await expand.click();
        await expect(panel).toHaveClass(/max/);
        await expect(page.getByTestId("browser-shot")).toBeVisible();
        await expect(page.getByTestId("downloads")).toBeVisible();
        expect(await page.getByTestId("browser-side").getByTestId("downloads").count()).toBe(1);

        const pb = (await panel.boundingBox())!;
        const screen = (await page.locator(".bp-screen").boundingBox())!;
        const eb = (await expand.boundingBox())!;
        expect(eb.x + eb.width, "Expand stays inside the panel").toBeLessThanOrEqual(pb.x + pb.width);
        const ids = ["browser-type-text", "browser-type-send", "browser-release-note", "browser-release"];
        if (width >= 900) {
          const side = (await page.getByTestId("browser-side").boundingBox())!;
          for (const id of ids) {
            const b = (await page.getByTestId(id).boundingBox())!;
            expect(b.x, `${id} in the column`).toBeGreaterThanOrEqual(side.x - 1);
            expect(b.x + b.width, `${id} in the column`).toBeLessThanOrEqual(side.x + side.width + 1);
          }
          expect(Math.round(side.width)).toBe(320);
          expect(side.x, "right of the picture").toBeGreaterThanOrEqual(screen.x + screen.width - 1);
          expect(Math.round(side.x + side.width), "at the panel's right edge").toBeGreaterThanOrEqual(Math.round(pb.x + pb.width) - 2);
          expect(screen.width, "the picture keeps the rest").toBeGreaterThan(pb.width - 340);
        } else {
          // Narrow: the column wrapper adds no box (display: contents); the controls sit under the picture, inside the panel.
          for (const id of ids) {
            const b = (await page.getByTestId(id).boundingBox())!;
            expect(b.y, `${id} under the picture`).toBeGreaterThanOrEqual(screen.y + screen.height - 1);
            expect(b.x, `${id} inside the panel`).toBeGreaterThanOrEqual(pb.x - 1);
            expect(b.x + b.width, `${id} inside the panel`).toBeLessThanOrEqual(pb.x + pb.width + 1);
          }
        }
        // Every field keeps a usable height (a flex-basis on the note's input once squashed it to a sliver in the column).
        for (const id of ["browser-type-text", "browser-release-note"]) expect((await page.getByTestId(id).boundingBox())!.height, id).toBeGreaterThanOrEqual(30);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow, "no sideways scroll").toBeLessThanOrEqual(0);
        await page.screenshot({ path: test.info().outputPath(`column-${locale}-${width}.png`) });
      });
    }
  }
});
