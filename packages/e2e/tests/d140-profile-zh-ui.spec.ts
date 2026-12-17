import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// D140: the agent profile in 简体中文 at 1280 and 390: Chinese labels, hints, placeholders and the web-access warning, no English
// field text left, nothing cut off, no sideways scroll. Author: automapal-orcie-frontend-2.
for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`Agent profile is in 简体中文 at ${w}`, async ({ page }, info) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
    const { agents } = (await (await page.request.get("/api/agents")).json()) as { agents: { id: string; name: string; dmId: string }[] };
    const echo = agents.find((a) => a.id === "echo")!;
    await page.goto(`/c/${echo.dmId}`);
    await page.getByTestId("agent-menu").click();
    await page.getByTestId("edit-profile").click();
    const form = page.getByTestId("profile-form");
    await expect(form).toBeVisible();
    await expect(form.getByRole("heading", { level: 1 })).toContainText("的资料");
    await expect(page.getByTestId("profile-save")).toHaveText("保存");
    await expect(page.getByTestId("profile-save-why")).toHaveText("还没有任何修改。");
    await expect(page.getByTestId("profile-role")).toHaveAttribute("placeholder", "例如：文案");
    await expect(page.getByTestId("profile-team")).toHaveAttribute("placeholder", "例如：市场部");
    await expect(form).toContainText("联网访问（搜索和阅读网页）");
    await page.getByTestId("profile-web").check();
    await expect(page.getByTestId("web-warning")).toContainText("开放的互联网");
    await expect(page.getByTestId("profile-save-why")).toHaveText("请勾选“联网访问”下面的框再保存。");
    const text = await form.innerText();
    for (const e of ["Standing instructions", "Starting memory", "Short description", "Web access", "Its own browser", "What it can use", "The job", "Save", "Cancel"]) expect(text).not.toContain(e);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`d140-profile-zh-${w}.png`), fullPage: true });
  });
}
