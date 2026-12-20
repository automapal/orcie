import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// Owner bug on 0.1.101 (D136): opening the home-network address before two-step sign-in was set up showed "No access" with only
// Sign out. The server answers the first load with 403 `2fa_setup_required` there (server.ts, the pub||lan||ts gate). The test
// server listens on 127.0.0.1 only, so the session says `via: "lan"` and the list route answers that refusal, in the server's
// own shape. The page says how to set it up on the computer, at 1280 and 390. Author: automapal-frontend-dev.
// The 2fa-enroll line was intentionally removed in #279; this assertion follows the current setup flow. [automapal-orcie-be-2]
for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`two-step not set up over the home network: how to set it up, not No access, at ${w}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    await page.route("**/api/session", async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json() as object), via: "lan", secondFactorRequired: false, secondFactorEnrolled: false } });
    });
    await page.route("**/api/conversations", (route) => route.fulfill({ status: 403, json: { error: "set up two-step sign-in first: run `orcie 2fa setup-code` on this machine", code: "2fa_setup_required" } }));
    await page.goto("/");
    const s = page.getByTestId("setup-two-step-first");
    await expect(s).toBeVisible();
    await expect(page.getByTestId("no-access")).toHaveCount(0);
    await expect(s.getByRole("heading")).toHaveText("Set up two-step sign-in first");
    await expect(s.getByTestId("setup-two-step-how")).toContainText("sudo orcie signin");
    await expect(s.getByTestId("setup-two-step-enroll")).toHaveCount(0);
    await expect(s.getByTestId("setup-two-step-lan")).toContainText("isn't encrypted");
    await expect(page.getByTestId("not-encrypted")).toBeVisible(); // the banner too
    await expect(s.getByTestId("setup-two-step-retry")).toBeVisible();
    await expect(s.getByTestId("setup-two-step-signout")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath(`d136-setup-two-step-${w}.png`), fullPage: true });
  });
}
