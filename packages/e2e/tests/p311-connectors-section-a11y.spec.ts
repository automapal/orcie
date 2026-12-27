import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #311 [automapal-orcie-fe-2] The agent's connectors list (Profile → Skills and connectors) by keyboard, at 1280 and 390, in
// English and 简体中文: Retry keeps focus while it loads and then focus is on the heading; Escape in Change secrets closes it with
// focus back on Change secrets; Refresh, Connect and Save keep focus while they run (aria-disabled, not disabled) and take one
// press; connecting a new server (add) and unticking its tools (remove) land focus on a control that is shown; nothing scrolls
// sideways. The MCP routes are fed from here as in p642-connectors-ui (the test server has no MCP server); each write answers
// only when the test lets it, so the busy state can be seen. If ORCIE_AXE names an axe.min.js file, each step must also have 0 axe
// violations (WCAG 2.2 AA plus best practice).
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
async function axeClean(page: Page, label: string) {
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    // Only this section is checked: the rest of the profile page has its own specs.
    const r = await w.axe.run({ include: [['[data-testid="connectors"]']] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(v, label).toEqual([]);
}
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const tools = [
  { name: "search_issues", description: "Search issues by text", annotations: { readOnlyHint: true } },
  { name: "create_issue", description: "Create an issue in a team", annotations: { destructiveHint: true } },
];
// The longest name a connector may have (32): the client refuses longer ones before asking.
const LONG = "notion-team-workspace-long-names";
const servers = [
  { name: "linear", transport: "http", host: "mcp.linear.app", envNames: [], headerNames: ["Authorization"], source: { kind: "user" } },
  { name: LONG, transport: "http", host: "mcp.notion-team-workspace-with-a-very-long-name.example.com", envNames: [], headerNames: ["Authorization"], source: { kind: "user" } },
  { name: "files", transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "/Users/owner/Documents/a-very-long-folder-name/with/more"], envNames: ["ROOT_DIR"], headerNames: [], source: { kind: "user" } },
];
const vault = { entries: [{ id: "v_linearkey01", service: "linear", account: "me@example.com", grantedTo: [], kind: "login" }] };

async function mockMcp(page: Page) {
  // Each write (and the second load) waits at the gate until the test has seen its busy state: a timer would race a slow machine.
  let open = () => {};
  let gate = Promise.resolve();
  const hold = () => { gate = new Promise<void>((res) => { open = res; }); };
  hold();
  const state = { connected: new Set(["linear"]), picked: [{ server: "linear", tools: ["search_issues"] }], gets: 0, posts: 0, puts: 0,
    release: () => { const o = open; hold(); o(); } };
  const slow = () => gate;
  const conn = (name: string) => ({ name, host: servers.find((s) => s.name === name)!.host, headers: { Authorization: { entry: "v_linearkey01", bearer: true } }, tools, refreshedAt: new Date().toISOString() });
  await page.route(/\/api\/agents(\?|$)/, async (r: Route) => {
    const res = await r.fetch();
    const body = (await res.json()) as { agents: { id: string; kind: string; providerId: string }[] };
    for (const a of body.agents) if (a.id === "echo") { a.kind = "container"; a.providerId = "claude"; }
    await r.fulfill({ response: res, json: body });
  });
  await page.route(/\/api\/vault(\?|$)/, (r) => r.fulfill({ json: vault }));
  await page.route(/\/api\/local\/mcp(\?|$)/, async (r) => {
    const agentId = new URL(r.request().url()).searchParams.get("agentId");
    if (agentId !== "echo") return r.fulfill({ json: { servers, connectors: [...state.connected].map(conn), ...(agentId ? { picked: [] } : {}) } });
    // The first load fails, so Retry can be checked; the second one waits so its busy state can be seen.
    state.gets++;
    if (state.gets === 1) return r.fulfill({ status: 500, json: { error: "boom" } });
    if (state.gets === 2) await slow();
    return r.fulfill({ json: { servers, connectors: [...state.connected].map(conn), picked: state.picked } });
  });
  await page.route(/\/api\/mcp-connectors\/[^/]+\/refresh$/, async (r) => {
    state.posts++;
    await slow();
    const name = decodeURIComponent(new URL(r.request().url()).pathname.split("/").at(-2)!);
    state.connected.add(name);
    return r.fulfill({ json: { ...conn(name), dropped: [] } });
  });
  await page.route(/\/api\/agents\/echo\/mcp-connectors$/, async (r) => {
    state.puts++;
    await slow();
    state.picked = (JSON.parse(r.request().postData() ?? "{}") as { connectors: { server: string; tools: string[] }[] }).connectors;
    return r.fulfill({ json: { connectors: state.picked } });
  });
  return state;
}

for (const loc of ["en", "zh-CN"] as const) for (const [width, height] of [[1280, 800], [390, 844]] as const) {
  test(`agent connectors by keyboard in ${loc} at ${width}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, loc);
    await page.setViewportSize({ width, height });
    const state = await mockMcp(page);
    const { agents } = (await (await page.request.get("/api/agents")).json()) as { agents: { id: string; dmId: string }[] };
    await page.goto(`/c/${agents.find((a) => a.id === "echo")!.dmId}`);
    await page.getByTestId("agent-menu").click();
    await page.getByTestId("edit-profile").click();
    const section = page.getByTestId("connectors");

    // Retry: the busy button keeps focus and takes one press; then focus is on the heading that names the section.
    const retry = section.getByTestId("connectors-retry");
    await expect(section.getByTestId("connectors-load-error")).toHaveAttribute("role", "alert");
    await axeClean(page, "load error");
    await retry.focus();
    await page.keyboard.press("Enter");
    await expect(retry).toHaveAttribute("aria-disabled", "true");
    await expect(retry).toBeFocused();
    await page.keyboard.press("Enter");
    state.release();
    const title = section.getByTestId("connectors-title");
    await expect(title).toBeFocused();
    expect(state.gets).toBe(2);
    await expect(section).toHaveAttribute("aria-labelledby", (await title.getAttribute("id"))!);
    await expect(section.getByTestId("connector")).toHaveCount(3);
    await axeClean(page, "list");
    expect(await sideways(page), "list").toBe(0);

    // Change secrets, then Escape: the form closes and focus is back on Change secrets.
    const linear = section.locator('[data-testid="connector"][data-name="linear"]');
    const remap = linear.getByTestId("connector-remap");
    await remap.focus();
    await page.keyboard.press("Enter");
    await expect(linear.getByTestId("connector-entry")).toBeFocused();
    await axeClean(page, "change secrets");
    expect(await sideways(page), "change secrets").toBe(0);
    await page.keyboard.press("Escape");
    await expect(linear.getByTestId("connector-map")).toHaveCount(0);
    await expect(remap).toBeFocused();

    // Refresh: busy, focused, one press.
    const refresh = linear.getByTestId("connector-refresh");
    await refresh.focus();
    await page.keyboard.press("Enter");
    await expect(refresh).toHaveAttribute("aria-disabled", "true");
    await expect(refresh).toBeFocused();
    await page.keyboard.press("Enter");
    state.release();
    await expect(refresh).not.toHaveAttribute("aria-disabled");
    await expect(refresh).toBeFocused();
    expect(state.posts).toBe(1);

    // Add: connect the long-named server by keyboard; Escape waits for the answer; then focus is on its Refresh.
    const notion = section.locator(`[data-testid="connector"][data-name="${LONG}"]`);
    await notion.getByTestId("connector-entry").focus();
    await notion.getByTestId("connector-entry").selectOption("v_linearkey01");
    const connect = notion.getByTestId("connector-connect");
    // Connect turns on once every header has an entry; a disabled button cannot take focus.
    await expect(connect).toBeEnabled();
    await connect.focus();
    await expect(connect).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(connect).toHaveAttribute("aria-disabled", "true");
    await expect(connect).toBeFocused();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
    state.release();
    await expect(notion.getByTestId("connector-refresh")).toBeFocused();
    expect(state.posts).toBe(2);
    await expect(notion.getByTestId("connector-tool")).toHaveCount(2);
    await axeClean(page, "added");
    expect(await sideways(page), "added").toBe(0);

    // Remove: untick linear's tool and tick one of the new server's, then Save: busy, focused, one press, focus on the note.
    await linear.getByTestId("connector-tool-pick").first().focus();
    await page.keyboard.press("Space");
    await notion.getByTestId("connector-tool-pick").first().focus();
    await page.keyboard.press("Space");
    const save = section.getByTestId("connectors-save");
    await save.focus();
    await page.keyboard.press("Enter");
    await expect(save).toHaveAttribute("aria-disabled", "true");
    await expect(save).toBeFocused();
    await page.keyboard.press("Enter");
    state.release();
    const saved = section.getByTestId("connectors-saved");
    await expect(saved).toBeFocused();
    await expect(saved).toHaveAttribute("role", "status");
    expect(state.puts).toBe(1);
    expect(state.picked).toEqual([{ server: LONG, tools: ["search_issues"] }]);
    await expect(linear.getByTestId("connector-tool-pick").first()).not.toBeChecked();
    await axeClean(page, "saved");
    expect(await sideways(page), "saved").toBe(0);
  });
}
