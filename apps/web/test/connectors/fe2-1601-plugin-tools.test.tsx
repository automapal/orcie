// #1601 slice 4b (plugin-agent-ports.md §4.1 item 2, §4.3, §4.5, §7) [automapal-orcie-fe-2]: Agent settings → Tools lists each
// installed plugin's tools after the servers, under the plugin's name (plain text, cut to 40) with the plugin tag. A ticked tool
// gets the same who and approval as a server's tool (default from the label), and "Answer its own messages", unticked by default,
// with what it risks. The description is quoted as the plugin's own. The server half is mocked in the shape asked of be: the view
// has `plugins: [{id, installId, name, tools: [{name, label, description?}]}]`, a tick is `{name, who?, approval?, ownReplies?}`
// under `server: <plugin id>`, and picks read back with an `ownReplies` record next to `who` and `approval`.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "../../src/i18n";
import { Api, localMcpOf } from "../../src/api";
import { ConnectorsSection, pluginShownName } from "../../src/ConnectorsSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const server = { name: "linear", transport: "http", host: "linear.example.com", envNames: [], headerNames: ["Authorization"], source: { kind: "user" } };
const conn = { name: "linear", host: "linear.example.com", headers: { Authorization: { entry: "v_entry00001", bearer: true } },
  tools: [{ name: "list_issues", label: "read", labelSource: "annotation" }], refreshedAt: "2026-12-22T10:00:00Z" };
const bridge = (name = "Chat bridge") => ({ id: "chat-bridge", installId: "in_01", name, tools: [
  { name: "send_reply", label: "write", description: "Reply in the thread the message came from." },
  { name: "lookup_order", label: "read", description: "Look up an order by its number." },
] });
type Tick = string | { name: string; who?: unknown; approval?: string; ownReplies?: true };
type Call = { method: string; url: string; body?: string };
const readShape = (b: { connectors: { server: string; tools: Tick[] }[] }) => b.connectors.map((c) => {
  const of = (k: "who" | "approval" | "ownReplies") => Object.fromEntries(c.tools.flatMap((t) => (typeof t === "string" || t[k] === undefined ? [] : [[t.name, t[k]]])));
  const who = of("who"), approval = of("approval"), ownReplies = of("ownReplies");
  return { server: c.server, tools: c.tools.map((t) => (typeof t === "string" ? t : t.name)), ...(Object.keys(who).length ? { who } : {}),
    ...(Object.keys(approval).length ? { approval } : {}), ...(Object.keys(ownReplies).length ? { ownReplies } : {}) };
});
function fakeApi(opts: { plugins?: object[]; picked?: object[]; servers?: boolean } = {}) {
  const calls: Call[] = [];
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET", body = init?.body ? String(init.body) : undefined;
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "x" });
    if (u === "/api/vault") return json({ entries: [] });
    calls.push({ method, url: u, ...(body ? { body } : {}) });
    if (u.startsWith("/api/local/mcp")) return json({ servers: opts.servers === false ? [] : [server], connectors: opts.servers === false ? [] : [conn],
      picked: opts.picked ?? [], plugins: opts.plugins ?? [bridge()] });
    if (method === "PUT" && u === "/api/agents/a1/mcp-connectors") return json({ connectors: readShape(JSON.parse(body!)) });
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  return { api, calls };
}
async function mount(api: Api) {
  await api.session();
  render(<ConnectorsSection api={api} agentId="a1" name="Ada" />);
  await screen.findByTestId("plugin-tools");
}
const tool = (name: string) => screen.getAllByTestId("plugin-tool").find((li) => li.dataset["name"] === name)!;
const puts = (calls: Call[]) => calls.filter((c) => c.method === "PUT" && c.url === "/api/agents/a1/mcp-connectors").map((c) => JSON.parse(c.body!));
const save = async () => {
  await act(async () => { fireEvent.click(screen.getByTestId("connectors-save")); });
  await screen.findByTestId("connectors-saved");
};
afterEach(() => { act(() => setLocale("en")); });

