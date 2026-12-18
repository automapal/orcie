import { expect, test } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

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

// The person's language on the server (backend-dev-2's 26521c9c): chosen in Settings → Account, a browser with no choice of
// its own starts in it.
test("the language chosen in Settings follows the person to a fresh browser", async ({ page, browser }) => {
  const s = await signInAsOwner(page.request);
  await page.goto("/settings/account");
  const saved = page.waitForResponse((r) => r.url().endsWith("/api/me") && r.request().method() === "PATCH");
  await page.getByTestId("settings-language").selectOption("zh-CN");
  expect((await saved).status()).toBe(200);
  await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
  const fresh = await browser.newContext({ storageState: { cookies: await page.context().cookies(), origins: [] } });
  const p2 = await fresh.newPage();
  await p2.goto("/");
  await expect(p2.locator("html")).toHaveAttribute("lang", "zh-CN");
  expect(await p2.evaluate(() => localStorage.getItem("orcie.locale"))).toBeNull(); // adopted, not stored
  await fresh.close();
  // Back to English for the other specs on this server.
  await page.request.patch("/api/me", { data: { locale: "en" }, headers: { [CSRF]: s.csrfToken } });
});

for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`the language picker in Settings → Account at ${w}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    await page.goto("/settings/account");
    const pick = page.getByTestId("settings-language");
    await expect(pick).toBeVisible();
    await expect(pick.locator("option")).toHaveText(["English", "简体中文"]);
    const box = (await pick.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(w);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath(`d140-settings-language-${w}.png`) });
  });
}

// D140 screens (commander's list): first-run setup and the DM composer in Simplified Chinese, at 1280 and 390.
for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`first-run setup and the chat composer in Chinese at ${w}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.addInitScript(() => { window.localStorage.setItem("orcie.locale", "zh-CN"); });
    await page.setViewportSize({ width: w, height: h });
    const noSideways = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    {
      await page.goto("/");
      // On a phone Home is the sidebar; its "Get started" row opens the checklist (gone once every step is done).
      if (w === 390) { await expect(page.getByTestId("gs-phone")).toBeVisible(); await page.getByTestId("gs-phone").click(); }
      const gs = page.getByTestId("get-started");
      await expect(gs).toBeVisible();
      await expect(gs.getByRole("heading", { level: 1 })).toHaveText(/(欢迎使用 Orcie|一切就绪)$/);
      await expect(gs.getByRole("list", { name: "提示" })).toContainText("搜索对话");
      await expect(gs).toContainText("DeepSeek");
      await noSideways();
      await page.screenshot({ path: test.info().outputPath(`d140-get-started-zh-${w}.png`), fullPage: true });
    }
    await page.goto("/c/dm-echo");
    const input = page.getByTestId("composer-input");
    await expect(input).toHaveAttribute("placeholder", w === 1280 ? /^发消息到 / : "发消息");
    await expect(page.getByTestId("composer-send")).toHaveAttribute("aria-label", "发送");
    await expect(page.getByTestId("message-list")).toHaveAttribute("aria-label", "消息");
    await expect(page.getByTestId("conversation-status")).toContainText(/空闲|正在工作|已暂停|未登录/);
    if (w === 1280) await expect(page.getByTestId("header-restart")).toHaveText("重启");
    if (w === 1280) await expect(page.getByTestId("open-home")).toHaveText("首页");
    if (w === 1280) await expect(page.getByTestId("pause-all")).toHaveText("全部暂停");
    const text = `你好 ${w} ${Date.now()}`;
    await input.fill(text);
    await page.getByTestId("composer-send").click();
    await expect(page.getByTestId("message-list")).toContainText(text);
    await expect(page.getByTestId("message-list").getByRole("separator").first()).toHaveText(/^(今天|昨天|.+日.*)$/);
    await expect(page.getByTestId("copy-text").first()).toHaveText("复制文字", { useInnerText: false });
    await noSideways();
    await page.screenshot({ path: test.info().outputPath(`d140-chat-zh-${w}.png`) });
  });
}

