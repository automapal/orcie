// #1364 (web, design §10.2): who may have the agent use a ticked connector tool. The server half (slice 1, PR 1414) is
// mocked here in its shapes: picks are read as `tools` plus a `who` record, and sent as names or `{name, who}`. A plain
// name means the tool's read/write label decides (labels on the web: a later PR).
// [automapal-orcie-fe-2]
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "../../src/i18n";
import { Api, mcpTicksBody } from "../../src/api";
import { ConnectorsSection, picksOf } from "../../src/ConnectorsSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const server = { name: "linear", transport: "http", host: "linear.example.com", envNames: [], headerNames: ["Authorization"], source: { kind: "user" } };
const conn = (tools: object[]) => ({ name: "linear", host: "linear.example.com", headers: { Authorization: { entry: "v_entry00001", bearer: true } }, tools, refreshedAt: "2026-12-22T10:00:00Z" });

type Call = { method: string; url: string; body?: string };
type Tick = string | { name: string; who: unknown };
/** What 1414's store answers for a body: the names, and `who` for the ticks sent with one. */
const readShape = (b: { connectors: { server: string; tools: Tick[] }[] }) => b.connectors.map((c) => {
  const who = Object.fromEntries(c.tools.flatMap((t) => (typeof t === "string" ? [] : [[t.name, t.who]])));
  return { server: c.server, tools: c.tools.map((t) => (typeof t === "string" ? t : t.name)), ...(Object.keys(who).length ? { who } : {}) };
});
function fakeApi(tools: object[], picked: object[] = []) {
  const calls: Call[] = [];
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET", body = init?.body ? String(init.body) : undefined;
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "x" });
    if (u === "/api/vault") return json({ entries: [] });
    calls.push({ method, url: u, ...(body ? { body } : {}) });
    if (u.startsWith("/api/local/mcp")) return json({ servers: [server], connectors: [conn(tools)], picked });
    if (method === "PUT" && u === "/api/agents/a1/mcp-connectors") return json({ connectors: readShape(JSON.parse(body!)) });
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  return { api, calls };
}
async function mount(api: Api) {
  await api.session();
  render(<ConnectorsSection api={api} agentId="a1" name="Ada" />);
  await screen.findByTestId("connector-tools");
}
const row = (name: string) => screen.getAllByTestId("connector-tool").find((li) => li.dataset["name"] === name)!;
const saved = (calls: Call[]) => JSON.parse(calls.find((c) => c.url === "/api/agents/a1/mcp-connectors")!.body!);
afterEach(() => { act(() => setLocale("en")); });

const tools = [{ name: "list_issues", annotations: { readOnlyHint: true } }, { name: "create_issue" }, { name: "get_team" }];