describe("#1601 Agent settings → Tools: a plugin's tools", () => {
  it("lists them after the servers under the plugin's name with the plugin tag, the label and the plugin's own words", async () => {
    const { api } = fakeApi();
    await mount(api);
    expect(screen.getByTestId("connectors-list")).toBeInTheDocument();
    const group = screen.getByTestId("plugin-tool-group");
    expect(group.dataset["id"]).toBe("chat-bridge");
    expect(within(group).getByTestId("plugin-tool-group-name")).toHaveTextContent("Chat bridge");
    expect(within(group).getByTestId("plugin-tool-group-tag")).toHaveTextContent("plugin");
    expect(screen.getByRole("list", { name: "Tools from Chat bridge (plugin)" })).toBeInTheDocument();
    expect(within(tool("send_reply")).getByTestId("plugin-tool-label")).toHaveTextContent("Write");
    expect(within(tool("lookup_order")).getByTestId("plugin-tool-label")).toHaveTextContent("Read");
    expect(within(tool("send_reply")).getByTestId("plugin-tool-desc"))
      .toHaveTextContent("“Reply in the thread the message came from.” (as the plugin describes it)");
    expect(screen.getByTestId("plugin-tools-advice")).toHaveTextContent(/support agent that knows little about this workspace/);
    expect(screen.getByTestId("plugin-tools").textContent).not.toMatch(/connector/i);
  });

  it("every tool starts unticked, with no who, approval or own-messages tick until ticked", async () => {
    const { api } = fakeApi();
    await mount(api);
    for (const t of ["send_reply", "lookup_order"]) {
      expect(within(tool(t)).getByTestId<HTMLInputElement>("plugin-tool-pick").checked).toBe(false);
      for (const id of ["plugin-tool-who", "plugin-tool-approval", "plugin-tool-own-replies", "plugin-tool-risk"]) expect(within(tool(t)).queryByTestId(id)).toBeNull();
    }
    expect(screen.queryByTestId("connectors-save")).toBeNull();
  });

  it("a ticked tool gets who (default from the label), approval for a write tool, and the own-messages tick unticked with its risk", async () => {
    const { api } = fakeApi();
    await mount(api);
    fireEvent.click(within(tool("send_reply")).getByTestId("plugin-tool-pick"));
    fireEvent.click(within(tool("lookup_order")).getByTestId("plugin-tool-pick"));
    const who = within(tool("send_reply")).getByTestId<HTMLSelectElement>("plugin-tool-who");
    expect(who.value).toBe("default");
    expect([...who.options].map((o) => o.value)).toEqual(["default", "owners_and_members", "owners"]);
    expect(screen.getByLabelText("Who can have Ada use send_reply")).toBe(who);
    const appr = within(tool("send_reply")).getByTestId<HTMLSelectElement>("plugin-tool-approval");
    expect(appr.value).toBe("always");
    expect(screen.getByLabelText("Before Ada uses send_reply")).toBe(appr);
    expect(within(tool("lookup_order")).queryByTestId("plugin-tool-approval")).toBeNull();
    expect(within(tool("lookup_order")).getByTestId("plugin-tool-who")).toBeInTheDocument();
    const own = within(tool("send_reply")).getByTestId<HTMLInputElement>("plugin-tool-own-replies");
    expect(own.checked).toBe(false);
    expect(own).toHaveAccessibleName("Let Ada use send_reply to answer Chat bridge's own messages without asking you");
    expect(own).toHaveAccessibleDescription("Anyone in that chat can try to make the agent send them what it knows here.");
    expect(own.closest("label")).toHaveTextContent("Answer its own messages without asking you, only in the thread each came from.");
    expect(within(tool("send_reply")).getByTestId("plugin-tool-risk")).toHaveTextContent("Anyone in that chat can try");
  });

  it("saves under the plugin id: a plain tick stays a name; who, approval and the own-messages tick go in one tick and read back", async () => {
    const { api, calls } = fakeApi();
    await mount(api);
    fireEvent.click(within(tool("send_reply")).getByTestId("plugin-tool-pick"));
    fireEvent.click(within(tool("lookup_order")).getByTestId("plugin-tool-pick"));
    fireEvent.change(within(tool("send_reply")).getByTestId("plugin-tool-who"), { target: { value: "owners_and_members" } });
    fireEvent.change(within(tool("send_reply")).getByTestId("plugin-tool-approval"), { target: { value: "never" } });
    fireEvent.click(within(tool("send_reply")).getByTestId("plugin-tool-own-replies"));
    await save();
    expect(puts(calls)[0]).toEqual({ connectors: [{ server: "chat-bridge", tools: ["lookup_order",
      { name: "send_reply", who: "owners_and_members", approval: "never", ownReplies: true }] }] });
    expect(within(tool("send_reply")).getByTestId<HTMLInputElement>("plugin-tool-own-replies").checked).toBe(true);
    expect(within(tool("send_reply")).getByTestId<HTMLSelectElement>("plugin-tool-approval").value).toBe("never");
    expect(screen.queryByTestId("connectors-save")).toBeNull();
  });

  it("a saved own-messages tick reads back; unticking the tool drops it, and ticking again starts unticked", async () => {
    const picked = [{ server: "chat-bridge", tools: ["send_reply"], ownReplies: { send_reply: true } }];
    const { api, calls } = fakeApi({ picked });
    await mount(api);
    expect(within(tool("send_reply")).getByTestId<HTMLInputElement>("plugin-tool-own-replies").checked).toBe(true);
    fireEvent.click(within(tool("send_reply")).getByTestId("plugin-tool-pick"));
    fireEvent.click(within(tool("send_reply")).getByTestId("plugin-tool-pick"));
    expect(within(tool("send_reply")).getByTestId<HTMLInputElement>("plugin-tool-own-replies").checked).toBe(false);
    await save();
    expect(puts(calls)[0]).toEqual({ connectors: [{ server: "chat-bridge", tools: ["send_reply"] }] });
  });

  it("lists them with no servers found too, and keeps a plugin's name plain text cut to 40", async () => {
    const long = "<b>Bridge</b>" + "x".repeat(60);
    const { api } = fakeApi({ servers: false, plugins: [bridge(long)] });
    await mount(api);
    expect(screen.getByTestId("connectors-none")).toBeInTheDocument();
    const name = screen.getByTestId("plugin-tool-group-name");
    expect(Array.from(name.textContent ?? "")).toHaveLength(40);
    expect(name.textContent?.startsWith("<b>Bridge</b>")).toBe(true);
    expect(name.querySelector("b")).toBeNull();
    expect(pluginShownName("短".repeat(45))).toBe("短".repeat(39) + "…");
  });

  it("shows no plugin list when no plugin gives tools", async () => {
    const { api } = fakeApi({ plugins: [] });
    await api.session();
    render(<ConnectorsSection api={api} agentId="a1" name="Ada" />);
    await screen.findByTestId("connector-tools");
    expect(screen.queryByTestId("plugin-tools")).toBeNull();
    expect(screen.queryByTestId("plugin-tools-advice")).toBeNull();
  });

  it("speaks Chinese", async () => {
    act(() => setLocale("zh-CN"));
    const { api } = fakeApi();
    await mount(api);
    fireEvent.click(within(tool("send_reply")).getByTestId("plugin-tool-pick"));
    expect(screen.getByTestId("plugin-tool-group-tag")).toHaveTextContent("插件");
    expect(screen.getByRole("list", { name: "来自 Chat bridge（插件）的工具" })).toBeInTheDocument();
    expect(within(tool("send_reply")).getByTestId("plugin-tool-desc")).toHaveTextContent("（插件自己的描述）");
    expect(within(tool("send_reply")).getByTestId("plugin-tool-own-replies").closest("label")).toHaveTextContent("无需询问你即可回复它自己的消息");
    expect(within(tool("send_reply")).getByTestId("plugin-tool-risk")).toHaveTextContent("该聊天中的任何人");
    expect(screen.getByTestId("plugin-tools").textContent).not.toMatch(/连接器/);
  });
});

