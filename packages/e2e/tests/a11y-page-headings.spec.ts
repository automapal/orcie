import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// Axe landmark-one-main and page-has-heading-one: the unknown-conversation card at 1280 (and the member landing, unit-tested)
// now carries the page's h1; every owner screen keeps one main landmark and an h1 at desktop width. [automapal-orcie-fe-4]

const UNKNOWN = { en: "That conversation could not be found.", "zh-CN": "找不到这个对话。" } as const;
const HOME = { en: "Home", "zh-CN": "首页" } as const;

for (const width of [320, 1280] as const) {
  for (const locale of ["en", "zh-CN"] as const) {
    test(`unknown route has one main and one h1 (${width}, ${locale})`, async ({ page }) => {
      await signInAsOwner(page.request);
      await page.setViewportSize({ width, height: 800 });
      await page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, locale);
      await page.goto("/not-a-page");
      await expect(page.locator(".app")).toBeVisible();
      await expect(page.getByRole("main")).toHaveCount(1);
      await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(width === 1280 ? UNKNOWN[locale] : HOME[locale]);
    });
  }
}

test("owner screens have a visible h1 and one main at 1280", async ({ page }) => {
  await signInAsOwner(page.request);
  await page.setViewportSize({ width: 1280, height: 800 });
  for (const path of ["/", "/settings", "/settings/passwords", "/people", "/org", "/tasks", "/reminders", "/audit", "/needs", "/agents", "/c/dm-echo"]) {
    await page.goto(path);
    await expect(page.locator(".app")).toBeVisible();
    await expect(page.getByRole("main"), path).toHaveCount(1);
    await expect(page.getByRole("heading", { level: 1 }).first(), path).toBeVisible();
  }
});
