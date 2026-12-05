import { expect, test } from "@playwright/test";
import { ownServer } from "./own-server";

// Commander's #75 findings on a phone, where Home is the sidebar itself: a "Get started (n/m)" row opens the checklist and
// Back returns to the sidebar; every step has a button; "+ Add an external agent" reads as an action.
const srv = ownServer("qa-gs-phone");

test.describe("Get started on a phone (#75 findings)", () => {
  test.beforeAll(async () => { await srv.setup(); });
  test.afterAll(async () => { await srv.teardown(); });

  test("the sidebar's Get started row opens the checklist, and Back returns", async ({ page }) => {
    const { cookies } = await srv.owner();
    await page.context().addCookies(cookies);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${srv.base()}/`);
    await expect(page.getByTestId("open-home")).toBeHidden();
    const row = page.getByTestId("gs-phone");
    await expect(row).toBeVisible();
    await expect(row).toHaveText(/Get started \(\d\/\d\)/);
    await row.click();
    await expect(page.getByTestId("get-started")).toBeVisible();
    for (const step of await page.getByTestId("gs-step").all()) {
      if ((await step.getAttribute("data-done")) === "false") await expect(step.getByRole("button")).toHaveCount(1);
    }
    await page.screenshot({ path: test.info().outputPath("gs-phone-open.png") });
    await page.getByTestId("back").click();
    await expect(page.getByTestId("get-started")).toBeHidden();
    await expect(row).toBeVisible();
    const ext = page.getByTestId("external-add");
    if (await ext.count()) {
      const look = await ext.evaluate((e) => ({ opacity: getComputedStyle(e).opacity, h: e.getBoundingClientRect().height }));
      expect(look.opacity).toBe("1");
      expect(look.h).toBeGreaterThanOrEqual(44);
    }
    await page.screenshot({ path: test.info().outputPath("gs-phone-sidebar.png"), fullPage: true });
  });

  test("at 1280 the row isn't there: Home has the checklist", async ({ page }) => {
    const { cookies } = await srv.owner();
    await page.context().addCookies(cookies);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${srv.base()}/`);
    await expect(page.getByTestId("get-started")).toBeVisible();
    await expect(page.getByTestId("gs-phone")).toBeHidden();
  });
});
