import { expect, test, type Page, type Route } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #642 slice 2 on the page (Author: automapal-orcie-fe-4; Forget: automapal-orcie-fe-2): the connectors half of the agent's "Skills and connectors" section
// and Settings → Connectors, at 1280 and 390, in English and 简体中文. The MCP routes (GET /api/local/mcp, POST
// /api/mcp-connectors/:name/refresh, PUT /api/agents/:id/mcp-connectors, DELETE /api/local/mcp/:server) and the vault list are fed from here: the test server
// has no Claude Code settings or MCP server to read. Echo is shown as a container agent on the Claude Code runner, which is the
// only kind that gets connectors. Everything else is the real app.
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const tools = [
  { name: "create_issue", description: "Create an issue in a team", annotations: { destructiveHint: true } },
  { name: "search_issues", description: "Search issues by text", annotations: { readOnlyHint: true } },
];
const servers = [
  { name: "linear", transport: "http", host: "mcp.linear.app", envNames: [], headerNames: ["Authorization"], source: { kind: "user" } },
  { name: "files", transport: "stdio", envNames: ["ROOT_DIR"], headerNames: [], source: { kind: "user" }, refused: "it runs a command on your computer" },
];
const vault = { entries: [{ id: "v_linearkey01", service: "linear", account: "me@example.com", grantedTo: [], kind: "login" }] };

async function mockMcp(page: Page) {
  const state = { connected: false, picked: [] as { server: string; tools: string[] }[], refreshBody: "", putBody: "", deletes: [] as string[], deleteStatus: 204 };
  const conn = () => ({ name: "linear", host: "mcp.linear.app", headers: { Authorization: { entry: "v_linearkey01", bearer: true } }, tools, refreshedAt: new Date().toISOString() });
  await page.route(/\/api\/agents(\?|$)/, async (r: Route) => {
    const res = await r.fetch();
    const body = (await res.json()) as { agents: { id: string; kind: string; providerId: string }[] };
    for (const a of body.agents) if (a.id === "echo") { a.kind = "container"; a.providerId = "claude"; }
    await r.fulfill({ response: res, json: body });
  });
  await page.route(/\/api\/vault(\?|$)/, (r) => r.fulfill({ json: vault }));
  await page.route(/\/api\/local\/mcp(\?|$)/, (r) => r.fulfill({ json: {
    servers, connectors: state.connected ? [conn()] : [],
    // Only echo has picks: the test server also has agents other specs hired, and Settings asks for each one. [automapal-orcie-frontend]
    ...(new URL(r.request().url()).searchParams.get("agentId") ? { picked: new URL(r.request().url()).searchParams.get("agentId") === "echo" ? state.picked : [] } : {}),
  } }));
  await page.route(/\/api\/mcp-connectors\/linear\/refresh$/, (r) => { state.refreshBody = r.request().postData() ?? ""; state.connected = true; return r.fulfill({ json: { ...conn(), dropped: [] } }); });
  await page.route(/\/api\/agents\/echo\/mcp-connectors$/, (r) => {
    state.putBody = r.request().postData() ?? "";
    state.picked = (JSON.parse(state.putBody) as { connectors: { server: string; tools: string[] }[] }).connectors;
    return r.fulfill({ json: { connectors: state.picked } });
  });
  // Forget: 204 with no body when it drops the connector, 404 when it is already gone (either way the server has no linear now).
  await page.route(/\/api\/local\/mcp\/[^/?]+$/, (r) => {
    state.deletes.push(`${r.request().method()} ${new URL(r.request().url()).pathname}`);
    state.connected = false; state.picked = [];
    return state.deleteStatus === 204 ? r.fulfill({ status: 204 }) : r.fulfill({ status: 404, json: { error: "not_found" } });
  });
  return state;
}

