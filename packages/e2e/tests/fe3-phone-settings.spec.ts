import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// Lead #378 [automapal-orcie-fe-3]: phone-width (390x844) Settings review, en and zh-CN. Every settings section, Passwords and
// Agents were checked for overflow, clipped buttons, tables that don't scroll and tap targets under 24px (WCAG 2.5.8). The one
// problem found: the 2FA set-up page's "Can't scan it? Type this key instead" disclosure was 22px tall.
for (const loc of ["en", "zh-CN"]) {
  test(`2FA "can't scan" disclosure is a 24px+ tap target at 390px (${loc})`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signInAsOwner(page.request);
    await page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, loc);
    await page.goto("/settings/two-factor");
    await page.getByTestId("twofa-start").click();
    const summary = page.locator("details.secret > summary");
    await expect(summary).toBeVisible();
    const box = (await summary.boundingBox())!;
    expect(box.height, "summary height").toBeGreaterThanOrEqual(24);
    // Opening it still shows the key, and nothing scrolls sideways.
    await summary.click();
    await expect(page.getByTestId("twofa-secret")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  });
}
