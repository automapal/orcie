import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #285 [automapal-orcie-fe-3]: /needs and Settings → Connectors by keyboard, at 1280 and 390, in English and 简体中文.
// Each action leaves focus somewhere useful, the Needs tabs work with the arrow keys, and nothing scrolls sideways.
// The repo has no axe-core. If ORCIE_AXE names an axe.min.js file, each step is also checked with axe (WCAG 2.2 AA plus best
// practice) and must have 0 violations. Requests and MCP are mocked here, because the test server has neither.
// Motion off [automapal-orcie-frontend]: the selected tab's background fades in over .12s, and axe run mid-fade read the mix as low contrast.
test.use({ bypassCSP: true, reducedMotion: "reduce" });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
async function axeClean(page: Page, label: string) {
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (d: Document, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    const r = await w.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(v, label).toEqual([]);
}
const focused = (page: Page) => page.evaluate(() => {
  const e = document.activeElement as HTMLElement | null;
  const row = e?.closest("[data-id]")?.getAttribute("data-id");
  return `${e?.dataset.testid ?? e?.tagName.toLowerCase()}${e?.dataset.tab ? ":" + e.dataset.tab : ""}${row ? "@" + row : ""}`;
});
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const now = Date.now();
const iso = (m: number) => new Date(now + m * 60000).toISOString();
async function mockNeeds(page: Page) {
  const list: Record<string, unknown>[] = [
    { id: 11, agentId: "echo", conversationId: "x", kind: "approval", state: "open", urgency: "high", title: "Run the deploy", action: "deploy prod --force --all-regions-with-a-very-long-flag-name", options: ["approve", "deny"], tainted: true, createdAt: iso(-5), expiresAt: iso(600) },
    { id: 12, agentId: "echo", conversationId: "x", kind: "decision", state: "open", urgency: "normal", title: "Which colour?", body: "Pick one for the header", options: ["Blue", "Green"], createdAt: iso(-10) },
    { id: 13, agentId: "echo", conversationId: "x", kind: "input", state: "open", urgency: "low", title: "What is the staging URL?", createdAt: iso(-20) },
    { id: 14, agentId: "echo", conversationId: "x", kind: "password", state: "open", urgency: "normal", title: "Sign in to GitHub", site: "https://github.com", createdAt: iso(-30) },
  ];
  await page.route(/\/api\/requests(\?|$)/, (r: Route) => {
    const st = new URL(r.request().url()).searchParams.get("state") ?? "open";
    const rows = list.filter((q) => st === "history" ? !["open", "snoozed", "fyi"].includes(q.state as string) : q.state === st);
    return r.fulfill({ json: { requests: rows, openCount: list.filter((q) => q.state === "open").length } });
  });
  await page.route(/\/api\/requests\/\d+\/(answer|snooze|dismiss)$/, (r: Route) => {
    const [, id, what] = /\/(\d+)\/(\w+)$/.exec(new URL(r.request().url()).pathname)!;
    const q = list.find((x) => x.id === Number(id))!;
    Object.assign(q, what === "snooze" ? { state: "snoozed", snoozedUntil: iso(60) } : what === "dismiss" ? { state: "dismissed" } : { state: "answered", answer: JSON.parse(r.request().postData() ?? "{}").answer });
    return r.fulfill({ json: q });
  });
  await page.route(/\/api\/promises(\?|$)/, (r: Route) => r.fulfill({ json: { promises: [] } }));
}
async function mockMcp(page: Page) {
  const state = { connected: true, picked: [{ server: "linear", tools: ["search_issues"] }] as { server: string; tools: string[] }[] };
  const conn = (name: string) => ({ name, host: `mcp.${name}.app`, headers: {}, tools: [{ name: "search_issues" }], refreshedAt: new Date().toISOString() });
  await page.route(/\/api\/agents(\?|$)/, async (r: Route) => {
    const res = await r.fetch();
    const body = (await res.json()) as { agents: { id: string; kind: string; providerId: string }[] };
    for (const a of body.agents) if (a.id === "echo") { a.kind = "container"; a.providerId = "claude"; }
    await r.fulfill({ response: res, json: body });
  });
  await page.route(/\/api\/local\/mcp(\?|$)/, (r) => {
    const agent = new URL(r.request().url()).searchParams.get("agentId");
    return r.fulfill({ json: {
      servers: [], connectors: [...(state.connected ? [conn("linear")] : []), conn("notion-with-a-really-long-connector-name")],
      ...(agent ? { picked: agent === "echo" ? state.picked : [] } : {}),
    } });
  });
  await page.route(/\/api\/agents\/echo\/mcp-connectors$/, (r) => { state.picked = (JSON.parse(r.request().postData()!) as { connectors: typeof state.picked }).connectors; return r.fulfill({ json: { connectors: state.picked } }); });
  await page.route(/\/api\/local\/mcp\/[^/?]+$/, (r) => { state.connected = false; state.picked = []; return r.fulfill({ status: 204 }); });
}

for (const [w, h] of [[1280, 800], [390, 844]] as const) for (const zh of [false, true]) {
  const at = `at ${w}${zh ? " in 简体中文" : ""}`;
  const setUp = async (page: Page) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
  };

  test(`#285 Needs you by keyboard ${at}`, async ({ page }) => {
    await setUp(page);
    await mockNeeds(page);
    await page.goto("/needs");
    await expect(page.getByTestId("request-card")).toHaveCount(4);
    expect(await overflow(page)).toBe(0);
    await axeClean(page, "open");
    const tab = (t: string) => page.locator(`[data-testid="needs-tab"][data-tab="${t}"]`);
    await expect(tab("open")).toHaveAttribute("aria-selected", "true");
    await expect(tab("open")).not.toHaveAttribute("aria-pressed");

    // Tabs: one tab stop, arrows and Home/End move and select, Tab goes into the panel.
    await tab("open").focus();
    await page.keyboard.press("ArrowRight");
    await expect(tab("snoozed")).toBeFocused();
    await expect(tab("snoozed")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("needs-empty")).toBeVisible();
    await axeClean(page, "snoozed");
    await page.keyboard.press("Tab");
    await expect(page.getByTestId("needs-panel")).toBeFocused();
    await tab("snoozed").focus();
    await page.keyboard.press("End");
    await expect(tab("history")).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(tab("open")).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(tab("history")).toBeFocused();
    await page.keyboard.press("Home");
    await expect(tab("open")).toBeFocused();
    await expect(page.getByTestId("request-card")).toHaveCount(4);

    // Each answer moves focus to the next request, and the last one to the empty note.
    const card = (id: number) => page.locator(`[data-id="${id}"]`);
    await card(11).getByTestId("request-option").first().focus();
    await page.keyboard.press("Enter"); // a tainted approval asks twice
    expect(await focused(page)).toBe("request-option@11");
    await axeClean(page, "armed");
    await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("request-option@12");
    await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("request-text@13");
    await page.keyboard.type("https://staging.example");
    await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("request-dismiss@14");
    await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("needs-empty");
    expect(await overflow(page)).toBe(0);
    await axeClean(page, "all answered");
    await tab("history").click();
    await expect(page.getByTestId("request-card")).toHaveCount(4);
    expect(await overflow(page)).toBe(0);
    await axeClean(page, "history");
  });

  test(`#285 Settings → Connectors by keyboard ${at}`, async ({ page }) => {
    await setUp(page);
    await mockMcp(page);
    await page.goto("/settings/connectors");
    const row = page.locator('[data-testid="connectors-settings-row"][data-name="linear"]');
    await expect(row.getByTestId("connectors-settings-remove")).toBeVisible();
    expect(await overflow(page)).toBe(0);
    await axeClean(page, "list");
    // Remove: the confirm opens on No; No goes back to Remove; Yes leaves focus on the note.
    await row.getByTestId("connectors-settings-remove").focus();
    await page.keyboard.press("Enter");
    await expect(row.getByTestId("connectors-settings-confirm-no")).toBeFocused();
    expect(await overflow(page)).toBe(0);
    await axeClean(page, "confirm");
    await page.keyboard.press("Enter");
    await expect(row.getByTestId("connectors-settings-remove")).toBeFocused();
    await page.keyboard.press("Enter");
    await row.getByTestId("connectors-settings-confirm-yes").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("connectors-settings-note")).toBeFocused();
    await axeClean(page, "removed");
    // Forget: the same, and Tab from the note goes on to the row's next control.
    await page.keyboard.press("Tab");
    await expect(row.getByTestId("connectors-settings-forget")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(row.getByTestId("connectors-settings-forget-no")).toBeFocused();
    expect(await overflow(page)).toBe(0);
    await axeClean(page, "forget confirm");
    await page.keyboard.press("Enter");
    await expect(row.getByTestId("connectors-settings-forget")).toBeFocused();
    await page.keyboard.press("Enter");
    await row.getByTestId("connectors-settings-forget-yes").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("connectors-settings-note")).toBeFocused();
    await expect(row).toHaveCount(0);
    expect(await overflow(page)).toBe(0);
    await axeClean(page, "forgotten");
  });
}