for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  for (const zh of [false, true]) {
    const L = zh
      ? { title: "连接器", stdio: "本地命令", claudeAi: "claude.ai", mapAll: "为每个请求头选好条目后才能连接。", ro: "只读", destructive: "可能修改或删除内容", saved: "下一轮就能用这些工具", usedBy: "使用者：echo", removed: "已从所有智能体移除 linear。", forgotten: "已忘记 linear。", gone: "linear 已经被忘记了。列表现在是最新的。" }
      : { title: "Connectors", stdio: "Local command", claudeAi: "claude.ai", mapAll: "Pick an entry for every header to connect.", ro: "read only", destructive: "can change or delete things", saved: "gets these tools at its next turn", usedBy: "Used by: echo", removed: "linear is removed from every agent.", forgotten: "linear is forgotten.", gone: "linear was already forgotten. The list is up to date now." };
    test(`connectors: agent section and Settings at ${w}${zh ? " in 简体中文" : ""}`, async ({ page }, info) => {
      await signInAsOwner(page.request);
      await page.setViewportSize({ width: w, height: h });
      if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
      const state = await mockMcp(page);
      const { agents } = (await (await page.request.get("/api/agents")).json()) as { agents: { id: string; dmId: string }[] };
      await page.goto(`/c/${agents.find((a) => a.id === "echo")!.dmId}`);
      await page.getByTestId("agent-menu").click();
      await page.getByTestId("edit-profile").click();

      const section = page.getByTestId("connectors");
      await expect(section.getByRole("heading", { name: L.title })).toBeVisible();
      await expect(section.getByTestId("connectors-claudeai")).toContainText(L.claudeAi);
      const files = section.locator('[data-testid="connector"][data-name="files"]');
      await expect(files.getByTestId("connector-meta")).toContainText(L.stdio);
      await expect(files.getByTestId("connector-refused")).toBeVisible();
      await expect(files.getByTestId("connector-connect")).toHaveCount(0);

      const linear = section.locator('[data-testid="connector"][data-name="linear"]');
      await expect(linear.getByTestId("connector-meta")).toContainText("mcp.linear.app");
      await expect(linear.getByTestId("connector-connect")).toBeDisabled();
      await expect(linear.getByTestId("connector-unmapped")).toHaveText(L.mapAll);
      if (zh || w !== 1280) {
        // #94: the 简体中文 and 390 variants check text and layout only; the full flow runs once, in English at 1280.
        // Settings → Connectors opens straight on a connected linear that echo uses. [automapal-orcie-frontend]
        expect(await noOverflow(page)).toBe(0);
        await section.screenshot({ path: info.outputPath(`p642-connectors-${w}${zh ? "-zh" : ""}.png`) });
        state.connected = true; state.picked = [{ server: "linear", tools: ["search_issues"] }];
        await page.goto("/settings/connectors");
        await expect(page.locator('[data-testid="connectors-settings-row"][data-name="linear"]').getByTestId("connectors-settings-users")).toHaveText(L.usedBy);
        expect(await noOverflow(page)).toBe(0);
        await page.screenshot({ path: info.outputPath(`p642-settings-${w}${zh ? "-zh" : ""}.png`), fullPage: true });
        return;
      }
      await linear.getByTestId("connector-entry").selectOption("v_linearkey01");
      await linear.getByTestId("connector-bearer").check();
      await linear.getByTestId("connector-connect").click();
      // Every tool starts unticked; ticks are per tool.
      const picks = linear.getByTestId("connector-tool-pick");
      await expect(picks).toHaveCount(2);
      for (const p of await picks.all()) await expect(p).not.toBeChecked();
      expect(JSON.parse(state.refreshBody)).toEqual({ secrets: { Authorization: { entry: "v_linearkey01", bearer: true } } });
      await expect(linear.locator('[data-testid="connector-tool"][data-name="create_issue"]')).toContainText(L.destructive);
      await expect(linear.locator('[data-testid="connector-tool"][data-name="search_issues"]')).toContainText(L.ro);
      await expect(section.getByTestId("connectors-save")).toHaveCount(0);
      await linear.locator('[data-testid="connector-tool"][data-name="search_issues"]').getByTestId("connector-tool-pick").check();
      expect(await noOverflow(page)).toBe(0);
      await section.screenshot({ path: info.outputPath(`p642-connectors-${w}${zh ? "-zh" : ""}.png`) });
      await section.getByTestId("connectors-save").click();
      await expect(section.getByTestId("connectors-saved")).toContainText(L.saved);
      expect(JSON.parse(state.putBody)).toEqual({ connectors: [{ server: "linear", tools: ["search_issues"] }] });

      // Settings → Connectors: who uses it, and remove from every agent.
      await page.goto("/settings/connectors");
      const row = page.locator('[data-testid="connectors-settings-row"][data-name="linear"]');
      await expect(row.getByTestId("connectors-settings-users")).toHaveText(L.usedBy);
      expect(await noOverflow(page)).toBe(0);
      await page.screenshot({ path: info.outputPath(`p642-settings-${w}${zh ? "-zh" : ""}.png`), fullPage: true });
      await row.getByTestId("connectors-settings-remove").click();
      await row.getByTestId("connectors-settings-confirm-yes").click();
      await expect(page.getByTestId("connectors-settings-note")).toHaveText(L.removed);
      expect(JSON.parse(state.putBody)).toEqual({ connectors: [] });
      expect(await noOverflow(page)).toBe(0);

      // Forget [automapal-orcie-fe-2]: a confirm step first; Cancel sends nothing.
      await row.getByTestId("connectors-settings-forget").click();
      const card = row.getByTestId("connectors-settings-forget-confirm");
      await expect(card).toBeVisible();
      expect(await noOverflow(page)).toBe(0);
      await card.screenshot({ path: info.outputPath(`p642-forget-confirm-${w}${zh ? "-zh" : ""}.png`) });
      await card.getByTestId("connectors-settings-forget-no").click();
      await expect(card).toHaveCount(0);
      expect(state.deletes).toEqual([]);
      // Yes: DELETE /api/local/mcp/linear, 204, the row is gone and the note says so.
      await row.getByTestId("connectors-settings-forget").click();
      await card.getByTestId("connectors-settings-forget-yes").click();
      await expect(page.getByTestId("connectors-settings-note")).toHaveText(L.forgotten);
      await expect(row).toHaveCount(0);
      expect(state.deletes).toEqual(["DELETE /api/local/mcp/linear"]);
      // A stale list: linear is back on this page, but the server has already forgotten it (404). The list reloads and says so.
      state.connected = true; state.deleteStatus = 404;
      await page.reload();
      await row.getByTestId("connectors-settings-forget").click();
      await card.getByTestId("connectors-settings-forget-yes").click();
      await expect(page.getByTestId("connectors-settings-note")).toHaveText(L.gone);
      await expect(row).toHaveCount(0);
      await expect(page.getByTestId("connectors-settings-unserved")).toHaveCount(0);
      expect(state.deletes).toEqual(["DELETE /api/local/mcp/linear", "DELETE /api/local/mcp/linear"]);
      expect(await noOverflow(page)).toBe(0);
    });
  }
}

