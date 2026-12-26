import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// QA-1 of #1428 [automapal-orcie-fe-4]: a ticked tool's who select sits at the left edge of that tool's hints and description
// (past the checkbox), so the select reads as that tool's. en + zh-CN, 1280 + 390.
// The MCP routes are fed from here, as in p311-connectors-section-a11y.
const tools = [
  { name: "create_issue", description: "Create an issue in a team", annotations: { destructiveHint: true } },
  { name: "search_issues", description: "Search issues by text", annotations: { readOnlyHint: true } },
];
const servers = [{ name: "linear", transport: "http", host: "mcp.linear.app", envNames: [], headerNames: ["Authorization"], source: { kind: "user" } }];
const conn = { name: "linear", host: "mcp.linear.app", headers: { Authorization: { entry: "v_linearkey01", bearer: true } }, tools, refreshedAt: new Date().toISOString() };
const picked = [{ server: "linear", tools: ["create_issue"], who: { create_issue: "owners" } }];
const vault = { entries: [{ id: "v_linearkey01", service: "linear", account: "me@example.com", grantedTo: [], kind: "login" }] };

async function mockMcp(page: Page) {
  await page.route(/\/api\/agents(\?|$)/, async (r) => {
    const res = await r.fetch();
    const body = (await res.json()) as { agents: { id: string; kind: string; providerId: string }[] };
    for (const a of body.agents) if (a.id === "echo") { a.kind = "container"; a.providerId = "claude"; }
    await r.fulfill({ response: res, json: body });
  });
  await page.route(/\/api\/vault(\?|$)/, (r) => r.fulfill({ json: vault }));
  await page.route(/\/api\/local\/mcp(\?|$)/, (r) => {
    const agentId = new URL(r.request().url()).searchParams.get("agentId");
    return r.fulfill({ json: { servers, connectors: [conn], ...(agentId ? { picked } : {}) } });
  });
  await page.route(/\/api\/agents\/[^/]+\/mcp(-connectors)?(\?|$)/, (r) => r.fulfill({ json: { connectors: picked } }));
}

for (const loc of ["en", "zh-CN"] as const) for (const [width, height] of [[1280, 800], [390, 844]] as const) {
  test(`who select lines up with its tool's hints in ${loc} at ${width}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, loc);
    await page.setViewportSize({ width, height });
    await mockMcp(page);
    const { agents } = (await (await page.request.get("/api/agents")).json()) as { agents: { id: string; dmId: string }[] };
    await page.goto(`/c/${agents.find((a) => a.id === "echo")!.dmId}`);
    await page.getByTestId("agent-menu").click();
    await page.getByTestId("edit-profile").click();
    const row = page.getByTestId("connector-tool").filter({ has: page.locator("code", { hasText: /^create_issue$/ }) });
    const who = row.locator(".connector-tool-who");
    await who.waitFor();
    const hints = (await row.getByTestId("connector-tool-hints").boundingBox())!;
    const desc = (await row.getByTestId("connector-tool-desc").boundingBox())!;
    const label = (await who.boundingBox())!;
    const select = (await who.locator("select").boundingBox())!;
    expect(Math.round(desc.x), "description at the hints' edge").toBe(Math.round(hints.x));
    expect(Math.round(label.x), "who label at the hints' edge").toBe(Math.round(hints.x));
    expect(Math.round(select.x), "who select at the hints' edge").toBe(Math.round(hints.x));
    expect(select.x + select.width, "select inside the viewport").toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  });
}
