// #1364 slice 6 (web, design §10.2): each connector tool's read/write label, an owner's override, and who may have the agent
// use a ticked tool. The server half (slice 1, PR 1414) is mocked here in its shapes: picks are read as `tools` plus a `who`
// record, and sent as names or `{name, who}`.
// [automapal-orcie-fe-2]
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "../../src/i18n";
import { Api, mcpTicksBody } from "../../src/api";
import { ConnectorsSection, defaultWho, picksOf } from "../../src/ConnectorsSection";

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
    if (method === "PUT" && u.endsWith("/label")) {
      const name = decodeURIComponent(u.split("/")[5]!), label = (JSON.parse(body!) as { label: string | null }).label;
      return json(label === null ? (tools as { name: string }[]).find((t) => t.name === name) : { name, label, labelSource: "owner" });
    }
    // #1364 [automapal-orcie-fe-2]: be-4's GET .../labels (8b0b246d): each tool's label, with setAt for an owner's, heldAt for a held one.
    if (method === "GET" && u === "/api/mcp-connectors/linear/labels") return json({ tools: (tools as { name: string; label?: string; labelSource?: string; labelHeld?: true }[])
      .filter((t) => t.label).map((t) => ({ name: t.name, label: t.label, labelSource: t.labelSource, ...(t.labelHeld ? { labelHeld: true, heldAt: "2026-12-24T09:00:00Z" } : {}),
        ...(t.labelSource === "owner" ? { setBy: "owner", setAt: "2026-12-23T09:00:00Z" } : {}) })) });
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

  it("a ticked tool gets who may use it, Default for its label until chosen; a changed who is sent as {name, who}", async () => {
    const { api, calls } = fakeApi(labelled);
    await mount(api);
    expect(within(row("list_issues")).queryByTestId("connector-tool-who")).toBeNull();
    fireEvent.click(within(row("list_issues")).getByTestId("connector-tool-pick"));
    fireEvent.click(within(row("create_issue")).getByTestId("connector-tool-pick"));
    const readWho = within(row("list_issues")).getByTestId<HTMLSelectElement>("connector-tool-who");
    // Main's who select (#1428) [automapal-orcie-fe-2]: an unchosen tick shows "default", sent as the plain name.
    expect(readWho.value).toBe("default");
    expect(within(row("create_issue")).getByTestId<HTMLSelectElement>("connector-tool-who").value).toBe("default");
    expect(screen.getByLabelText("Who can have Ada use list_issues")).toBe(readWho);
    fireEvent.change(readWho, { target: { value: "owners" } });
    fireEvent.click(screen.getByTestId("connectors-save"));
    await screen.findByTestId("connectors-saved");
    const put = calls.find((c) => c.url === "/api/agents/a1/mcp-connectors")!;
    expect(JSON.parse(put.body!)).toEqual({ connectors: [{ server: "linear", tools: ["create_issue", { name: "list_issues", who: "owners" }] }] });
    expect(within(row("list_issues")).getByTestId<HTMLSelectElement>("connector-tool-who").value).toBe("owners");
    expect(screen.queryByTestId("connectors-save")).toBeNull();
  });

  it("reads saved picks as tools plus who; a chosen who stays chosen, even the default; picksOf and defaultWho follow §10.2", async () => {
    const { api, calls } = fakeApi(labelled, [{ server: "linear", tools: ["list_issues", "create_issue", "get_team"], who: { create_issue: "owners_and_members", get_team: "owners", gone: "owners", list_issues: "nobody" } }]);
    await mount(api);
    expect(within(row("list_issues")).getByTestId<HTMLSelectElement>("connector-tool-who").value).toBe("default"); // "nobody" is no who
    expect(within(row("create_issue")).getByTestId<HTMLSelectElement>("connector-tool-who").value).toBe("owners_and_members");
    expect(screen.queryByTestId("connectors-save")).toBeNull();
    // get_team is a read tool whose saved who is owners; choosing the read default (everyone) is sent, not dropped to a bare name.
    fireEvent.change(within(row("get_team")).getByTestId("connector-tool-who"), { target: { value: "owners_and_members" } });
    fireEvent.click(screen.getByTestId("connectors-save"));
    await screen.findByTestId("connectors-saved");
    expect(JSON.parse(calls.find((c) => c.url === "/api/agents/a1/mcp-connectors")!.body!)).toEqual({ connectors: [{ server: "linear",
      tools: [{ name: "create_issue", who: "owners_and_members" }, { name: "get_team", who: "owners_and_members" }, "list_issues"] }] });
    expect(defaultWho("read")).toBe("owners_and_members");
    expect(defaultWho("write")).toBe("owners");
    expect(picksOf(new Map([["s", new Map([["b", "owners" as const], ["a", undefined]])]]))).toEqual([{ server: "s", tools: ["a", { name: "b", who: "owners" }] }]);
  });

  it("a who of chosen people is shown, kept on save, and can be chosen back after a change", async () => {
    const { api, calls } = fakeApi(labelled, [{ server: "linear", tools: ["create_issue"], who: { create_issue: { people: ["p_ann", "p_bo"] } } }]);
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
    expect(JSON.parse(calls.find((c) => c.url === "/api/agents/a1/mcp-connectors")!.body!)).toEqual({ connectors: [{ server: "linear",
      tools: [{ name: "create_issue", who: { people: ["p_ann", "p_bo"] } }, "list_issues"] }] });
    expect(within(row("create_issue")).getByTestId<HTMLSelectElement>("connector-tool-who").value).toBe("people");
  });

  it("an owner's label has Use default, which PUTs null and shows the default label; focus goes to the label's button", async () => {
    const tools = [{ name: "create_issue", label: "read", labelSource: "owner" }];
    const { api, calls } = fakeApi(tools);
    await mount(api);
    expect(within(row("create_issue")).getByTestId("connector-tool-label").textContent).toContain("set by an owner");
    tools[0] = { name: "create_issue", label: "write", labelSource: "annotation" };
    const btn = within(row("create_issue")).getByTestId("connector-tool-label-default");
    expect(btn.textContent).toBe("Use default");
    btn.focus();
    fireEvent.click(btn);
    await waitFor(() => expect(within(row("create_issue")).getByTestId("connector-tool-label").dataset["label"]).toBe("write"));
    expect(calls.filter((c) => c.method === "PUT")).toEqual([{ method: "PUT", url: "/api/mcp-connectors/linear/tools/create_issue/label", body: JSON.stringify({ label: null }) }]);
    expect(within(row("create_issue")).queryByTestId("connector-tool-label-default")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(within(row("create_issue")).getByTestId("connector-tool-relabel")));
  });

  it("mcpTicksBody turns picks as read back into the body shape (other agents' and servers' who kept)", () => {
    expect(mcpTicksBody([{ server: "a", tools: ["x", "y"], who: { y: { people: ["p1"] } } }, { server: "b", tools: ["z"] }]))
      .toEqual([{ server: "a", tools: ["x", { name: "y", who: { people: ["p1"] } }] }, { server: "b", tools: ["z"] }]);
  });

  it("a server without labels shows no label, a Default who, and sends plain names", async () => {
    const { api, calls } = fakeApi([{ name: "list_issues", annotations: { readOnlyHint: true } }]);
    await mount(api);
    expect(screen.queryByTestId("connector-labels-note")).toBeNull();
    expect(screen.queryByTestId("connector-tool-label")).toBeNull();
    fireEvent.click(within(row("list_issues")).getByTestId("connector-tool-pick"));
    expect(within(row("list_issues")).getByTestId<HTMLSelectElement>("connector-tool-who").value).toBe("default");
    fireEvent.click(screen.getByTestId("connectors-save"));
    await screen.findByTestId("connectors-saved");
    expect(JSON.parse(calls.find((c) => c.url === "/api/agents/a1/mcp-connectors")!.body!)).toEqual({ connectors: [{ server: "linear", tools: ["list_issues"] }] });
  });

  // #1364 [automapal-orcie-fe-2]: be-4's labelHeld. Fails on 1418's head (08c123ac8), which drops labelHeld and never reads the GET.
  const held = [
    { name: "list_issues", annotations: { readOnlyHint: true }, label: "write", labelSource: "annotation", labelHeld: true },
    { name: "create_issue", label: "read", labelSource: "owner" },
    { name: "get_team", label: "read", labelSource: "annotation" },
  ];
  it("a held tool shows as held (write until an owner labels it), with when, read from GET .../labels", async () => {
    const { api, calls } = fakeApi(held);
    await mount(api);
    const lab = within(row("list_issues")).getByTestId("connector-tool-label");
    expect(lab.dataset["label"]).toBe("write");
    expect(lab.dataset["held"]).toBe("");
    expect(lab.textContent).toContain("Write · held: the tool changed since it was labelled read");
    expect(lab.textContent).not.toContain("from the tool's hints");
    expect(within(row("get_team")).getByTestId("connector-tool-label").dataset["held"]).toBeUndefined();
    expect(calls.filter((c) => c.url.endsWith("/labels") && c.method === "GET")).toHaveLength(1);
    await waitFor(() => expect(within(row("list_issues")).getByTestId("connector-tool-label-when").getAttribute("datetime")).toBe("2026-12-24T09:00:00Z"));
    expect(within(row("create_issue")).getByTestId("connector-tool-label-when").getAttribute("datetime")).toBe("2026-12-23T09:00:00Z");
    expect(within(row("get_team")).queryByTestId("connector-tool-label-when")).toBeNull();
  });

  it("an owner's label ends the hold", async () => {
    const { api, calls } = fakeApi(held);
    await mount(api);
    fireEvent.click(within(row("list_issues")).getByTestId("connector-tool-relabel"));
    await waitFor(() => expect(within(row("list_issues")).getByTestId("connector-tool-label").dataset["label"]).toBe("read"));
    expect(calls.filter((c) => c.method === "PUT")).toEqual([{ method: "PUT", url: "/api/mcp-connectors/linear/tools/list_issues/label", body: JSON.stringify({ label: "read" }) }]);
    const lab = within(row("list_issues")).getByTestId("connector-tool-label");
    expect(lab.dataset["held"]).toBeUndefined();
    expect(lab.textContent).toContain("set by an owner");
  });

  it("a server without the labels GET still shows the held badge", async () => {
    const { api } = fakeApi(held);
    let asked = 0;
    api.mcpLabels = async (s: string) => { asked++; throw new Error(`no ${s}`); };
    await mount(api);
    await waitFor(() => expect(asked).toBe(1));
    expect(within(row("list_issues")).getByTestId("connector-tool-label").textContent).toContain("held");
    expect(screen.queryByTestId("connector-tool-label-when")).toBeNull();
  });

  it("zh-CN has the strings", async () => {
    act(() => setLocale("zh-CN"));
    const { api } = fakeApi(labelled);
    await mount(api);
    expect(within(row("list_issues")).getByTestId("connector-tool-label").textContent).toContain("读 · 来自工具的提示");
    expect(within(row("list_issues")).getByTestId("connector-tool-relabel").textContent).toBe("标为写");
  });

  it("zh-CN has the held string", async () => {
    act(() => setLocale("zh-CN"));
    const { api } = fakeApi(held);
    await mount(api);
    expect(within(row("list_issues")).getByTestId("connector-tool-label").textContent).toContain("写 · 按写处理");
  });
});