// #642 slice 3 (Author: automapal-orcie-fe-4): a local (stdio) server from the owner's Claude Code setup. The form shows the
// command it will approve, maps each setting to a vault entry (never a value) and connects through the agent's container.
for (const [w, h, zh] of [[1280, 800, false], [390, 844, true]] as const) {
  test(`connectors: a local command connects with settings from the vault at ${w}${zh ? " in 简体中文" : ""}`, async ({ page }, info) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
    const L = zh ? { meta: "本地命令", cmd: "命令：", mapAll: "为每个设置选好条目后才能连接。" } : { meta: "Local command", cmd: "Command:", mapAll: "Pick an entry for every setting to connect." };
    const state = { connected: false, refreshBody: "" };
    const notes = { name: "notes", transport: "stdio", envNames: ["NOTES_KEY"], headerNames: [], source: { kind: "user" }, command: "npx", args: ["-y", "@acme/notes-mcp", "--label", "my notes"] };
    const conn = () => ({ name: "notes", host: "", transport: "stdio", command: "npx", args: notes.args, env: { NOTES_KEY: { entry: "v_linearkey01" } }, headers: {}, tools, refreshedAt: new Date().toISOString() });
    await page.route(/\/api\/agents(\?|$)/, async (r: Route) => {
      const res = await r.fetch();
      const body = (await res.json()) as { agents: { id: string; kind: string; providerId: string }[] };
      for (const a of body.agents) if (a.id === "echo") { a.kind = "container"; a.providerId = "claude"; }
      await r.fulfill({ response: res, json: body });
    });
    await page.route(/\/api\/vault(\?|$)/, (r) => r.fulfill({ json: vault }));
    await page.route(/\/api\/local\/mcp(\?|$)/, (r) => r.fulfill({ json: { servers: [notes], connectors: state.connected ? [conn()] : [], picked: [] } }));
    await page.route(/\/api\/mcp-connectors\/notes\/refresh$/, (r) => { state.refreshBody = r.request().postData() ?? ""; state.connected = true; return r.fulfill({ json: { ...conn(), dropped: [] } }); });
    const { agents } = (await (await page.request.get("/api/agents")).json()) as { agents: { id: string; dmId: string }[] };
    await page.goto(`/c/${agents.find((a) => a.id === "echo")!.dmId}`);
    await page.getByTestId("agent-menu").click();
    await page.getByTestId("edit-profile").click();

    const row = page.getByTestId("connectors").locator('[data-testid="connector"][data-name="notes"]');
    await expect(row.getByTestId("connector-meta")).toContainText(L.meta);
    await expect(row.getByTestId("connector-command")).toHaveText(`${L.cmd} npx -y @acme/notes-mcp --label "my notes"`);
    await expect(row.getByTestId("connector-local")).toBeVisible();
    await expect(row.getByTestId("connector-bearer")).toHaveCount(0);
    await expect(row.getByTestId("connector-unmapped")).toHaveText(L.mapAll);
    await row.getByTestId("connector-entry").selectOption("v_linearkey01");
    await row.getByTestId("connector-connect").click();
    await expect(row.getByTestId("connector-tool-pick")).toHaveCount(2);
    expect(JSON.parse(state.refreshBody)).toEqual({ secrets: { NOTES_KEY: { entry: "v_linearkey01" } }, agentId: "echo" });
    await expect(row.getByTestId("connector-local")).toHaveCount(0);
    expect(await noOverflow(page)).toBe(0);
    await row.screenshot({ path: info.outputPath(`p642-local-${w}${zh ? "-zh" : ""}.png`) });
  });
}

test("the connectors section is hidden when the server has no connector routes", async ({ page }) => {
  await signInAsOwner(page.request);
  await page.route(/\/api\/agents(\?|$)/, async (r) => {
    const res = await r.fetch();
    const body = (await res.json()) as { agents: { id: string; kind: string; providerId: string }[] };
    for (const a of body.agents) if (a.id === "echo") { a.kind = "container"; a.providerId = "claude"; }
    await r.fulfill({ response: res, json: body });
  });
  await page.route(/\/api\/local\/mcp(\?|$)/, (r) => r.fulfill({ status: 404, json: { error: "missing" } }));
  const { agents } = (await (await page.request.get("/api/agents")).json()) as { agents: { id: string; dmId: string }[] };
  await page.goto(`/c/${agents.find((a) => a.id === "echo")!.dmId}`);
  await page.getByTestId("agent-menu").click();
  const asked = page.waitForResponse(/\/api\/local\/mcp\?agentId=echo/);
  await page.getByTestId("edit-profile").click();
  await asked;
  await expect(page.getByTestId("profile-form")).toBeVisible();
  await expect(page.getByTestId("connectors")).toHaveCount(0);
});
