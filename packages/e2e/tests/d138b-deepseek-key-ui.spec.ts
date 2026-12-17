import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// D138b / D140: Settings → AI providers, the DeepSeek key box, in English and in 简体中文, at 1280 and 390. The e2e server runs the
// test provider only, so the provider list and the key route are answered here in the server's own shape. The key goes out once as
// {token}, the field is empty after, and the page never shows it. Author: automapal-orcie-frontend-2.
const KEY = "sk-" + "a1B2c3D4e5F6g7H8i9J0k1L2m3";
for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  for (const lang of ["en", "zh-CN"] as const) {
    test(`DeepSeek key box: paste, save, nothing left on the page, ${lang} at ${w}`, async ({ page }, info) => {
      await signInAsOwner(page.request);
      await page.setViewportSize({ width: w, height: h });
      await page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, lang);
      let signedIn = false; const sent: unknown[] = [];
      await page.route("**/api/providers", (route) => route.fulfill({ json: { providers: [{ id: "claude", signedIn: true }, { id: "deepseek", signedIn }] } }));
      await page.route("**/api/providers/deepseek", async (route) => {
        if (route.request().method() !== "PUT") return route.fallback();
        sent.push(route.request().postDataJSON()); signedIn = true; await route.fulfill({ status: 204 });
      });
      await page.goto("/settings/providers");
      const row = page.getByTestId("provider-deepseek");
      await expect(row).toBeVisible();
      await expect(page.getByTestId("deepseek-key-open")).toHaveText(lang === "en" ? "Add your DeepSeek key" : "添加你的 DeepSeek 密钥");
      await page.getByTestId("deepseek-key-open").click();
      await page.getByTestId("deepseek-key").fill(KEY);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      const box = await page.getByTestId("deepseek-key-card").boundingBox();
      expect(box && box.x >= 0 && box.x + box.width <= w).toBe(true);
      await page.screenshot({ path: info.outputPath(`d138b-deepseek-key-${lang}-${w}.png`) });
      await page.getByTestId("deepseek-key-save").click();
      await expect(page.getByTestId("deepseek-key-card")).toHaveCount(0);
      expect(sent).toEqual([{ token: KEY }]);
      expect(await page.content()).not.toContain(KEY);
      expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(KEY);
    });
  }
}
