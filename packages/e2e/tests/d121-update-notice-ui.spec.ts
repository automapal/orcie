import { expect, test, type Page } from "@playwright/test";
import { ownServer } from "./own-server";

// D121 web part (Author: automapal-frontend-dev): the owner's update notice in Settings → About and on Needs you, at 1280 and 390.
// A source checkout isn't an npm or brew install, so the real server answers "not checked" and no notice shows; the available
// state comes from a mocked /api/update. Members get 404 from the route (server unit test d121-update-route).
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const srv = ownServer("fe-d121-update");
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });

for (const w of [1280, 390]) {
  test(`update notice at ${w}`, async ({ page }) => {
    const { cookies, request } = await srv.owner();
    expect(await (await request.get("/api/update")).json()).toMatchObject({ checked: false, available: false });
    await page.context().addCookies(cookies);
    await page.setViewportSize({ width: w, height: w === 390 ? 844 : 800 });

    await page.goto(`${srv.base()}/settings/system`);
    await expect(page.getByTestId("settings-version")).toBeVisible();
    await expect(page.getByTestId("settings-update")).toHaveCount(0);

    await page.route("**/api/update", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ checked: true, current: "0.1.45", latest: "0.1.46", available: true, command: "orcie update", checkedAt: "2026-12-15T10:00:00.000Z" }) }));
    for (const [path, id] of [["/settings/system", "settings-update"], ["/needs", "update-notice"]] as const) {
      await page.goto(`${srv.base()}${path}`);
      const n = page.getByTestId(id);
      await expect(n).toHaveText("Orcie 0.1.46 is available. To update, run orcie update on the computer Orcie runs on.");
      await expect(page.getByTestId(`${id}-command`)).toHaveText("orcie update");
      const b = (await n.boundingBox())!;
      expect(b.x + b.width, id).toBeLessThanOrEqual(w);
      expect(await noOverflow(page)).toBe(0);
      await n.scrollIntoViewIfNeeded();
      await page.screenshot({ path: test.info().outputPath(`${id}-${w}.png`) });
    }
  });
}
