import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// [automapal-orcie-fe-2] Settings → Connectors by keyboard, at 1280 and 390, in English and 简体中文: Remove and Forget open a confirm
// with focus on Cancel, Escape closes it with focus back on the button that opened it, the busy Yes keeps focus (aria-disabled,
// not disabled) while the request runs, focus lands on the note after, and nothing scrolls sideways. The MCP routes are fed
// from here as in p642-connectors-ui (the test server has no MCP server); the PUT and DELETE answer after a short wait so the
// busy state can be seen. If ORCIE_AXE names an axe.min.js file, each step must also have 0 axe violations (WCAG 2.2 AA plus
// best practice).
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
async function axeClean(page: Page, label: string) {
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    // The sidebar's Needs button is #919's, not this section's.
    const r = await w.axe.run({ exclude: [['[data-testid="open-needs"]']] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(v, label).toEqual([]);
}
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const tools = [{ name: "search_issues", description: "Search issues by text", annotations: { readOnlyHint: true } }];
const NAMES = ["linear", "notion-workspace-with-a-long-name"];

async function mockMcp(page: Page) {
  const state = { connected: new Set(NAMES), picked: NAMES.map((server) => ({ server, tools: ["search_issues"] })), puts: 0, deletes: 0 };
  const conn = (name: string) => ({ name, host: `mcp.${name}.example.com`, headers: {}, tools, refreshedAt: new Date().toISOString() });
  await page.route(/\/api\/agents(\?|$)/, async (r: Route) => {
    const res = await r.fetch();
    const body = (await res.json()) as { agents: { id: string; kind: string; providerId: string }[] };
    for (const a of body.agents) if (a.id === "echo") { a.kind = "container"; a.providerId = "claude"; }
    await r.fulfill({ response: res, json: body });
  });
  await page.route(/\/api\/local\/mcp(\?|$)/, (r) => {
    const agentId = new URL(r.request().url()).searchParams.get("agentId");
    return r.fulfill({ json: { servers: [], connectors: [...state.connected].map(conn), ...(agentId ? { picked: agentId === "echo" ? state.picked : [] } : {}) } });
  });
  await page.route(/\/api\/agents\/echo\/mcp-connectors$/, async (r) => {
    state.puts++;
    await new Promise((res) => setTimeout(res, 600));
    state.picked = (JSON.parse(r.request().postData() ?? "{}") as { connectors: { server: string; tools: string[] }[] }).connectors;
    return r.fulfill({ json: { connectors: state.picked } });
  });
  await page.route(/\/api\/local\/mcp\/[^/?]+$/, async (r) => {
    state.deletes++;
    await new Promise((res) => setTimeout(res, 600));
    const name = decodeURIComponent(new URL(r.request().url()).pathname.split("/").pop()!);
    state.connected.delete(name); state.picked = state.picked.filter((p) => p.server !== name);
    return r.fulfill({ status: 204 });
  });
  return state;
}

for (const loc of ["en", "zh-CN"] as const) for (const [width, height] of [[1280, 800], [390, 844]] as const) {
  test(`Settings → Connectors by keyboard in ${loc} at ${width}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, loc);
    await page.setViewportSize({ width, height });
    const state = await mockMcp(page);
    await page.goto("/settings/connectors");
    const row = page.locator('[data-testid="connectors-settings-row"][data-name="linear"]');
    await expect(row.getByTestId("connectors-settings-users")).toContainText("echo");
    await expect(page.getByTestId("connectors-settings-row")).toHaveCount(2);
    await axeClean(page, "list");
    expect(await sideways(page), "list").toBe(0);

    // Each confirm: focus on Cancel, both buttons name the row, Escape closes it with focus back on its opener.
    for (const [open, card, no, yes] of [
      ["connectors-settings-remove", "connectors-settings-confirm", "connectors-settings-confirm-no", "connectors-settings-confirm-yes"],
      ["connectors-settings-forget", "connectors-settings-forget-confirm", "connectors-settings-forget-no", "connectors-settings-forget-yes"],
    ] as const) {
      await row.getByTestId(open).focus();
      await page.keyboard.press("Enter");
      await expect(row.getByTestId(card)).toBeVisible();
      await expect(row.getByTestId(no), `${card}: focus on Cancel`).toBeFocused();
      for (const b of [no, yes]) {
        const id = await row.getByTestId(b).getAttribute("aria-describedby");
        await expect(page.locator(`[id="${id}"]`), `${b} names its row`).toHaveText("linear");
      }
      await axeClean(page, card);
      expect(await sideways(page), card).toBe(0);
      await page.keyboard.press("Escape");
      await expect(row.getByTestId(card)).toHaveCount(0);
      await expect(row.getByTestId(open), `${card}: Escape gives focus back`).toBeFocused();
    }

    // Remove from all agents: the busy Yes keeps focus and ignores Escape and a second Enter; then focus is on the note.
    await row.getByTestId("connectors-settings-remove").focus();
    await page.keyboard.press("Enter");
    await expect(row.getByTestId("connectors-settings-confirm-no")).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    const removeYes = row.getByTestId("connectors-settings-confirm-yes");
    await expect(removeYes).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(removeYes).toHaveAttribute("aria-disabled", "true");
    await expect(removeYes).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await expect(row.getByTestId("connectors-settings-confirm")).toBeVisible();
    const note = page.getByTestId("connectors-settings-note");
    await expect(note).toBeFocused();
    await expect(note).toHaveAttribute("role", "status");
    expect(state.puts).toBe(1);
    await expect(row.getByTestId("connectors-settings-remove")).toHaveCount(0);
    await axeClean(page, "removed");

    // Forget: same busy rule; focus on the note, and the row is gone.
    await row.getByTestId("connectors-settings-forget").focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Shift+Tab");
    const forgetYes = row.getByTestId("connectors-settings-forget-yes");
    await expect(forgetYes).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(forgetYes).toHaveAttribute("aria-disabled", "true");
    await expect(forgetYes).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(note).toBeFocused();
    await expect(note).toContainText("linear");
    await expect(row).toHaveCount(0);
    expect(state.deletes).toBe(1);
    await axeClean(page, "forgotten");
    expect(await sideways(page), "forgotten").toBe(0);
  });
}
