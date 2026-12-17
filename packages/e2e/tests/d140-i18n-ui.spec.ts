import { expect, test } from "@playwright/test";

// D140: the sign-in page in Simplified Chinese, through the language picker, at 1280 and 390; the choice survives a reload and
// sets <html lang>. Author: automapal-frontend-dev.
for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`the sign-in page switches to Chinese at ${w}`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await page.goto("/");
    await expect(page.getByTestId("signed-out")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sign in to Orcie");
    await page.getByTestId("language-picker").selectOption("zh-CN");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("登录 Orcie");
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("登录 Orcie");
    await expect(page.getByTestId("signin-copy")).toHaveText("复制");
    // The email-and-password box (D109/D137) too (the commander's check on 04806181).
    const box = page.getByTestId("password-signin");
    await box.locator("summary").click();
    await expect(box.locator("summary")).toHaveText("使用电子邮件和密码加入的？");
    await expect(page.getByTestId("password-signin-submit")).toHaveText("登录");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath(`d140-signin-zh-${w}.png`), fullPage: true });
    await page.getByTestId("language-picker").selectOption("en");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sign in to Orcie");
  });
}
