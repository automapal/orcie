import { expect, test, type Page, type Route } from "@playwright/test";
import type { SkillView } from "@orcie/contract";
import { signInAsOwner } from "./helpers";
import { contrastOf } from "./contrast";

// [automapal-orcie-frontend] #642: Settings → Skills, the owner's existing Claude Code skills and MCP servers and which agents
// use each, in English and 简体中文, at 1280 and 390, light and dark. The test server has no Claude Code setup to read, so
// GET /api/local/skills and /api/local/mcp are fed from here; echo is shown as a container agent on the Claude Code runner.
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const long = "Reviews a pull request end to end: reads the diff, runs the tests, checks the docs and the changelog, and writes one comment per finding with a suggested fix and a link to the line it is about.";
// [automapal-orcie-fe-3] #822: typed by the contract, so a refusedCode the server never sends is a type error.
const skills: readonly SkillView[] = [
  { name: "review-pr", source: { kind: "user" }, description: long, files: 3, bytes: 5120 },
  { name: "deploy", source: { kind: "plugin", plugin: "ops-tools" }, description: "Ships it", files: 1, bytes: 900 },
  { name: "huge", source: { kind: "user" }, description: "", files: 900, bytes: 90_000_000, refused: "too big", refusedCode: "too_large" },
];
const servers = [
  { name: "linear", transport: "http", host: "mcp.linear.app", envNames: [], headerNames: ["Authorization"], source: { kind: "user" } },
  { name: "files", transport: "stdio", command: "npx", args: ["-y", "@example/files-mcp-server-with-a-long-name"], envNames: ["ROOT_DIR"], headerNames: [], source: { kind: "user" } },
];
const conn = { name: "linear", host: "mcp.linear.app", headers: {}, tools: [{ name: "search", description: "" }], refreshedAt: new Date().toISOString() };

async function mock(page: Page, skillsFail: () => boolean = () => false) {
  await page.route(/\/api\/agents(\?|$)/, async (r: Route) => {
    const res = await r.fetch();
    const body = (await res.json()) as { agents: { id: string; kind: string; providerId: string }[] };
    for (const a of body.agents) if (a.id === "echo") { a.kind = "container"; a.providerId = "claude"; }
    await r.fulfill({ response: res, json: body });
  });
  // Only echo has picks: the test server also has agents other specs hired.
  const isEcho = (r: Route) => new URL(r.request().url()).searchParams.get("agentId") === "echo";
  await page.route(/\/api\/local\/skills(\?|$)/, (r) => skillsFail() ? r.fulfill({ status: 500, json: { error: "boom" } }) : r.fulfill({ json: { skills, picked: isEcho(r) ? ["review-pr"] : [], folders: [] } }));
  await page.route(/\/api\/local\/mcp(\?|$)/, (r) => r.fulfill({ json: {
    servers, connectors: [conn],
    ...(new URL(r.request().url()).searchParams.get("agentId") ? { picked: isEcho(r) ? [{ server: "linear", tools: ["search"] }] : [] } : {}),
  } }));
}

for (const locale of ["en", "zh-CN"] as const) for (const width of [1280, 390] as const) for (const scheme of ["light", "dark"] as const) {
  const zh = locale === "zh-CN";
  const tag = `${locale}-${width}-${scheme}`;
  const L = zh
    ? { nav: "技能", refused: "无法复制：体积太大", usedBy: "使用者：echo", unused: "没有智能体在用。", secrets: "需要：Authorization", notConnected: "未连接。请在智能体的资料页里连接。" }
    : { nav: "Skills", refused: "Can't be copied: it's too large", usedBy: "Used by: echo", unused: "No agent uses it.", secrets: "Asks for: Authorization", notConnected: "Not connected. Connect it from an agent's profile." };
  test(`Settings → Skills at ${tag}`, async ({ page }, info) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 800 });
    await page.emulateMedia({ colorScheme: scheme });
    if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
    await mock(page);
    await page.goto("/settings/skills");
    const row = (testid: string, name: string) => page.locator(`[data-testid="${testid}"][data-name="${name}"]`);
    await expect(row("skills-settings-row", "review-pr").getByTestId("skills-settings-users")).toHaveText(L.usedBy);
    await expect(row("skills-settings-row", "deploy").getByTestId("skills-settings-users")).toHaveText(L.unused);
    await expect(row("skills-settings-row", "deploy").getByTestId("skills-settings-meta")).toContainText("ops-tools");
    await expect(row("skills-settings-row", "huge").getByTestId("skills-settings-refused")).toHaveText(L.refused);
    await expect(row("skills-settings-mcp-row", "linear").getByTestId("skills-settings-mcp-users")).toHaveText(L.usedBy);
    await expect(row("skills-settings-mcp-row", "linear").getByTestId("skills-settings-mcp-secrets")).toHaveText(L.secrets);
    await expect(row("skills-settings-mcp-row", "files").getByTestId("skills-settings-mcp-users")).toHaveText(L.notConnected);
    if (width === 1280) await expect(page.getByTestId("settings-nav-skills")).toContainText(L.nav);
    // The long description is cut, with a control to show it all.
    const desc = row("skills-settings-row", "review-pr").getByTestId("skills-settings-desc");
    await expect(desc).toBeVisible();
    expect(await noOverflow(page)).toBeLessThanOrEqual(0);
    for (const el of [
      row("skills-settings-row", "review-pr").locator("strong"),
      row("skills-settings-row", "review-pr").getByTestId("skills-settings-users"),
      row("skills-settings-row", "huge").getByTestId("skills-settings-refused"),
      row("skills-settings-mcp-row", "files").getByTestId("skills-settings-mcp-meta"),
      row("skills-settings-mcp-row", "files").getByTestId("skills-settings-mcp-users"),
    ]) {
      const c = await contrastOf(el);
      expect(c, `contrast of ${await el.textContent()}`).not.toBeNull();
      expect(c!.ratio, `contrast of ${await el.textContent()}`).toBeGreaterThanOrEqual(4.5);
    }
    if (zh) expect((await page.getByTestId("skills-settings-noagent").count())).toBe(0);
    await page.screenshot({ path: info.outputPath(`p642-skills-settings-${tag}.png`), fullPage: true });
  });
}

// [automapal-orcie-fe-3] #822: the load error says what failed and Try again once (no space before 重试), and after Try again
// by keyboard focus lands on the next thing shown (Try again again, then the heading), never the page.
for (const locale of ["en", "zh-CN"] as const) {
  const zh = locale === "zh-CN";
  test(`Settings → Skills load error and Try again focus at ${locale}-390`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: 390, height: 844 });
    if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
    let fails = 2;
    await mock(page, () => fails > 0);
    await page.goto("/settings/skills");
    const error = page.getByTestId("skills-settings-error"), retry = page.getByTestId("skills-settings-retry");
    await expect(error).toHaveText(zh ? "没能读取你的技能和 MCP 服务器。重试" : "Couldn't read your skills and MCP servers. Try again");
    fails = 1;
    await retry.focus();
    await page.keyboard.press("Enter");
    await expect(retry).toBeFocused();
    fails = 0;
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("skills-settings-list")).toBeVisible();
    await expect(page.getByTestId("skills-settings-heading")).toBeFocused();
    // The next Tab goes on into the page, not back to the top.
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => !!document.activeElement?.closest("[data-testid='skills-settings-list'], [data-testid='skills-settings-mcp-list']"))).toBe(true);
    expect(await noOverflow(page)).toBeLessThanOrEqual(0);
  });
}
