import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// a11y sweep [automapal-orcie-fe-3]: Ctrl+K's search field shows that it has focus (it had outline: none and nothing instead),
// in light and dark: its look while focused differs from its look unfocused.
for (const scheme of ["light", "dark"] as const) {
  test(`the Quick switch field shows focus (${scheme})`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/");
    await expect(page.locator("#root > *").first()).toBeVisible();
    await page.waitForLoadState("load");
    await page.waitForTimeout(800); // the shortcut is bound once the app has loaded its conversations
    await page.keyboard.press("Control+k");
    const field = page.getByTestId("quick-switch-input");
    await expect(field).toBeVisible();
    await expect(field).toBeFocused();
    const look = () => field.evaluate((el) => { const s = getComputedStyle(el); return [s.outlineStyle, s.outlineWidth, s.boxShadow, s.borderBottomColor].join(" | "); });
    const focused = await look();
    await page.locator(".qs").screenshot({ path: test.info().outputPath(`quick-switch-focus-${scheme}.png`) });
    await field.evaluate((el) => (el as HTMLInputElement).blur());
    expect(focused).not.toBe(await look());
  });
}
