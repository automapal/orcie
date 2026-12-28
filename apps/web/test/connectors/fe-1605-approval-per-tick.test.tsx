// #1605 (web, design §10.2 slice 6) [automapal-orcie-frontend]: a ticked write tool gets an approval choice, always (the
// default) or never; a read tool gets none. The server half (#1604) is mocked in the shape asked of be: a tick is sent as
// `{name, who?, approval?}` and picks are read back with an `approval` record next to `who`.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "../../src/i18n";
import { Api, mcpTicksBody } from "../../src/api";
import { ConnectorsSection, picksOf } from "../../src/ConnectorsSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const server = { name: "linear", transport: "http", host: "linear.example.com", envNames: [], headerNames: ["Authorization"], source: { kind: "user" } };
const conn = (tools: object[]) => ({ name: "linear", host: "linear.example.com", headers: { Authorization: { entry: "v_entry00001", bearer: true } }, tools, refreshedAt: "2026-12-22T10:00:00Z" });
type Tick = string | { name: string; who?: unknown; approval?: string };
type Call = { method: string; url: string; body?: string };
const readShape = (b: { connectors: { server: string; tools: Tick[] }[] }) => b.connectors.map((c) => {
  const of = (k: "who" | "approval") => Object.fromEntries(c.tools.flatMap((t) => (typeof t === "string" || t[k] === undefined ? [] : [[t.name, t[k]]])));
  const who = of("who"), approval = of("approval");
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
const puts = (calls: Call[]) => calls.filter((c) => c.method === "PUT" && c.url === "/api/agents/a1/mcp-connectors").map((c) => JSON.parse(c.body!));
afterEach(() => { act(() => setLocale("en")); });

const tools = [
  { name: "list_issues", label: "read", labelSource: "annotation" },
  { name: "create_issue", label: "write", labelSource: "annotation" },
  { name: "delete_issue", label: "write", labelSource: "owner" },
];

describe("#1605 connectors: approval per ticked write tool", () => {
  it("a ticked write tool shows always/never at always; a read tool and an unticked tool show none", async () => {
    const { api } = fakeApi(tools);
    await mount(api);
    expect(screen.queryByTestId("connector-tool-approval")).toBeNull();
    fireEvent.click(within(row("list_issues")).getByTestId("connector-tool-pick"));
    fireEvent.click(within(row("create_issue")).getByTestId("connector-tool-pick"));
    expect(within(row("list_issues")).queryByTestId("connector-tool-approval")).toBeNull();
    const sel = within(row("create_issue")).getByTestId<HTMLSelectElement>("connector-tool-approval");
    expect(sel.value).toBe("always");
    expect([...sel.options].map((o) => o.value)).toEqual(["always", "never"]);
    expect(screen.getByLabelText("Before Ada uses create_issue")).toBe(sel);
    expect(within(row("delete_issue")).queryByTestId("connector-tool-approval")).toBeNull();
  });

  it("never is sent as {name, approval}; a default tick stays a plain name; the saved answer reads back", async () => {
    const { api, calls } = fakeApi(tools);
    await mount(api);
    for (const t of ["list_issues", "create_issue", "delete_issue"]) fireEvent.click(within(row(t)).getByTestId("connector-tool-pick"));
    fireEvent.change(within(row("delete_issue")).getByTestId("connector-tool-approval"), { target: { value: "never" } });
    await act(async () => { fireEvent.click(screen.getByTestId("connectors-save")); });
    await screen.findByTestId("connectors-saved");
    expect(puts(calls)[0]).toEqual({ connectors: [{ server: "linear", tools: ["create_issue", { name: "delete_issue", approval: "never" }, "list_issues"] }] });
    expect(within(row("delete_issue")).getByTestId<HTMLSelectElement>("connector-tool-approval").value).toBe("never");
  });

  it("a saved approval reads back; unticking drops it; who and approval go in one tick", async () => {
    const picked = [{ server: "linear", tools: ["create_issue", "delete_issue"], who: { create_issue: "owners_and_members" }, approval: { create_issue: "never", delete_issue: "always" } }];
    const { api, calls } = fakeApi(tools, picked);
    await mount(api);
    expect(within(row("create_issue")).getByTestId<HTMLSelectElement>("connector-tool-approval").value).toBe("never");
    fireEvent.click(within(row("create_issue")).getByTestId("connector-tool-pick"));
    fireEvent.click(within(row("create_issue")).getByTestId("connector-tool-pick"));
    expect(within(row("create_issue")).getByTestId<HTMLSelectElement>("connector-tool-approval").value).toBe("always");
    fireEvent.change(within(row("create_issue")).getByTestId("connector-tool-who"), { target: { value: "owners" } });
    fireEvent.change(within(row("create_issue")).getByTestId("connector-tool-approval"), { target: { value: "never" } });
    await act(async () => { fireEvent.click(screen.getByTestId("connectors-save")); });
    await screen.findByTestId("connectors-saved");
    expect(puts(calls)[0].connectors[0].tools).toEqual([{ name: "create_issue", who: "owners", approval: "never" }, { name: "delete_issue", approval: "always" }]);
  });

  it("a chosen approval is not sent for a tool that is read now", async () => {
    const picked = [{ server: "linear", tools: ["list_issues"], approval: { list_issues: "never" } }];
    const { api, calls } = fakeApi(tools, picked);
    await mount(api);
    expect(within(row("list_issues")).queryByTestId("connector-tool-approval")).toBeNull();
    fireEvent.click(within(row("create_issue")).getByTestId("connector-tool-pick"));
    await act(async () => { fireEvent.click(screen.getByTestId("connectors-save")); });
    await screen.findByTestId("connectors-saved");
    expect(puts(calls)[0].connectors[0].tools).toEqual(["create_issue", "list_issues"]);
  });

  it("picksOf adds approval next to who", () => {
    const pick = new Map([["s", new Map([["a", undefined], ["b", "owners" as const], ["c", undefined]])]]);
    expect(picksOf(pick, new Map([["s", new Map([["b", "never" as const], ["c", "always" as const]])]]))).toEqual([
      { server: "s", tools: ["a", { name: "b", who: "owners", approval: "never" }, { name: "c", approval: "always" }] }]);
  });

  it("mcpTicksBody keeps a saved approval (removing another connector does not reset it)", () => {
    expect(mcpTicksBody([{ server: "s", tools: ["a", "b"], who: { a: "owners" }, approval: { a: "never", b: "always" } }]))
      .toEqual([{ server: "s", tools: [{ name: "a", who: "owners", approval: "never" }, { name: "b", approval: "always" }] }]);
  });

  it("zh-CN has the words", async () => {
    act(() => setLocale("zh-CN"));
    const { api } = fakeApi(tools);
    await mount(api);
    fireEvent.click(within(row("create_issue")).getByTestId("connector-tool-pick"));
    const sel = within(row("create_issue")).getByTestId<HTMLSelectElement>("connector-tool-approval");
    expect([...sel.options].map((o) => o.textContent)).toEqual(["每次都在“待你处理”中询问所有者", "不询问（读过不受信任的内容后仍会询问）"]);
  });
});