describe("#1364 connectors: who per ticked tool", () => {
  // QA-1 of 1428 (fe-4) [automapal-orcie-fe-2]: the select comes after the tool's hints and description, so they read as the tool's.
  it("the who select comes after the tool's hints and description", async () => {
    const { api } = fakeApi([{ name: "list_issues", description: "List the issues", annotations: { readOnlyHint: true } }]);
    await mount(api);
    fireEvent.click(within(row("list_issues")).getByTestId("connector-tool-pick"));
    const li = row("list_issues"), kids = [...li.children];
    const at = (testid: string) => kids.findIndex((k) => k.querySelector(`[data-testid="${testid}"]`) !== null || (k as HTMLElement).dataset["testid"] === testid);
    expect(at("connector-tool-hints")).toBeGreaterThan(0);
    expect(at("connector-tool-desc")).toBeGreaterThan(at("connector-tool-hints"));
    expect(at("connector-tool-who")).toBe(kids.length - 1);
    expect(at("connector-tool-who")).toBeGreaterThan(at("connector-tool-desc"));
  });
  it("a ticked tool gets who may use it, at its label's default; a changed who is sent as {name, who}", async () => {
    const { api, calls } = fakeApi(tools);
    await mount(api);
    expect(within(row("list_issues")).queryByTestId("connector-tool-who")).toBeNull();
    fireEvent.click(within(row("list_issues")).getByTestId("connector-tool-pick"));
    fireEvent.click(within(row("create_issue")).getByTestId("connector-tool-pick"));
    const who = within(row("list_issues")).getByTestId<HTMLSelectElement>("connector-tool-who");
    expect(who.value).toBe("default");
    expect(who.selectedOptions[0]!.textContent).toBe("Default for its label (read: everyone, write: owners)");
    expect(screen.getByLabelText("Who can have Ada use list_issues")).toBe(who);
    fireEvent.change(who, { target: { value: "owners" } });
    fireEvent.click(screen.getByTestId("connectors-save"));
    await screen.findByTestId("connectors-saved");
    expect(saved(calls)).toEqual({ connectors: [{ server: "linear", tools: ["create_issue", { name: "list_issues", who: "owners" }] }] });
    expect(within(row("list_issues")).getByTestId<HTMLSelectElement>("connector-tool-who").value).toBe("owners");
    expect(screen.queryByTestId("connectors-save")).toBeNull();
  });

  it("reads saved picks as tools plus who (bad ones dropped); choosing default sends the plain name", async () => {
    const { api, calls } = fakeApi(tools, [{ server: "linear", tools: ["list_issues", "create_issue", "get_team"], who: { create_issue: "owners_and_members", get_team: "owners", gone: "owners", list_issues: "nobody" } }]);
    await mount(api);
    expect(within(row("list_issues")).getByTestId<HTMLSelectElement>("connector-tool-who").value).toBe("default");
    expect(within(row("create_issue")).getByTestId<HTMLSelectElement>("connector-tool-who").value).toBe("owners_and_members");
    expect(within(row("get_team")).getByTestId<HTMLSelectElement>("connector-tool-who").value).toBe("owners");
    expect(screen.queryByTestId("connectors-save")).toBeNull();
    fireEvent.change(within(row("get_team")).getByTestId("connector-tool-who"), { target: { value: "default" } });
    fireEvent.click(screen.getByTestId("connectors-save"));
    await screen.findByTestId("connectors-saved");
    expect(saved(calls)).toEqual({ connectors: [{ server: "linear", tools: [{ name: "create_issue", who: "owners_and_members" }, "get_team", "list_issues"] }] });
    expect(within(row("get_team")).getByTestId<HTMLSelectElement>("connector-tool-who").value).toBe("default");
  });

  it("a who of chosen people is shown, kept on save, and can be chosen back after a change", async () => {
    const { api, calls } = fakeApi(tools, [{ server: "linear", tools: ["create_issue"], who: { create_issue: { people: ["p_ann", "p_bo"] } } }]);
    await mount(api);
    const sel = within(row("create_issue")).getByTestId<HTMLSelectElement>("connector-tool-who");
    expect(sel.value).toBe("people");
    expect(sel.selectedOptions[0]!.textContent).toBe("Only chosen people (2)");
    fireEvent.change(sel, { target: { value: "owners" } });
    expect(screen.getByTestId("connectors-save")).toBeTruthy();
    fireEvent.change(sel, { target: { value: "people" } });
    expect(screen.queryByTestId("connectors-save")).toBeNull();
    fireEvent.click(within(row("list_issues")).getByTestId("connector-tool-pick"));
    fireEvent.click(screen.getByTestId("connectors-save"));
    await screen.findByTestId("connectors-saved");
    expect(saved(calls)).toEqual({ connectors: [{ server: "linear", tools: [{ name: "create_issue", who: { people: ["p_ann", "p_bo"] } }, "list_issues"] }] });
    expect(within(row("create_issue")).getByTestId<HTMLSelectElement>("connector-tool-who").value).toBe("people");
  });

  it("picksOf and mcpTicksBody build the body shape (other servers' who kept)", () => {
    expect(picksOf(new Map([["s", new Map([["b", { who: "owners" as const }], ["a", undefined]])]]))).toEqual([{ server: "s", tools: ["a", { name: "b", who: "owners" }] }]);
    expect(mcpTicksBody([{ server: "a", tools: ["x", "y"], who: { y: { people: ["p1"] } } }, { server: "b", tools: ["z"] }]))
      .toEqual([{ server: "a", tools: ["x", { name: "y", who: { people: ["p1"] } }] }, { server: "b", tools: ["z"] }]);
  });

  it("zh-CN has the strings", async () => {
    act(() => setLocale("zh-CN"));
    const { api } = fakeApi(tools);
    await mount(api);
    fireEvent.click(within(row("list_issues")).getByTestId("connector-tool-pick"));
    const sel = within(row("list_issues")).getByTestId<HTMLSelectElement>("connector-tool-who");
    expect(sel.selectedOptions[0]!.textContent).toBe("按标签默认（读：所有人；写：仅所有者）");
    expect([...sel.options].map((o) => o.textContent)).toContain("仅所有者");
  });
});
