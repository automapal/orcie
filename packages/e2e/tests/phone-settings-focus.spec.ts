import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #463: on a phone, picking a Settings section hides the list and moves focus to the section's title, never the page body.
// On desktop the list stays and focus stays on the picked row. [automapal-orcie-fe-4]
// Each test runs in en and zh-CN; the expected titles come from the web catalogs, not English copy. [automapal-orcie-fe-2]
const LOCALES = ["en", "zh-CN"] as const;
type Locale = (typeof LOCALES)[number];
const catalog = (l: Locale): Record<string, string> =>
  JSON.parse(readFileSync(path.resolve(__dirname, "../../../apps/web/src/i18n", `${l}.json`), "utf8")) as Record<string, string>;
const CATALOGS = Object.fromEntries(LOCALES.map((l) => [l, catalog(l)])) as Record<Locale, Record<string, string>>;
function text(l: Locale, key: string): string {
  const s = CATALOGS[l][key];
  if (typeof s !== "string" || s === "") throw new Error(`${l} catalog has no "${key}"`);
  return s;
}

async function tabTo(page: Page, testId: string) {
  const el = page.getByTestId(testId);
  for (let i = 0; i < 60 && !(await el.evaluate((e) => e === document.activeElement)); i++) await page.keyboard.press("Tab");
  await expect(el).toBeFocused();
}

async function open(page: Page, locale: Locale, width: number, height: number) {
  await signInAsOwner(page.request);
  await page.setViewportSize({ width, height });
  await page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, locale);
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("lang", locale);
  await page.getByTestId("open-settings").click();
}

for (const locale of LOCALES) {
  test(`phone Settings: picking a section by keyboard moves focus to its title (${locale})`, async ({ page }) => {
    await open(page, locale, 390, 844);
    await expect(page.getByTestId("settings-title")).toBeFocused();
    await tabTo(page, "settings-nav-usage");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("settings-nav")).toBeHidden();
    await expect(page.getByTestId("settings-title")).toBeFocused();
    await expect(page.getByTestId("settings-title-section")).toHaveText(text(locale, "settings.section.usage"));
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
  });

  test(`phone Settings: picking a section by click moves focus to its title (${locale})`, async ({ page }) => {
    await open(page, locale, 390, 844);
    await page.getByTestId("settings-nav-account").click();
    await expect(page.getByTestId("settings-nav")).toBeHidden();
    await expect(page.getByTestId("settings-title")).toBeFocused();
    await expect(page.getByTestId("settings-title-section")).toHaveText(text(locale, "settings.section.account"));
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
  });

  test(`desktop Settings: picking a section keeps focus in the list (${locale})`, async ({ page }) => {
    await open(page, locale, 1280, 800);
    await tabTo(page, "settings-nav-system");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("settings-section-system")).toBeVisible();
    await expect(page.getByTestId("settings-nav-system")).toBeFocused();
  });
}
