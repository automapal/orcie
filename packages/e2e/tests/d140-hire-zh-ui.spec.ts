import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// D140: the Hire form in 简体中文 at 1280 and 390: Chinese labels and hints, no English left in the form, nothing cut off, no
// sideways scroll. The send step is still English for HR. Author: automapal-orcie-frontend-2.
for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`Hire is in 简体中文 at ${w}`, async ({ page }, info) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
    await page.goto("/");
    await page.getByTestId("hire-top").click();
    const form = page.getByTestId("hire-form");
    await expect(form).toBeVisible();
    await expect(form.getByRole("heading", { level: 1 })).toHaveText("智能体方案");
    await expect(page.getByTestId("hire-why")).toContainText("名称和职位");
    await expect(page.getByTestId("hire-submit")).toHaveText("把方案发给 HR");
    await expect(page.getByTestId("plan-back")).toHaveText("‹ 返回聊天");
    await expect(page.getByTestId("hire-cancel")).toHaveText("取消");
    await expect(page.getByTestId("hire-size")).toContainText("标准 · 2 核 CPU，4 GB");
    await expect(page.getByTestId("hire-web-note")).toContainText("联网访问");
    // no English field label is left in the form
    const text = (await form.innerText());
    for (const w of ["Hire an agent", "Reports to", "Starting memory", "Anything else", "Skills", "Cancel", "What is it for"]) expect(text).not.toContain(w);
    await page.getByTestId("hire-name").fill("Bo");
    await expect(page.getByTestId("hire-why")).toContainText("职位");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`d140-hire-zh-${w}.png`), fullPage: true });
  });
}
