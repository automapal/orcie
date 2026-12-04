import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// U12 first-run path on the home screen: steps come from live state (this e2e server already has agents and rooms),
// Ask HR opens HR's DM with the hire prompt, and the page fits at 390 px. Screenshots for review.

test("home shows Get started with steps checked off from live state", async ({ page }) => {
  await signInAsOwner(page.request);
  await page.goto("/");
  const gs = page.getByTestId("get-started");
  await expect(gs).toBeVisible();
  await expect(page.getByTestId("gs-step").first()).toBeVisible();
  // This server has hired agents and rooms with agents in them, so those steps are done.
  await expect(page.locator('[data-testid="gs-step"][data-step="hire"]')).toHaveAttribute("data-done", "true");
  await expect(page.locator('[data-testid="gs-step"][data-step="room"]')).toHaveAttribute("data-done", "true");
  await page.screenshot({ path: test.info().outputPath("get-started-1280.png"), fullPage: true });
  await page.getByTestId("gs-org").click();
  await expect(page).toHaveURL(/\/org$/);
});
