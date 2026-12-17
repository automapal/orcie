import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// D136 layout: the not-encrypted banner sits above the app and pushes it down, nothing is hidden under it, and there is no
// sideways scroll, at 1280 and 390. The test server only listens on 127.0.0.1 (where the page shows no banner), so the banner
// is added the way the page adds it on a LAN address: the same element and body class (unit-tested in d136-not-encrypted).
// Author: automapal-frontend-dev.
const TEXT = "Not encrypted: anyone on this network can read what you see and type here.";

for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`the not-encrypted banner above the app at ${w}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    await page.goto("/");
    await expect(page.getByTestId("not-encrypted")).toHaveCount(0); // 127.0.0.1: this machine, no banner
    await expect(page.locator(".app")).toBeVisible();
    await page.evaluate((text) => {
      const bar = document.createElement("div");
      bar.id = "not-encrypted"; bar.className = "not-encrypted"; bar.setAttribute("role", "status"); bar.setAttribute("data-testid", "not-encrypted");
      bar.textContent = text;
      document.body.insertBefore(bar, document.body.firstChild);
      document.body.classList.add("has-not-encrypted");
    }, TEXT);
    const bar = (await page.getByTestId("not-encrypted").boundingBox())!;
    const app = (await page.locator(".app").boundingBox())!;
    expect(bar.y).toBe(0);
    expect(app.y, "the app starts below the banner").toBeGreaterThanOrEqual(bar.y + bar.height - 0.5);
    expect(app.y + app.height, "and still ends at the bottom of the window").toBeLessThanOrEqual(h + 0.5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    expect(await page.evaluate(() => document.documentElement.scrollHeight - document.documentElement.clientHeight), "no page scroll").toBeLessThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath(`d136-banner-${w}.png`) });
  });
}
