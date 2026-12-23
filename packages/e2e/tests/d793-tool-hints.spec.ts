import { expect, test, type Route } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #793 [automapal-orcie-fe-3]: a connector tool's risk hint ("read only", "can change or delete things") sits with its tool, its
// left edge lined up with the description and past the checkbox, at 1280 and 390, in English and 简体中文. GET /api/local/mcp and
// the vault list are fed from here (the test server has no MCP server); echo is shown as a container agent on the Claude Code
// runner, with linear already connected. Everything else is the real app.
const tools = [
  { name: "create_issue", description: "Create an issue in a team", annotations: { destructiveHint: true } },
  { name: "search_issues", description: "Search issues by text", annotations: { readOnlyHint: true } },
];
const servers = [{ name: "linear", transport: "http", host: "mcp.linear.app", envNames: [], headerNames: ["Authorization"], source: { kind: "user" } }];
const conn = { name: "linear", host: "mcp.linear.app", headers: { Authorization: { entry: "v_linearkey01", bearer: true } }, tools, refreshedAt: new Date().toISOString() };
const vault = { entries: [{ id: "v_linearkey01", service: "linear", account: "me@example.com", grantedTo: [], kind: "login" }] };

for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  for (const zh of [false, true]) {
    const L = zh ? { ro: "只读", destructive: "可能修改或删除内容" } : { ro: "read only", destructive: "can change or delete things" };
    test(`connector tool hints line up with the description at ${w}${zh ? " in 简体中文" : ""}`, async ({ page }) => {
      await signInAsOwner(page.request);
      await page.setViewportSize({ width: w, height: h });
      if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
      await page.route(/\/api\/agents(\?|$)/, async (r: Route) => {
        const res = await r.fetch();
        const body = (await res.json()) as { agents: { id: string; kind: string; providerId: string }[] };
        for (const a of body.agents) if (a.id === "echo") { a.kind = "container"; a.providerId = "claude"; }
        await r.fulfill({ response: res, json: body });
      });
      await page.route(/\/api\/vault(\?|$)/, (r) => r.fulfill({ json: vault }));
      await page.route(/\/api\/local\/mcp(\?|$)/, (r) => r.fulfill({ json: { servers, connectors: [conn], picked: [] } }));
      const { agents } = (await (await page.request.get("/api/agents")).json()) as { agents: { id: string; dmId: string }[] };
      await page.goto(`/c/${agents.find((a) => a.id === "echo")!.dmId}`);
      await page.getByTestId("agent-menu").click();
      await page.getByTestId("edit-profile").click();

      const linear = page.getByTestId("connectors").locator('[data-testid="connector"][data-name="linear"]');
      for (const [name, hint] of [["create_issue", L.destructive], ["search_issues", L.ro]] as const) {
        const tool = linear.locator(`[data-testid="connector-tool"][data-name="${name}"]`);
        await expect(tool.getByTestId("connector-tool-hints")).toHaveText(hint);
        const hintBox = (await tool.getByTestId("connector-tool-hints").boundingBox())!;
        const descBox = (await tool.getByTestId("connector-tool-desc").boundingBox())!;
        const pickBox = (await tool.getByTestId("connector-tool-pick").boundingBox())!;
        // Same left edge as the description, and past the checkbox (not at the item's left edge).
        expect(Math.abs(hintBox.x - descBox.x)).toBeLessThanOrEqual(1);
        expect(hintBox.x).toBeGreaterThanOrEqual(pickBox.x + pickBox.width);
        // Between the tool name and its description.
        expect(hintBox.y).toBeGreaterThanOrEqual(pickBox.y);
        expect(hintBox.y + hintBox.height).toBeLessThanOrEqual(descBox.y + 1);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    });
  }
}
