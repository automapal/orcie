// #1605 (web, design §10.2 slice 6) [automapal-orcie-fe-4]: each ticked write tool has an approval choice, `always` (an
// owner answers before each call) or `never`; it defaults to `always`, and read tools have none. The server half (#1604)
// is mocked in its shapes: picks are read as `tools` plus an `approval` record, and sent as names or `{name, approval}`.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "../../src/i18n";
import { Api, mcpTicksBody } from "../../src/api";
import { ConnectorsSection, picksOf } from "../../src/ConnectorsSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const server = { name: "linear", transport: "http", host: "linear.example.com", envNames: [], headerNames: ["Authorization"], source: { kind: "user" } };
const conn = (tools: object[]) => ({ name: "linear", host: "linear.example.com", headers: { Authorization: { entry: "v_entry00001", bearer: true } }, tools, refreshedAt: "2026-12-22T10:00:00Z" });

type Call = { method: string; url: string; body?: string };
type Tick = string | { name: string; who?: unknown; approval?: unknown };
/** What #1604's store answers for a body: the names, plus `who` and `approval` for the ticks sent with them. */
const readShape = (b: { connectors: { server: string; tools: Tick[] }[] }) => b.connectors.map((c) => {
  const rec = (k: "who" | "approval") => Object.fromEntries(c.tools.flatMap((t) => (typeof t === "string" || t[k] === undefined ? [] : [[t.name, t[k]]])));
  const who = rec("who"), approval = rec("approval");
  return { server: c.server, tools: c.tools.map((t) => (typeof t === "string" ? t : t.name)), ...(Object.keys(who).length ? { who } : {}), ...(Object.keys(approval).length ? { approval } : {}) };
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
const approvalOf = (name: string) => within(row(name)).queryByTestId<HTMLSelectElement>("connector-tool-approval");
const saved = (calls: Call[]) => JSON.parse(calls.find((c) => c.url === "/api/agents/a1/mcp-connectors")!.body!);
afterEach(() => { act(() => setLocale("en")); });

const tools = [{ name: "list_issues", label: "read" }, { name: "create_issue", label: "write" }, { name: "delete_issue", label: "write" }];

describe("#1605 connectors: approval per ticked write tool", () => {
  it("a ticked write tool gets an approval choice at always; read tools and unticked tools have none", async () => {
    const { api } = fakeApi(tools);
    await mount(api);
    expect(approvalOf("create_issue")).toBeNull();
    fireEvent.click(within(row("list_issues")).getByTestId("connector-tool-pick"));
    fireEvent.click(within(row("create_issue")).getByTestId("connector-tool-pick"));
    expect(approvalOf("list_issues")).toBeNull();
    expect(approvalOf("delete_issue")).toBeNull();
    const sel = approvalOf("create_issue")!;
    expect(sel.value).toBe("always");
    expect([...sel.options].map((o) => o.value)).toEqual(["always", "never"]);
    expect(sel.selectedOptions[0]!.textContent).toBe("Ask an owner before each call");
    expect(screen.getByLabelText("Approval before Ada uses create_issue")).toBe(sel);
    // It is the row's last control, after who.
    const kids = [...row("create_issue").children];
    expect(kids.at(-1)!.querySelector('[data-testid="connector-tool-approval"]')).toBe(sel);
    expect(kids.at(-2)!.querySelector('[data-testid="connector-tool-who"]')).not.toBeNull();
  });

  it("choosing never is sent as {name, approval}, kept with who, and read back", async () => {
    const { api, calls } = fakeApi(tools);
    await mount(api);
    fireEvent.click(within(row("create_issue")).getByTestId("connector-tool-pick"));
    fireEvent.click(within(row("delete_issue")).getByTestId("connector-tool-pick"));
    fireEvent.change(within(row("create_issue")).getByTestId("connector-tool-who"), { target: { value: "owners" } });
    fireEvent.change(approvalOf("create_issue")!, { target: { value: "never" } });
    expect(approvalOf("create_issue")!.selectedOptions[0]!.textContent).toBe("Don't ask (a turn handling a member's message or a web page still asks)");
    // Changing who after keeps the approval.
    fireEvent.change(within(row("create_issue")).getByTestId("connector-tool-who"), { target: { value: "owners_and_members" } });
    expect(approvalOf("create_issue")!.value).toBe("never");
    fireEvent.click(screen.getByTestId("connectors-save"));
    await screen.findByTestId("connectors-saved");
    expect(saved(calls)).toEqual({ connectors: [{ server: "linear", tools: [{ name: "create_issue", who: "owners_and_members", approval: "never" }, "delete_issue"] }] });
    expect(approvalOf("create_issue")!.value).toBe("never");
    expect(approvalOf("delete_issue")!.value).toBe("always");
    expect(screen.queryByTestId("connectors-save")).toBeNull();
  });

  it("reads saved approval (bad values and unticked tools dropped); an explicit always stays explicit", async () => {
    const { api, calls } = fakeApi(tools, [{ server: "linear", tools: ["create_issue", "delete_issue"], approval: { create_issue: "never", delete_issue: "sometimes", gone: "never" } }]);
    await mount(api);
    expect(approvalOf("create_issue")!.value).toBe("never");
    expect(approvalOf("delete_issue")!.value).toBe("always");
    expect(screen.queryByTestId("connectors-save")).toBeNull();
    fireEvent.change(approvalOf("create_issue")!, { target: { value: "always" } });
    fireEvent.click(screen.getByTestId("connectors-save"));
    await screen.findByTestId("connectors-saved");
    expect(saved(calls)).toEqual({ connectors: [{ server: "linear", tools: [{ name: "create_issue", approval: "always" }, "delete_issue"] }] });
  });

  it("picksOf and mcpTicksBody keep approval (and who) per tick", () => {
    expect(picksOf(new Map([["s", new Map([["b", { approval: "never" as const }], ["a", undefined], ["c", { who: "owners" as const, approval: "always" as const }]])]])))
      .toEqual([{ server: "s", tools: ["a", { name: "b", approval: "never" }, { name: "c", who: "owners", approval: "always" }] }]);
    expect(mcpTicksBody([{ server: "a", tools: ["x", "y", "z"], who: { z: "owners" }, approval: { y: "never", z: "always" } }]))
      .toEqual([{ server: "a", tools: ["x", { name: "y", approval: "never" }, { name: "z", who: "owners", approval: "always" }] }]);
  });

  it("zh-CN has the strings", async () => {
    act(() => setLocale("zh-CN"));
    const { api } = fakeApi(tools);
    await mount(api);
    fireEvent.click(within(row("create_issue")).getByTestId("connector-tool-pick"));
    const sel = approvalOf("create_issue")!;
    expect([...sel.options].map((o) => o.textContent)).toEqual(["每次调用前询问所有者", "不询问（处理成员消息或网页的回合仍会询问）"]);
    expect(screen.getByLabelText("Ada 使用 create_issue 前的审批")).toBe(sel);
  });
});
