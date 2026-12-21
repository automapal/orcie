import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #474 slice 2 web, on stubs from be/474-server-2: a signed-out provider account notice names the agent and the account in
// en and zh-CN with the sign-in action (Settings → AI providers), and agent usage rows name the account that ran.
// Author: automapal-orcie-fe-4 [automapal-orcie-fe-4].
const account = (id: string, label: string, signedIn: boolean) =>
  ({ id, providerId: "claude", label, signedIn, kind: "oauth", addedAt: "2026-12-20T00:00:00Z" });
const ACCOUNTS = [account("default", "Default", true), account("acct_work", "Work", false)];
const tokens = { inputTokens: 100, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 50, legacyTokens: 150, pricedTokens: 150, estTurns: 0 };
const USAGE = {
  range: "today", since: "2026-12-14", pricesDate: "2026-12-14",
  people: [{ key: "p_owner", name: "Owner", turns: 1, ...tokens, included: true }],
  agents: [{ key: "a_ada", name: "Ada", turns: 2, ...tokens, included: true, ranProviderId: "claude", providerAccountId: "acct_work" }],
  pairs: [{ person: "p_owner", agent: "a_ada", turns: 1, ...tokens }],
};
const noticeFor = (conversationId: string, agentId: string) => ({
  conversationId, seq: 1, senderId: "system", senderName: "System", senderRole: "system",
  text: "Ada cannot answer: its AI provider account is signed out.", createdAt: "2026-12-21T10:00:00Z", attachments: [],
  noticeCode: "provider_signed_out", noticeReason: "turn.provider_signed_out",
  noticeParams: { agent: "Ada", provider: "claude" }, noticeAgentId: agentId,
});

for (const loc of ["en", "zh-CN"] as const) for (const [width, height] of [[1280, 800], [390, 844]] as const) {
  test(`signed-out account notice names agent and account (${loc} ${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await signInAsOwner(page.request);
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), loc);
    const agents = ((await (await page.request.get("/api/agents")).json()) as { agents: Array<Record<string, unknown>> }).agents;
    const hr = agents.find((a) => a.role === "hr")!;
    hr.providerId = "claude";
    hr.providerAccountId = "acct_work";
    await page.route("**/api/agents", async (route) => {
      if (route.request().method() !== "GET" || new URL(route.request().url()).search) return route.fallback();
      await route.fulfill({ json: { agents } });
    });
    await page.route("**/api/providers/claude/accounts", (route) => route.fulfill({ json: { accounts: ACCOUNTS } }));
    await page.route(`**/api/conversations/${String(hr["dmId"])}/messages*`, (route) => route.fulfill({ json: { messages: [noticeFor(String(hr["dmId"]), String(hr["id"]))] } }));
    await page.goto(`/c/${String(hr["dmId"])}`);
    const text = loc === "zh-CN" ? "Ada 无法回复：它的 Claude 账号 Work 已退出登录。" : "Ada cannot answer: its Claude account Work is signed out.";
    await expect(page.getByText(text)).toBeVisible();
    const action = page.getByTestId("notice-action");
    await expect(action).toHaveText(loc === "zh-CN" ? "在设置中重新登录" : "Sign in again in Settings");
    await expect(action).toHaveAttribute("data-kind", "settings");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath(`signed-out-account-${loc}-${width}.png`) });
    if (width === 1280) {
      await action.click();
      await expect(page.getByTestId("providers-section")).toBeVisible();
    }
  });

  test(`usage row names the account that ran (${loc} ${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await signInAsOwner(page.request);
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), loc);
    await page.route("**/api/usage?*", (route) => route.fulfill({ json: USAGE }));
    await page.route("**/api/providers/claude/accounts", (route) => route.fulfill({ json: { accounts: ACCOUNTS } }));
    await page.goto("/settings/usage");
    const sec = page.getByTestId("usage-section");
    await expect(sec.getByTestId("usage-account")).toHaveText(loc === "zh-CN" ? "账号：Work" : "Account: Work");
    await expect(sec.getByTestId("usage-agents-row")).toContainText("Ada");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await sec.screenshot({ path: test.info().outputPath(`usage-account-${loc}-${width}.png`) });
  });
}
