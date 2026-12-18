import { expect, test, type Page } from "@playwright/test";
import { ECHO_DM, signInAsOwner } from "./helpers";

// Keyboard a11y sweep [automapal-orcie-fe-3]: in a modal dialog, Tab and Shift+Tab never reach the page behind it (they did
// in Resources and the Org chart's Edit dialog), and Esc still closes it.
const inside = (page: Page) => page.evaluate(() => { const m = document.querySelector("[aria-modal=true]"); return !!m && m.contains(document.activeElement); });
const DIALOGS: { name: string; path: string; open: (p: Page) => Promise<void> }[] = [
  { name: "Resources", path: `/c/${ECHO_DM}`, open: async (p) => { await p.getByTestId("agent-menu").click(); await p.getByTestId("menu-resources").click(); } },
  { name: "Org chart edit", path: "/org", open: async (p) => { await p.getByTestId("org-edit").first().click(); } },
];
for (const d of DIALOGS) {
  test(`Tab stays inside the ${d.name} dialog`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(d.path);
    await d.open(page);
    await expect(page.locator("[aria-modal=true]")).toBeVisible();
    await page.locator("[aria-modal=true]").locator("input, select, button").first().focus();
    for (const key of ["Tab", "Shift+Tab"]) {
      for (let i = 0; i < 30; i++) { await page.keyboard.press(key); expect(await inside(page), `${key} #${i + 1}`).toBe(true); }
    }
    await page.keyboard.press("Escape");
    await expect(page.locator("[aria-modal=true]")).toHaveCount(0);
  });
}
