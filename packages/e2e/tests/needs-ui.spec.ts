import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// U6 Needs you: the bell sits in the sidebar footer and opens /needs. The server routes answer 501 until the requests server
// lands, so this checks the page says so in its own words; the answer, snooze and dismiss paths are covered by web tests and
// get a full e2e once the server is on main.

test("the Needs you bell opens the page; a server without requests says so plainly", async ({ page }) => {
  await signInAsOwner(page.request);
  const status = (await page.request.get("/api/requests")).status();
  await page.goto("/");
  await page.getByTestId("open-needs").click();
  await expect(page).toHaveURL(/\/needs$/);
  await expect(page.getByTestId("needs-page")).toBeVisible();
  if (status === 501) await expect(page.getByTestId("needs-error")).toHaveText("This server can't show requests yet.");
  else await expect(page.getByTestId("needs-empty").or(page.getByTestId("request-card").first())).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("needs-1280.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: test.info().outputPath("needs-390.png") });
  await page.goto("/c/dm-echo");
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.screenshot({ path: test.info().outputPath("footer-1280.png"), clip: { x: 0, y: 700, width: 300, height: 100 } });
});
