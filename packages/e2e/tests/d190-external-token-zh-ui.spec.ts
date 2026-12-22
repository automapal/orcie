import { expect, test } from "@playwright/test";
import { raw, serviceToken, signInAsOwner } from "./helpers";

// #190: the Add existing agent token screen at 1280 in 简体中文. The shell hint's comment is translated (it read
// "# paste the token" in every locale), the commands themselves stay as typed, and nothing scrolls sideways.
// Author: automapal-orcie-fe-3.
test.afterAll(async () => {
  expect((await raw("POST", "/api/test/clock", { authorization: `Bearer ${serviceToken()}` }, JSON.stringify({ advanceMs: 61 * 60_000 }))).status).toBe(200);
});

test("#190 external token hint is translated in zh-CN at 1280", async ({ page }) => {
  await signInAsOwner(page.request);
  await page.addInitScript(() => localStorage.setItem("orcie.locale", "zh-CN"));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await page.getByTestId("external-add").click();
  await page.getByTestId("external-name").fill(`Ext${Math.random().toString(36).slice(2, 8)}`);
  await page.getByTestId("external-submit").click();
  const hint = page.getByTestId("external-hint");
  await expect(hint).toContainText("# 在这里粘贴令牌");
  await expect(hint).toContainText("Authorization: Bearer $ORCIE_TOKEN");
  await expect(hint).not.toContainText("paste");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath("token-zh-1280.png"), mask: [page.getByTestId("external-token")] });
  await page.getByTestId("external-token-done").click();
});
