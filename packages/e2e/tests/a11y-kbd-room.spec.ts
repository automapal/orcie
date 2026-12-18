import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #463: Enter on the Rooms "+" puts focus in the new room's name field. It stayed on the "+", so by keyboard the name was
// 10 Tabs away at 1280 (past the rest of the sidebar). Author: automapal-orcie-fe-3.
for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`Enter on Create a room lands in the name field at ${w}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    await page.goto("/");
    const plus = page.getByTestId("new-room");
    await expect(plus).toBeVisible();
    for (let i = 0; i < 40 && !(await plus.evaluate((e) => e === document.activeElement)); i++) await page.keyboard.press("Tab");
    await expect(plus).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("room-title")).toBeFocused();
  });
}
