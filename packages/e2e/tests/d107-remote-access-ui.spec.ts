import { expect, test, type Page } from "@playwright/test";
import { ownServer } from "./own-server";

// D107 web part (Author: automapal-frontend-dev): Settings → Remote access at 1280 and 390, read-only. The real server here has no
// Tailscale address (test login refuses one), so "off" is the real answer; the on states come from a mocked
// /api/remote-access/tailscale. At 390 nothing is cut off, the address wraps, and the link is a 44 px target.
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const NAME = "studio-mac.tail1234.ts.net";
const srv = ownServer("qa-d107-ra");
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });

for (const w of [1280, 390]) {
  test(`Settings → Remote access at ${w}`, async ({ page }) => {
    const { cookies, request } = await srv.owner();
    expect(await (await request.get("/api/remote-access/tailscale")).json()).toEqual({ on: false });
    await page.context().addCookies(cookies);
    await page.setViewportSize({ width: w, height: w === 390 ? 844 : 800 });

    await page.goto(`${srv.base()}/settings`);
    let sec = page.getByTestId("remote-access");
    await expect(sec.getByRole("heading", { name: "Remote access" })).toBeVisible();
    await expect(sec.getByTestId("remote-access-off")).toBeVisible();
    await expect(sec.getByTestId("remote-access-cmd")).toHaveText("orcie public tailscale on");
    await sec.screenshot({ path: test.info().outputPath(`remote-off-${w}.png`) });

    for (const serve of ["ours", "none", "unknown"] as const) {
      await page.unroute("**/api/remote-access/tailscale");
      await page.route("**/api/remote-access/tailscale", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ on: true, name: NAME, port: 8091, serve }) }));
      await page.reload();
      sec = page.getByTestId("remote-access");
      await expect(sec.getByTestId("remote-access-serve")).toHaveAttribute("data-serve", serve);
      const a = sec.getByTestId("remote-access-name");
      await expect(a).toHaveText(`https://${NAME}`);
      await expect(a).toHaveAttribute("href", `https://${NAME}`);
      await expect(sec.getByTestId("remote-access-port")).toHaveText("127.0.0.1:8091");
      if (serve === "ours") await expect(sec.getByTestId("remote-access-cmd")).toHaveCount(0);
      else await expect(sec.getByTestId("remote-access-cmd")).toHaveText(serve === "none" ? "orcie public tailscale on" : "orcie public tailscale status");
      if (w === 390) {
        expect((await a.boundingBox())!.height, "link target").toBeGreaterThanOrEqual(44);
        for (const id of ["remote-access-name", "remote-access-cmd", "remote-access-link-cmd"]) {
          const l = sec.getByTestId(id);
          if (await l.count() === 0) continue;
          const b = (await l.boundingBox())!;
          expect(b.x + b.width, id).toBeLessThanOrEqual(390);
        }
      }
      expect(await noOverflow(page)).toBe(0);
      await sec.screenshot({ path: test.info().outputPath(`remote-${serve}-${w}.png`) });
    }
  });
}
