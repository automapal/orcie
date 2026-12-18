import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// Desktop sweep: an empty Audit log shows only "Nothing recorded here yet." Before the fix the empty list's border drew a thin
// empty strip under that note, at 1280 and 1440, light and dark. Author: automapal-orcie-fe-2.
for (const width of [1280, 1440]) for (const scheme of ["light", "dark"] as const) {
  test(`an empty Audit log has no empty list box at ${width} (${scheme})`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: scheme });
    await page.route("**/api/audit**", (r) => r.fulfill({ json: { entries: [] } }));
    await page.goto("/audit");
    await expect(page.getByTestId("audit-empty")).toBeVisible();
    await expect(page.locator(".audit-list")).toBeHidden();
    await page.screenshot({ path: test.info().outputPath(`audit-empty-${width}-${scheme}.png`), fullPage: true });
  });
}
