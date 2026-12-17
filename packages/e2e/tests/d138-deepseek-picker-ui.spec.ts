import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// D138: Settings → AI providers lists DeepSeek and says how to add the user's own key (the CLI; the web has no key field, as for
// OpenRouter). The e2e server runs the test provider only, so the provider list is answered here in the server's own shape.
// Checks the row and hint at 1280 and 390: visible, nothing cut off, no input for a key, no horizontal overflow.
// Author: automapal-orcie-frontend-2.
for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`DeepSeek row in AI providers says how to add the key, at ${w}`, async ({ page }, info) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    await page.route("**/api/providers", (route) => route.fulfill({ json: { providers: [{ id: "claude", signedIn: true }, { id: "deepseek", signedIn: false }] } }));
    await page.goto("/settings/providers");
    const row = page.getByTestId("provider-deepseek");
    await expect(row).toBeVisible();
    await expect(row).toContainText("DeepSeek");
    await expect(page.getByTestId("provider-state-deepseek")).toHaveText("Not signed in");
    const hint = page.getByTestId("provider-hint-deepseek");
    await expect(hint).toContainText("orcie provider signin deepseek");
    await expect(row.locator("input")).toHaveCount(0);
    const box = await hint.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= w).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await row.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`d138-deepseek-${w}.png`) });
  });
}
