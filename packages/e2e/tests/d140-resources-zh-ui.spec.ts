import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// D140 (#189): Resources and model in 简体中文 at 1280 and 390, nothing cut off, no sideways scroll. Author: automapal-orcie-frontend-2.
for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`Resources and model is in 简体中文 at ${w}`, async ({ page }, info) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
    await page.goto("/c/dm-echo");
    await page.getByTestId("agent-menu").click();
    await page.getByTestId("menu-resources").click();
    const dlg = page.getByTestId("resources-dialog");
    await expect(dlg.getByRole("dialog")).toContainText("资源和模型：echo");
    await expect(dlg.getByTestId("resources-host")).toContainText("Docker 有");
    await expect(dlg.getByTestId("resources-save")).toHaveText("保存");
    await expect(dlg.getByTestId("resources-cancel")).toHaveText("取消");
    const text = await dlg.innerText();
    for (const e of ["Resources and model", "Memory (GB)", "Docker has", "Cancel", "Save", "Disk for"]) expect(text).not.toContain(e);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`d140-resources-zh-${w}.png`) });
  });
}
