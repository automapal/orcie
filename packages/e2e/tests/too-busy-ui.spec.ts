import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// PM's find on steven.user…: the public address answers 429 past its per-minute limit, and the page went blank. Now it says
// so. Also the sign-in steps give the Homebrew command as well as the folder one. Phone size, as the owner meets it.
test.use({ viewport: { width: 390, height: 844 } });

test("a 429 on the session shows 'Too many requests' with Reload, not a blank page", async ({ page }) => {
  await page.route("**/api/session", (r) => r.fulfill({ status: 429, body: "" }));
  await page.goto("/");
  await expect(page.getByTestId("too-many-requests")).toContainText("Wait a minute and reload.");
  const tap = await page.getByTestId("reload-page").boundingBox();
  expect(tap!.height).toBeGreaterThanOrEqual(44);
});

test("when the app's own code gets a 429, the page says it didn't finish loading", async ({ page }) => {
  await signInAsOwner(page.request);
  await page.route(/\/assets\/App-[^/]*\.js$/, (r) => r.fulfill({ status: 429, body: "" }));
  await page.goto("/");
  await expect(page.getByTestId("load-failed")).toContainText("Orcie didn't finish loading");
  await expect(page.getByTestId("reload-page")).toBeVisible();
});

test("signed out: the steps give `orcie signin` (Homebrew) and `./orcie signin` (folder), each with a 44 px Copy", async ({ page }) => {
  await page.goto("/");
  const so = page.getByTestId("signed-out");
  await expect(so).toContainText("Run orcie signin");
  await expect(page.getByTestId("signin-alt")).toContainText("./orcie signin");
  for (const id of ["signin-copy", "signin-copy-folder"]) expect((await page.getByTestId(id).boundingBox())!.height, id).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.screenshot({ path: test.info().outputPath("signin-390.png") });
});
