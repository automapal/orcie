import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #463: on a phone, picking a Settings section hides the list and moves focus to the section's title, never the page body.
// On desktop the list stays and focus stays on the picked row. [automapal-orcie-fe-4]
async function tabTo(page: Page, testId: string) {
  const el = page.getByTestId(testId);
  for (let i = 0; i < 60 && !(await el.evaluate((e) => e === document.activeElement)); i++) await page.keyboard.press("Tab");
  await expect(el).toBeFocused();
}

test("phone Settings: picking a section by keyboard moves focus to its title", async ({ page }) => {
  await signInAsOwner(page.request);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByTestId("open-settings").click();
  await expect(page.getByTestId("settings-title")).toBeFocused();
  await tabTo(page, "settings-nav-usage");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("settings-nav")).toBeHidden();
  await expect(page.getByTestId("settings-title")).toBeFocused();
  await expect(page.getByTestId("settings-title-section")).toHaveText("Usage");
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
});

test("phone Settings: picking a section by click moves focus to its title", async ({ page }) => {
  await signInAsOwner(page.request);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByTestId("open-settings").click();
  await page.getByTestId("settings-nav-account").click();
  await expect(page.getByTestId("settings-nav")).toBeHidden();
  await expect(page.getByTestId("settings-title")).toBeFocused();
  await expect(page.getByTestId("settings-title-section")).toHaveText("Account & sign-in");
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
});

test("desktop Settings: picking a section keeps focus in the list", async ({ page }) => {
  await signInAsOwner(page.request);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await page.getByTestId("open-settings").click();
  await tabTo(page, "settings-nav-system");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("settings-section-system")).toBeVisible();
  await expect(page.getByTestId("settings-nav-system")).toBeFocused();
});
