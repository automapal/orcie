import { expect, test } from "@playwright/test";
import { ECHO_DM, signInAsOwner } from "./helpers";

// #463: on a chat, the first Tab stop is "Skip to message box". It is off screen until it has focus, and Enter puts focus
// in the message box (by keyboard that was ~29 Tabs in at 1280, 8 at 390). In English and 简体中文. Author: automapal-orcie-fe-3.
const TEXT = { en: "Skip to message box", "zh-CN": "跳到消息框" } as const;
for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  for (const locale of ["en", "zh-CN"] as const) {
    test(`Skip to message box at ${w}, ${locale}`, async ({ page }, info) => {
      await signInAsOwner(page.request);
      await page.setViewportSize({ width: w, height: h });
      await page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, locale);
      await page.goto(`/c/${ECHO_DM}`);
      await expect(page.getByTestId("composer-input")).toBeVisible();
      const skip = page.getByTestId("skip-to-composer");
      // Axe skip-link/region: the link sits in a landmark and its #message-box target exists and is focusable.
      await expect(skip).toHaveAttribute("href", "#message-box");
      expect(await skip.evaluate((el) => el.closest("nav") !== null)).toBe(true);
      await expect(page.locator("#message-box")).toBeVisible();
      const onScreen = async () => { const b = (await skip.boundingBox())!; return b.y + b.height > 0 && b.y < h; };
      expect(await onScreen(), "hidden until focused").toBe(false);
      await page.keyboard.press("Tab");
      await expect(skip).toBeFocused();
      await expect(skip).toHaveText(TEXT[locale]);
      expect(await onScreen(), "shown while focused").toBe(true);
      await page.screenshot({ path: info.outputPath(`skip-${w}-${locale}.png`), clip: { x: 0, y: 0, width: Math.min(w, 600), height: 120 } });
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("composer-input")).toBeFocused();
      expect(await onScreen(), "hidden again").toBe(false);
    });
  }
}

test("no skip link where there's no chat (home)", async ({ page }) => {
  await signInAsOwner(page.request);
  await page.goto("/");
  await expect(page.getByTestId("conversation-list")).toBeVisible();
  await expect(page.getByTestId("skip-to-composer")).toHaveCount(0);
});
