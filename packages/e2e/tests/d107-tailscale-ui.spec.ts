import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// D107 layout: the read-only Tailscale line in Settings → Connections, on route mocks of backend-dev's GET /api/tailscale shape
// (30b819e7), with every warning on, at 1280 and 390. `via: "tailscale"` shows no not-encrypted banner. Author: automapal-frontend-dev.
const TS = { on: true, name: "orcie-box.tail1234.ts.net", port: 7920, funnel: true, statusUnknown: true, pointsHere: false, lockedUntil: "2026-12-17T03:15:00.000Z" };

for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`the Tailscale line in Settings at ${w}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    await page.route("**/api/session", async (route) => {
      const res = await route.fetch();
      const body = await res.json() as Record<string, unknown>;
      await route.fulfill({ response: res, json: { ...body, via: "tailscale", features: { ...(body.features as object), tailscale: true } } });
    });
    await page.route("**/api/tailscale", (route) => route.fulfill({ json: TS }));
    await page.goto("/settings/connections");
    const ts = page.getByTestId("tailscale-section");
    await expect(ts.getByTestId("tailscale-name")).toHaveText("https://orcie-box.tail1234.ts.net");
    for (const id of ["tailscale-funnel", "tailscale-status-unknown", "tailscale-not-here", "tailscale-locked", "tailscale-how"]) await expect(ts.getByTestId(id)).toBeVisible();
    await expect(ts.locator("a, button, input")).toHaveCount(0);
    await expect(page.getByTestId("not-encrypted")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await ts.scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath(`d107-tailscale-${w}.png`) });
  });
}
