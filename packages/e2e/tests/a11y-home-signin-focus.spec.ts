import { expect, test, type Page } from "@playwright/test";
import { ownServer } from "./own-server";

// #167 a11y, Home + sign-in/first-run, by keyboard at 390 (and 1280 for target size) in en and zh-CN. An axe-core 4.14 run
// (WCAG 2.0/2.1/2.2 A/AA + best-practice) over the signed-out page (with and without a ?signin outcome), Home and the phone's
// Get started found 0 violations in both languages at 390 and 1280. Before the fixes: Copy on the sign-in page dropped focus
// to <body> (the textarea fallback), opening Get started on a phone left focus on <body>, Back did too, and the Copy buttons
// were 23 px tall at 1280 (WCAG 2.5.8 asks 24). [automapal-orcie-frontend]
const PHONE = { width: 390, height: 844 };
const LANGS = [["en", "Copy", "Copied"], ["zh-CN", "复制", "已复制"]] as const;
const setLang = (page: Page, l: string) => page.addInitScript((x) => { try { localStorage.setItem("orcie.locale", x); } catch { /* none */ } }, l);
const focusedId = (page: Page) => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return !e || e === document.body ? "body" : e.dataset.testid ?? e.tagName.toLowerCase(); });

const srv = ownServer("a11y-167-home-signin");
test.describe("#167 Home + sign-in keyboard focus", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeAll(async () => { await srv.setup(); });
  test.afterAll(async () => { await srv.teardown(); });

  for (const [lang, copy, copied] of LANGS) {
    test(`sign-in: Copy by keyboard keeps focus (${lang} 390)`, async ({ page }) => {
      await setLang(page, lang);
      await page.setViewportSize(PHONE);
      await page.goto(`${srv.base()}/`);
      await expect(page.locator("html")).toHaveAttribute("lang", lang);
      const btn = page.getByTestId("signin-copy");
      await expect(btn).toHaveText(copy);
      await btn.focus();
      await page.keyboard.press("Enter");
      await expect(btn).toHaveText(copied);
      expect(await focusedId(page)).toBe("signin-copy");
      await page.keyboard.press("Tab");
      expect(await focusedId(page)).toBe("signin-copy-folder");
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    });

    test(`sign-in: Copy buttons are at least 24 px at 1280 (${lang})`, async ({ page }) => {
      await setLang(page, lang);
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`${srv.base()}/`);
      await expect(page.getByTestId("signin-copy")).toBeVisible();
      const sizes = await page.locator(".so-copy").evaluateAll((bs) => bs.map((b) => b.getBoundingClientRect()).filter((r) => r.width > 0).map((r) => Math.min(r.width, r.height)));
      expect(sizes.length).toBeGreaterThan(0);
      for (const s of sizes) expect(s).toBeGreaterThanOrEqual(24);
    });

    test(`phone Home: Get started takes focus, Back returns it (${lang} 390)`, async ({ page }) => {
      await page.context().addCookies((await srv.owner()).cookies);
      await setLang(page, lang);
      await page.setViewportSize(PHONE);
      await page.goto(`${srv.base()}/`);
      const row = page.getByTestId("gs-phone");
      await row.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("get-started")).toBeVisible();
      await expect(page.getByTestId("gs-title")).toBeFocused();
      // #473 [automapal-orcie-fe-4]: Back sits beside the heading, before it, so it is one Shift+Tab back from the title.
      await page.keyboard.press("Shift+Tab");
      expect(await focusedId(page)).toBe("back");
      await page.keyboard.press("Enter");
      await expect(row).toBeFocused();
      // Space opens it as well, and the round trip repeats.
      await page.keyboard.press("Space");
      await expect(page.getByTestId("gs-title")).toBeFocused();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    });
  }

  test("desktop Home does not move focus on load (1280)", async ({ page }) => {
    await page.context().addCookies((await srv.owner()).cookies);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${srv.base()}/`);
    await expect(page.getByTestId("gs-step").first()).toBeVisible(); // the checklist has rendered its steps
    await expect.poll(() => focusedId(page)).toBe("body");
    await expect(page.getByTestId("gs-title")).not.toBeFocused();
  });
});
