// #1364 slice 6 (web, design §10.2): each connector tool's read/write label, an owner's override, and who may have the agent
// use a ticked tool. The server half (slice 1) is not on main yet, so the API is mocked here in the shape of the design.
// [automapal-orcie-fe-2]
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "../../src/i18n";
import { Api } from "../../src/api";
import { ConnectorsSection, defaultWho, picksOf } from "../../src/ConnectorsSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const server = { name: "linear", transport: "http", host: "linear.example.com", envNames: [], headerNames: ["Authorization"], source: { kind: "user" } };
const conn = (tools: object[]) => ({ name: "linear", host: "linear.example.com", headers: { Authorization: { entry: "v_entry00001", bearer: true } }, tools, refreshedAt: "2026-12-22T10:00:00Z" });

type Call = { method: string; url: string; body?: string };
function fakeApi(tools: object[], picked: object[] = []) {
  const calls: Call[] = [];
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET", body = init?.body ? String(init.body) : undefined;
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "x" });
    if (u === "/api/vault") return json({ entries: [] });
    calls.push({ method, url: u, ...(body ? { body } : {}) });
    if (u.startsWith("/api/local/mcp")) return json({ servers: [server], connectors: [conn(tools)], picked });
    if (method === "PUT" && u.endsWith("/label")) return json({ name: u.split("/")[5], label: (JSON.parse(body!) as { label: string }).label, labelSource: "owner" });
    if (method === "PUT" && u === "/api/agents/a1/mcp-connectors") return json(JSON.parse(body!));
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
afterEach(() => { act(() => setLocale("en")); });

const labelled = [
  { name: "list_issues", annotations: { readOnlyHint: true }, label: "read", labelSource: "annotation" },
  { name: "create_issue", label: "write", labelSource: "annotation" },
  { name: "get_team", label: "read", labelSource: "openapi" },
];

describe("#1364 connectors: label column", () => {
  it("shows each tool's label and where it came from, and says a label is for every agent", async () => {
    const { api } = fakeApi(labelled);
    await mount(api);
    expect(screen.getByTestId("connector-labels-note").textContent).toMatch(/every agent/);
    const lab = within(row("list_issues")).getByTestId("connector-tool-label");
    expect(lab.dataset["label"]).toBe("read");
    expect(lab.textContent).toContain("Read · from the tool's hints");
    expect(within(row("create_issue")).getByTestId("connector-tool-label").textContent).toContain("Write");
    expect(within(row("get_team")).getByTestId("connector-tool-label").textContent).toContain("from the API method");
    expect(within(row("list_issues")).getByTestId("connector-tool-relabel").textContent).toBe("Mark as write");
    expect(within(row("create_issue")).getByTestId("connector-tool-relabel").textContent).toBe("Mark as read");
  });

  it("an owner's override PUTs the label and the badge follows; focus stays on the button", async () => {
    const { api, calls } = fakeApi(labelled);
    await mount(api);
    const btn = within(row("create_issue")).getByTestId("connector-tool-relabel");
    btn.focus();
    fireEvent.click(btn);
    await waitFor(() => expect(within(row("create_issue")).getByTestId("connector-tool-label").dataset["label"]).toBe("read"));
    expect(calls.filter((c) => c.method === "PUT")).toEqual([{ method: "PUT", url: "/api/mcp-connectors/linear/tools/create_issue/label", body: JSON.stringify({ label: "read" }) }]);
    expect(within(row("create_issue")).getByTestId("connector-tool-label").textContent).toContain("set by an owner");
    expect(document.activeElement).toBe(within(row("create_issue")).getByTestId("connector-tool-relabel"));
  });

  it("a ticked tool gets who may use it, defaulting from its label; a changed who is sent as {name, who}", async () => {
    const { api, calls } = fakeApi(labelled);
    await mount(api);
    expect(within(row("list_issues")).queryByTestId("connector-tool-who")).toBeNull();
    fireEvent.click(within(row("list_issues")).getByTestId("connector-tool-pick"));
    fireEvent.click(within(row("create_issue")).getByTestId("connector-tool-pick"));
    const readWho = within(row("list_issues")).getByTestId<HTMLSelectElement>("connector-tool-who");
    expect(readWho.value).toBe("owners_and_members");
    expect(within(row("create_issue")).getByTestId<HTMLSelectElement>("connector-tool-who").value).toBe("owners");
    expect(screen.getByLabelText("Who can have Ada use list_issues")).toBe(readWho);
    fireEvent.change(readWho, { target: { value: "owners" } });
    fireEvent.click(screen.getByTestId("connectors-save"));
    await screen.findByTestId("connectors-saved");
    const put = calls.find((c) => c.url === "/api/agents/a1/mcp-connectors")!;
    expect(JSON.parse(put.body!)).toEqual({ connectors: [{ server: "linear", tools: ["create_issue", { name: "list_issues", who: "owners" }] }] });
    expect(within(row("list_issues")).getByTestId<HTMLSelectElement>("connector-tool-who").value).toBe("owners");
  });

  it("reads saved ticks in either shape; picksOf and defaultWho follow §10.2", async () => {
    const { api } = fakeApi(labelled, [{ server: "linear", tools: ["list_issues", { name: "create_issue", who: "owners_and_members" }, { name: "bad", who: "nobody" }] }]);
    await mount(api);
    expect(within(row("list_issues")).getByTestId<HTMLSelectElement>("connector-tool-who").value).toBe("owners_and_members");
    expect(within(row("create_issue")).getByTestId<HTMLSelectElement>("connector-tool-who").value).toBe("owners_and_members");
    expect(screen.queryByTestId("connectors-save")).toBeNull();
    expect(defaultWho("read")).toBe("owners_and_members");
    expect(defaultWho("write")).toBe("owners");
    expect(picksOf(new Map([["s", new Map([["b", "owners" as const], ["a", undefined]])]]))).toEqual([{ server: "s", tools: ["a", { name: "b", who: "owners" }] }]);
  });

  it("a server without labels (main today) shows no label or who and sends plain names", async () => {
    const { api, calls } = fakeApi([{ name: "list_issues", annotations: { readOnlyHint: true } }]);
    await mount(api);
    expect(screen.queryByTestId("connector-labels-note")).toBeNull();
    expect(screen.queryByTestId("connector-tool-label")).toBeNull();
    fireEvent.click(within(row("list_issues")).getByTestId("connector-tool-pick"));
    expect(screen.queryByTestId("connector-tool-who")).toBeNull();
    fireEvent.click(screen.getByTestId("connectors-save"));
    await screen.findByTestId("connectors-saved");
    expect(JSON.parse(calls.find((c) => c.url === "/api/agents/a1/mcp-connectors")!.body!)).toEqual({ connectors: [{ server: "linear", tools: ["list_issues"] }] });
  });

  it("zh-CN has the strings", async () => {
    act(() => setLocale("zh-CN"));
    const { api } = fakeApi(labelled);
    await mount(api);
    expect(within(row("list_issues")).getByTestId("connector-tool-label").textContent).toContain("读 · 来自工具的提示");
    expect(within(row("list_issues")).getByTestId("connector-tool-relabel").textContent).toBe("标为写");
  });
});
