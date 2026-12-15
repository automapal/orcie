import { expect, test } from "@playwright/test";
import { ownServer } from "./own-server";

// D117 on the page: on a server install (ORCIE_SERVER_MODE=1) Settings → Safety says host agents aren't available here, with
// no switch, and Hire offers no "Run on this Mac". At 390 (the narrow case; the line wraps).
const srv = ownServer("qa-d117-host-unavailable", { ORCIE_SERVER_MODE: "1", ORCIE_HR: "1" });
test.describe("host agents on a server install", () => {
  test.beforeAll(async () => { await srv.setup(); });
  test.afterAll(async () => { await srv.teardown(); });
  test("no switch, no Run on this Mac", async ({ page }) => {
    const { cookies } = await srv.owner();
    await page.context().addCookies(cookies);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${srv.base()}/settings/safety`);
    await expect(page.getByTestId("host-agents-unavailable")).toContainText("server install");
    await expect(page.getByTestId("host-agents-switch")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    await page.goto(`${srv.base()}/`);
    await page.getByTestId("hire-top").click();
    await expect(page.getByTestId("hire-form")).toBeVisible();
    await expect(page.getByTestId("hire-where")).toHaveCount(0);
    await expect(page.getByTestId("hire-where-host")).toHaveCount(0);
  });
});
