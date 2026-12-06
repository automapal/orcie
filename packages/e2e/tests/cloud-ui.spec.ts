import { expect, test } from "@playwright/test";
import { ownServer } from "./own-server";
import { NAME_DOMAIN } from "@orcie/contract";

// C0 on the page (Settings → Automapal cloud): the owner, with two-step passed, connects this Orcie. The test login runs the
// cloud in process and approves at once, so everything after the button is the real client: the approve link (https only),
// then the page following along until it says Connected. C1: the name is asked for first, then the section moves on to it.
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
        // C1: Connect asks for the name first, and stays off until the name looks right.
        await expect(page.getByTestId("cloud-connect")).toBeDisabled();
        await page.getByTestId("cloud-connect-name").fill("QA-Cloud");
        await expect(page.getByTestId("cloud-connect-name")).toHaveValue("qa-cloud");
        await expect(page.getByTestId("cloud-connect-name-hint")).toContainText(`https://qa-cloud.${NAME_DOMAIN}`);
        await page.getByTestId("cloud-connect").click();
        const approve = page.getByTestId("cloud-approve");
        await expect(approve.or(page.getByTestId("cloud-connected"))).toBeVisible();
        if (await approve.count()) expect(await approve.getAttribute("href")).toMatch(/^https:\/\//);
      }
      await expect(page.getByTestId("cloud-connected")).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId("cloud-connected")).toContainText("Connected");
      await expect(page.getByTestId("cloud-error")).toHaveCount(0);
      // Once connected, the section goes on to the name: pick it, wait for its approve, or show the address.
      await expect(page.getByTestId("cloud-name-pick").or(page.getByTestId("cloud-name-waiting")).or(page.getByTestId("cloud-address-block"))).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: test.info().outputPath(`cloud-${width}.png`) });
    });
  }
});