// D140 Settings shell (commander's list): the title, the section nav and a section's title in Chinese, at 1280 and 390.
for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`the Settings title and sections in Chinese at ${w}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.addInitScript(() => { window.localStorage.setItem("orcie.locale", "zh-CN"); });
    await page.setViewportSize({ width: w, height: h });
    await page.goto("/settings");
    await expect(page.locator(".settings-title")).toHaveText("设置");
    await expect(page.getByTestId("settings-nav-account").locator(".settings-nav-label")).toHaveText("账户和登录");
    await expect(page.getByTestId("settings-nav-system").locator(".settings-nav-label")).toHaveText("系统");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath(`d140-settings-nav-zh-${w}.png`), fullPage: true });
    await page.goto("/settings/system");
    await expect(page.getByTestId("settings-section-system").getByRole("heading", { name: "关于" })).toBeVisible();
    await expect(page.getByTestId("doctor-run")).toHaveText(/^(再运行一次|正在检查…)$/);
    if (w === 390) await expect(page.getByTestId("settings-title-section")).toHaveText("系统");
    await page.screenshot({ path: test.info().outputPath(`d140-settings-system-zh-${w}.png`), fullPage: true });
  });
}

// D140 (commander's list): Needs you, Tasks, Reminders, People and Passwords in Chinese, at 1280 and 390.
const ZH_PAGES = [["/needs", "needs-page", "待你处理"], ["/tasks", "tasks-page", "任务"], ["/reminders", "reminders-page", "提醒"],
  ["/people", "people-page", "成员"], ["/settings/passwords", "passwords-page", "密码"]] as const;
for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`Needs you, Tasks, Reminders, People and Passwords in Chinese at ${w}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.addInitScript(() => { window.localStorage.setItem("orcie.locale", "zh-CN"); });
    await page.setViewportSize({ width: w, height: h });
    for (const [path, testId, title] of ZH_PAGES) {
      await page.goto(path);
      const p = page.getByTestId(testId);
      await expect(p).toBeVisible();
      await expect(p.getByRole("heading", { level: 1 })).toContainText(title);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), path).toBeLessThanOrEqual(0);
      await page.screenshot({ path: test.info().outputPath(`d140-${testId}-zh-${w}.png`), fullPage: true });
    }
  });
}

// D140: the rest of Settings (agents, safety, connections, export and import) in Chinese, at 1280 and 390.
for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`the Settings sections in Chinese at ${w}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.addInitScript(() => { window.localStorage.setItem("orcie.locale", "zh-CN"); });
    await page.setViewportSize({ width: w, height: h });
    for (const id of ["agents", "safety", "connections", "export"] as const) {
      await page.goto(`/settings/${id}`);
      const s = page.getByTestId(`settings-section-${id}`);
      await expect(s).toBeVisible();
      await expect(s).toContainText(/\p{Script=Han}{4}/u);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), id).toBeLessThanOrEqual(0);
      await page.screenshot({ path: test.info().outputPath(`d140-settings-${id}-zh-${w}.png`), fullPage: true });
    }
  });
}

// D140d (commander on 16f63e21): failing doctor rows in Chinese. GET /api/doctor is mocked with rows in the server's shape
// (packages/server/src/domain/doctor.ts): no provider signed in, an agent whose container didn't start, a low disk, and a
// CLI-style row with no code, which keeps the server's English.
const FAILING_DOCTOR = { checks: [
  { id: "providers", code: "providers.none_signed_in", name: "AI providers", level: "fail", detail: "none signed in, so no agent can answer", fix: "Sign in under Settings → AI providers.", action: "providers" },
  { id: "agents", code: "agents.start_failed", params: { agents: ["echo"] }, name: "Agents", level: "fail", detail: "the agent's container didn't start for echo", fix: "Restart the agent. If it still doesn't start, see `orcie logs`.", action: "restart-agents", agentIds: ["a1"] },
  { id: "disk", code: "disk.free", params: { gb: 1.4 }, name: "Disk", level: "fail", detail: "1.4 GB free for the data folder", fix: "Free some disk space; agents and their browsers write under the data folder." },
  { id: "server-build", name: "Agent image", level: "warn", detail: "older than this Orcie", fix: "Run `orcie upgrade`." },
] };
for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`failing doctor rows in Chinese at ${w}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.addInitScript(() => { window.localStorage.setItem("orcie.locale", "zh-CN"); });
    await page.route("**/api/doctor", (route) => route.fulfill({ json: FAILING_DOCTOR }));
    await page.setViewportSize({ width: w, height: h });
    await page.goto("/settings/system");
    const problems = page.getByTestId("doctor-problems");
    await expect(problems).toBeVisible();
    await expect(problems.getByTestId("doctor-check")).toHaveCount(4);
    await expect(problems.locator('[data-id="providers"]')).toContainText("没有登录任何 AI 服务商，所以没有智能体能回复");
    await expect(problems.locator('[data-id="providers"]')).toContainText("请在“设置 → AI 服务商”中登录。");
    await expect(problems.locator('[data-id="agents"]')).toContainText("智能体echo 的智能体容器没有启动");
    await expect(problems.locator('[data-id="disk"]')).toContainText("数据文件夹还有 1.4 GB 可用空间");
    await expect(problems.locator('[data-id="server-build"]')).toContainText("older than this Orcie"); // no code: the server's English
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath(`d140d-doctor-failing-zh-${w}.png`), fullPage: true });
  });
}
