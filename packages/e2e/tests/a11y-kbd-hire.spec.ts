import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #463: Enter on Hire puts focus in the form's name field. It stayed on the button, so by keyboard the name was 32 Tabs
// away at 1280 (past the whole sidebar and HR's chat) and 9 at 390. Author: automapal-orcie-fe-3.
for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`Enter on Hire lands in the name field at ${w}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    await page.goto("/");
    const hire = page.getByTestId("hire-top");
    await expect(hire).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(hire).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("hire-form")).toBeVisible();
    await expect(page.getByTestId("hire-name")).toBeFocused();
  });
}
