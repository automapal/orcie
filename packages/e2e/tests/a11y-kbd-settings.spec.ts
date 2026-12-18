import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #463: Enter on the sidebar's Settings moves focus to the Settings title, so the next Tab is inside the page. Focus stayed
// on the sidebar row: by keyboard the language was 22 Tabs away at 1280. Author: automapal-orcie-fe-3.
for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`Enter on Settings moves focus into the page at ${w}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    await page.goto("/");
    const row = page.getByTestId("open-settings");
    await expect(row).toBeVisible();
    for (let i = 0; i < 40 && !(await row.evaluate((e) => e === document.activeElement)); i++) await page.keyboard.press("Tab");
    await expect(row).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("settings-title")).toBeFocused();
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => !!document.activeElement?.closest("[data-testid=settings-page]")), "the next Tab is in Settings").toBe(true);
  });
}
