import { expect, test } from "@playwright/test";

// Owner, 2026-12-17: on plain HTTP, a signed-out visitor sees one card, "sign in with a link from the server", and no other sign-in.
// The server's answer is mocked (the e2e server isn't on a home-network listener). HTTPS with Google uses cloud sign-in (#279).
// 1280 and 390, en and zh-CN. Regression-test correction by [automapal-orcie-be-2].
// Author: automapal-orcie-frontend-2.
for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  for (const lang of ["en", "zh-CN"] as const) {
    test(`home-network sign-in is one link card at ${w} (${lang})`, async ({ page }, info) => {
      await page.setViewportSize({ width: w, height: h });
      await page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, lang);
      await page.route("**/api/auth/methods", (route) => route.fulfill({ json: { google: false, lan: true } }));
      await page.goto("/");
      const card = page.getByTestId("signin-lan-card");
      await expect(card).toBeVisible();
      await expect(card).toContainText("sudo orcie lan link");
      await expect(card.getByRole("heading", { level: 1 })).toHaveText(lang === "en" ? "Sign in with a link from the server" : "用服务器上的链接登录");
      await expect(page.getByTestId("google-signin")).toHaveCount(0);
      await expect(page.getByTestId("password-signin")).toHaveCount(0);
      await expect(page.getByTestId("signin-copy")).toHaveCount(0);
      await expect(page.getByTestId("signin-lan-copy")).toHaveText(lang === "en" ? "Copy" : "复制");
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      // #190: nothing inside the card (code lines, copy buttons, text) may stick out of it.
      const stray = await card.evaluate((c) => {
        const r = c.getBoundingClientRect();
        return [...c.querySelectorAll("*")].filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && (b.right > r.right + 0.5 || b.left < r.left - 0.5); }).map((e) => e.tagName + "." + e.className);
      });
      expect(stray).toEqual([]);
      await page.screenshot({ path: info.outputPath(`lan-signin-${lang}-${w}.png`), fullPage: true });
    });
  }
}
