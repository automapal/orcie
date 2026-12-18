import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// D140: Settings → AI providers and Usage in 简体中文 at 1280 and 390: Chinese headings, states and notes, nothing cut off, no
// sideways scroll (the Usage tables turn into cards on a phone). The provider list and the usage report are answered here in the
// servers' own shapes. Author: automapal-orcie-frontend-2.
const report = {
  range: "today", since: "2026-12-14", pricesDate: "2026-12-14",
  people: [{ key: "p_mia", name: "Mia (member)", turns: 3, inputTokens: 12_500, outputTokens: 900, estTurns: 1, costUsd: 0.42, included: true }],
  agents: [{ key: "ada", name: "Ada", turns: 3, inputTokens: 12_500, outputTokens: 900, estTurns: 0, costUsd: null }],
  pairs: [],
};
for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`Settings → AI providers and Usage are in 简体中文 at ${w}`, async ({ page }, info) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
    await page.route("**/api/providers", (route) => route.fulfill({ json: { providers: [{ id: "claude", signedIn: true }, { id: "deepseek", signedIn: false }] } }));
    await page.route("**/api/usage**", (route) => route.fulfill({ json: report }));
    const noSideways = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

    await page.goto("/settings/providers");
    const sec = page.getByTestId("providers-section");
    await expect(sec.getByRole("heading", { level: 2 })).toHaveText("AI 服务商");
    await expect(page.getByTestId("provider-state-claude")).toHaveText("已登录");
    await expect(page.getByTestId("provider-state-deepseek")).toHaveText("未登录");
    await expect(page.getByTestId("deepseek-key-open")).toHaveText("添加你的 DeepSeek 密钥");
    await page.getByTestId("provider-signout-claude").click();
    await expect(page.getByTestId("provider-signout-ask-claude")).toContainText("退出 Claude 登录？");
    expect(await noSideways()).toBe(true);
    await sec.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`d140-providers-zh-${w}.png`) });

    await page.goto("/settings/usage");
    const usage = page.getByTestId("usage-section");
    await expect(usage.getByRole("heading", { level: 2 })).toHaveText("用量");
    await expect(page.getByTestId("usage-since")).toHaveText("按人统计，自 2026-12-14 起。");
    await expect(page.getByTestId("usage-range-7d")).toHaveText("7 天");
    await expect(page.getByTestId("usage-note")).toContainText("各服务商公开价格");
    expect(await noSideways()).toBe(true);
    await page.screenshot({ path: info.outputPath(`d140-usage-zh-${w}.png`) });
  });
}