describe("#1601 the plugin tools in the view", () => {
  it("drops a plugin without id, install or name, a tool without a name or a read/write label, and repeats", () => {
    const v = localMcpOf({ servers: [], connectors: [], picked: [], plugins: [
      { id: "chat-bridge", installId: "in_01", name: "Chat bridge", tools: [
        { name: "send_reply", label: "write" }, { name: "send_reply", label: "write" }, { name: "x", label: "admin" }, { label: "read" },
        { name: "lookup_order", label: "read", description: "Look up." }] },
      { id: "no-install", name: "N", tools: [{ name: "a", label: "read" }] },
      { id: "no-tools", installId: "in_02", name: "T", tools: [{ name: "a", label: "nope" }] },
      "junk",
    ] });
    expect(v.plugins).toEqual([{ id: "chat-bridge", installId: "in_01", name: "Chat bridge", tools: [
      { name: "send_reply", label: "write" }, { name: "lookup_order", label: "read", description: "Look up." }] }]);
  });
  it("reads an own-messages tick only on a ticked tool", () => {
    const v = localMcpOf({ servers: [], connectors: [], plugins: [],
      picked: [{ server: "chat-bridge", tools: ["send_reply"], ownReplies: { send_reply: true, lookup_order: true, other: "yes" } }] });
    expect(v.picked?.[0]?.ownReplies).toEqual({ send_reply: true });
  });
});
