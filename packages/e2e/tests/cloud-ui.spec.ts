import { expect, test } from "@playwright/test";
import { ownServer } from "./own-server";

// C0 on the page (Settings → Automapal cloud): the owner, with two-step passed, connects this Orcie. The test login runs the
// cloud in process and approves at once, so everything after the button is the real client: the approve link (https only),
// then the page following along until it says Connected.
const srv = ownServer("qa-cloud-ui");

test.describe("Settings: connect to the Automapal cloud", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeAll(async () => { await srv.setup(); });
  test.afterAll(async () => { await srv.teardown(); });

  for (const [width, height] of [[1280, 800], [390, 844]] as const) {
    test(`connect from Settings (${width})`, async ({ page }) => {
      const { cookies } = await srv.owner();
      await page.context().addCookies(cookies);
      await page.setViewportSize({ width, height });
      await page.goto(`${srv.base()}/settings`);
      const section = page.getByTestId("cloud-section");
      await expect(section).toBeVisible();
      if (await page.getByTestId("cloud-connect").count()) {
        await page.getByTestId("cloud-connect").click();
        const approve = page.getByTestId("cloud-approve");
        await expect(approve.or(page.getByTestId("cloud-connected"))).toBeVisible();
        if (await approve.count()) expect(await approve.getAttribute("href")).toMatch(/^https:\/\//);
      }
      await expect(page.getByTestId("cloud-connected")).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId("cloud-connected")).toContainText("Connected");
      await expect(page.getByTestId("cloud-error")).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: test.info().outputPath(`cloud-${width}.png`) });
    });
  }
});
