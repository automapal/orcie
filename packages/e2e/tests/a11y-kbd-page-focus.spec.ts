import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #463: a page opened from the sidebar by keyboard puts focus on its title, so the next Tab is inside the page (it stayed
// on the sidebar row). People, Org chart, Audit log and Reminders, at 1280 and 390; and Settings on a phone, where picking a
// section hides the list: focus goes to the title, not the page body. Author: automapal-orcie-fe-3.
async function tabTo(page: Page, testId: string) {
  const el = page.getByTestId(testId);
  for (let i = 0; i < 60 && !(await el.evaluate((e) => e === document.activeElement)); i++) await page.keyboard.press("Tab");
  await expect(el).toBeFocused();
}
const PAGES = [["open-people", "people-title"], ["open-org", "org-page-title"], ["open-audit", "audit-title"], ["open-reminders", "reminders-title"]] as const;

for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  for (const [row, title] of PAGES) {
    test(`Enter on ${row} puts focus on the page title at ${w}`, async ({ page }) => {
      await signInAsOwner(page.request);
      await page.setViewportSize({ width: w, height: h });
      await page.goto("/");
      await expect(page.getByTestId(row)).toBeVisible();
      await tabTo(page, row);
      await page.keyboard.press("Enter");
      await expect(page.getByTestId(title)).toBeFocused();
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => !document.activeElement?.closest("[data-testid=conversation-list]")), "the next Tab is in the page, not the sidebar").toBe(true);
    });
  }
}

test("phone Settings: a section opened from the list puts focus on the title", async ({ page }) => {
  await signInAsOwner(page.request);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await tabTo(page, "open-settings");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("settings-title")).toBeFocused();
  await tabTo(page, "settings-nav-account");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("settings-nav")).toBeHidden();
  await expect(page.getByTestId("settings-title")).toBeFocused();
});

test("desktop Settings: picking a section keeps focus in the list", async ({ page }) => {
  await signInAsOwner(page.request);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await tabTo(page, "open-settings");
  await page.keyboard.press("Enter");
  await tabTo(page, "settings-nav-system");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("settings-section-system")).toBeVisible();
  await expect(page.getByTestId("settings-nav-system")).toBeFocused();
});
