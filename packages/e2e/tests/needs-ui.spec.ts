import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// U6 Needs you: the bell sits in the sidebar footer and opens /needs. The page calls /api/requests only when GET /api/session
// says the server serves it (`features.requests`); otherwise there is no bell, /needs says so plainly, and nothing answers 501 in
// the console. The answer, snooze and dismiss paths are covered by web tests and get a full e2e once the server is on main.

test("the Needs you bell follows the session's features; a server without requests makes no call and says so", async ({ page }) => {
  await signInAsOwner(page.request);
  const on = ((await (await page.request.get("/api/session")).json()) as { features?: { requests?: boolean } }).features?.requests === true;
  const unserved: string[] = [];
  page.on("response", (r) => { if (r.status() === 501) unserved.push(r.url()); });
  await page.goto("/");
  await expect(page.getByTestId("conversation-list")).toBeVisible();
  if (on) {
    await page.getByTestId("open-needs").click();
    await expect(page).toHaveURL(/\/needs$/);
    await expect(page.getByTestId("needs-empty").or(page.getByTestId("request-card").first())).toBeVisible();
  } else {
    await expect(page.getByTestId("open-needs")).toHaveCount(0);
    await page.goto("/needs");
    await expect(page.getByTestId("needs-off")).toHaveText("Requests aren't on this Orcie yet.");
  }
  expect(unserved).toEqual([]);
  await page.screenshot({ path: test.info().outputPath("needs-1280.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  if (!on) await expect(page.getByTestId("back")).toBeVisible(); // phones have no sidebar: the header's Back is the way out
  await page.screenshot({ path: test.info().outputPath("needs-390.png") });
});
