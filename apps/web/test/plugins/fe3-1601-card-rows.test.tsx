// #1601 slice 4a [automapal-orcie-fe-3] (docs/design/plugin-agent-ports.md §2, §3.1, §4.1, §4.3, §7): the approval card's new rows. A
// `ports.messages` entry needs a room (and may name one thread) while ticked; the member line; read and write tools quoted as the plugin
// describes them; the agents picker (none until chosen); the own-messages tick (unticked). The Remove confirm gains the counts line.
// en + zh-CN in §7's words. Fails on main: the rows, their strings, pluginAgentPorts and `PluginRow.removes` don't exist there.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale, t } from "../../src/i18n";
import { Api, pluginPendingOf, pluginRowOf, type PluginApproval, type PluginPending } from "../../src/api";
import type { AgentView, ConversationView, MessageView } from "../../src/contract";
import { PluginApproveForm } from "../../src/PluginApproveForm";
import { PluginInstall } from "../../src/PluginInstall";
import { PluginsInstalledSection } from "../../src/PluginsInstalledSection";
import { messagesEntriesOf, targetRooms, toolEntriesOf } from "../../src/pluginAgentPorts";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const DESC = "Look up a <b>ticket</b> by its id";
const raw = (over: Record<string, unknown> = {}) => ({
  pendingId: "p_1", badge: "verified",
  manifest: {
    id: "desk", name: "Desk", version: "1.0.0", author: "Ex", orcieApi: "^1", entry: "dist/index.js", runtime: "node20",
    ports: { messages: [{ id: "tickets", label: "New tickets", as: ["self", "member"] }] }, net: [], people: ["link"],
    tools: [
      { name: "find_ticket", label: "read", description: DESC, inputSchema: { type: "object" } },
      { name: "reply_ticket", label: "write", description: "Reply on a ticket", inputSchema: { type: "object" } },
    ],
    ...over,
  },
});
const pending = (over: Record<string, unknown> = {}): PluginPending => pluginPendingOf(raw(over))!;
const room = (id: string, title: string, over: Partial<ConversationView> = {}) =>
  ({ id, kind: "room", title, unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [], lastPreview: "", ...over }) as ConversationView;
const agent = (id: string, name: string) => ({ id, name }) as unknown as AgentView;
const msg = (seq: number, text: string) => ({ conversationId: "c_1", seq, text }) as unknown as MessageView;
const ROOMS = [room("c_1", "Support"), room("c_2", "Sales")];
const AGENTS = [agent("a_1", "Ada"), agent("a_2", "Bo")];

function form(p: PluginPending = pending(), props: { rooms?: ConversationView[]; agents?: AgentView[] } = {}) {
  const onApprove = vi.fn<(a: PluginApproval) => void>();
  const loadThreads = vi.fn(async () => [msg(7, "Printer is   on fire\nagain")]);
  render(<PluginApproveForm pending={p} busy={false} error={false} errorId="e" onApprove={onApprove} onCancel={vi.fn()}
    rooms={props.rooms ?? ROOMS} agents={props.agents ?? AGENTS} loadThreads={loadThreads} />);
  return { onApprove, loadThreads };
}
const grantBox = (k: string) => screen.getAllByTestId("plugins-grant").find((el) => el.getAttribute("data-grant") === k) as HTMLInputElement;
const submit = () => fireEvent.click(screen.getByTestId("plugins-approve-submit"));
const target = () => screen.getByTestId("plugins-messages-target") as HTMLSelectElement;

afterEach(() => { act(() => setLocale("en")); });

describe("#1601 manifest parsing", () => {
  it("keeps well-formed messages entries and tools, drops the rest", () => {
    expect(messagesEntriesOf([
      { id: "ok", label: "Ok", as: ["self"] }, { id: "Bad", label: "x", as: ["self"] }, { id: "none", label: "x", as: [] },
      { id: "ok", label: "dup", as: ["self"] }, { id: "mem", label: "M", as: ["member"] },
    ], [])).toEqual([{ id: "ok", label: "Ok", as: ["self"] }]);
    expect(toolEntriesOf([
      { name: "a", label: "read", description: "d", inputSchema: { type: "object" } },
      { name: "b c", label: "read", description: "d", inputSchema: { type: "object" } },
      { name: "d", label: "admin", description: "d", inputSchema: { type: "object" } },
      { name: "e", label: "write", description: "", inputSchema: { type: "object" } },
      { name: "f", label: "write", description: "d", inputSchema: { type: "array" } },
    ]).map((x) => x.name)).toEqual(["a"]);
    const p = pending();
    expect(p.manifest.ports.messages).toEqual([{ id: "tickets", label: "New tickets", as: ["self", "member"] }]);
    expect(p.manifest.tools?.map((x) => [x.name, x.label])).toEqual([["find_ticket", "read"], ["reply_ticket", "write"]]);
  });

  it("offers only rooms that are not mirrors, archived or DMs", () => {
    const cs = [room("c_1", "A"), room("c_2", "B", { archived: true }), room("c_3", "C", { mirror: {} as never }), room("c_4", "D", { kind: "owner-dm" })];
    expect(targetRooms(cs).map((c) => c.id)).toEqual(["c_1"]);
  });

  it("reads a row's removes only when all three counts are well formed", () => {
    const base = { id: "desk", name: "Desk", version: "1.0.0", author: "Ex", badge: "verified", state: "running", signInOnly: 0, grants: { ports: {}, net: [], secrets: [], people: [] }, slots: [] };
    expect(pluginRowOf({ ...base, removes: { tools: 2, agents: 3, room: "Support" } })?.removes).toEqual({ tools: 2, agents: 3, room: "Support" });
    expect(pluginRowOf({ ...base, removes: { tools: -1, agents: 3, room: "Support" } })?.removes).toBeUndefined();
    expect(pluginRowOf(base)?.removes).toBeUndefined();
  });
});

describe.each(["en", "zh-CN"] as const)("#1601 approval card rows (%s)", (locale) => {
  it("shows each row in §7's words, the plugin's text plain and marked as the plugin's", () => {
    act(() => setLocale(locale));
    form();
    const li = (k: string) => grantBox(k).closest("li")!;
    expect(li("port:messages:tickets").querySelector("label")!.textContent).toBe(t("plugins.grant.messages", { label: "New tickets" }) + " " + t("plugins.grant.asDescribed"));
    expect(grantBox("port:messages:tickets:member").closest("label")!.textContent).toBe(t("plugins.grant.messagesMember", { name: "Desk" }));
    const read = li("tool:find_ticket").querySelector("label")!;
    expect(read.textContent).toBe(t("plugins.grant.toolRead", { name: "find_ticket", description: DESC }) + " " + t("plugins.grant.asDescribed"));
    expect(read.querySelector("b")).toBeNull();
    expect(read.querySelector("code")!.textContent).toBe("find_ticket");
    expect(li("tool:reply_ticket").querySelector("label")!.textContent).toContain(t("plugins.grant.toolWrite", { name: "reply_ticket", description: "Reply on a ticket" }));
    expect(within(screen.getByTestId("plugins-tools")).getByText(t("plugins.approve.tools"))).toBeTruthy();
    expect(within(screen.getByTestId("plugins-agents")).getByText(t("plugins.grant.agents"))).toBeTruthy();
    for (const k of ["port:messages:tickets", "port:messages:tickets:member", "tool:find_ticket", "tool:reply_ticket"]) expect(grantBox(k).checked).toBe(true);
    expect(screen.getAllByTestId("plugins-agent").map((b) => (b as HTMLInputElement).checked)).toEqual([false, false]);
    const own = screen.getAllByTestId("plugins-own-messages") as HTMLInputElement[];
    expect(own.map((b) => [b.getAttribute("data-tool"), b.checked])).toEqual([["find_ticket", false], ["reply_ticket", false]]);
    expect(own[0]!.closest("label")!.textContent).toBe(t("plugins.grant.ownMessages"));
    expect(screen.getByRole("combobox", { name: t("plugins.messages.room") })).toBe(target());
  });

  it("a ticked entry with no room blocks Approve, says why and focuses the picker; unticking it unblocks", () => {
    act(() => setLocale(locale));
    const { onApprove } = form();
    expect(target().getAttribute("aria-invalid")).toBe("true");
    expect(target().required).toBe(true);
    const note = screen.getByTestId("plugins-messages-blocks");
    expect(note.textContent).toBe(t("plugins.messages.blocks", { label: "New tickets" }));
    expect(target().getAttribute("aria-describedby")).toBe(note.id);
    expect(screen.getByTestId("plugins-approve-submit").getAttribute("aria-disabled")).toBe("true");
    submit();
    expect(onApprove).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(target());
    fireEvent.click(grantBox("port:messages:tickets"));
    expect(screen.queryByTestId("plugins-messages-target")).toBeNull();
    expect(screen.queryByTestId("plugins-messages-blocks")).toBeNull();
    // With no messages entry ticked the own-messages tick still shows: the manifest has entries, they may be ticked later.
    submit();
    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(onApprove.mock.calls[0]![0].messages).toEqual([]);
  });

  it("with no room to choose, says so", () => {
    act(() => setLocale(locale));
    form(pending(), { rooms: [] });
    expect(screen.getByTestId("plugins-messages-no-rooms").textContent).toBe(t("plugins.messages.noRooms"));
  });

  it("with no agents, says so; unticking every tool hides the picker", () => {
    act(() => setLocale(locale));
    form(pending(), { agents: [] });
    expect(screen.getByTestId("plugins-agents-none").textContent).toBe(t("plugins.grant.agentsNone"));
    fireEvent.click(grantBox("tool:find_ticket"));
    fireEvent.click(grantBox("tool:reply_ticket"));
    expect(screen.queryByTestId("plugins-agents")).toBeNull();
  });

  it("sends the room and thread, chosen agents, own-messages for ticked tools and asMember only with people:link", async () => {
    act(() => setLocale(locale));
    const { onApprove, loadThreads } = form();
    fireEvent.change(target(), { target: { value: "c_1" } });
    expect(loadThreads).toHaveBeenCalledWith("c_1");
    const thread = screen.getByTestId("plugins-messages-thread") as HTMLSelectElement;
    expect(within(thread).getByText(t("plugins.messages.newThread"))).toBeTruthy();
    await waitFor(() => expect(within(thread).getAllByRole("option")).toHaveLength(2));
    expect(within(thread).getAllByRole("option")[1]!.textContent).toBe("#7 Printer is on fire again");
    fireEvent.change(thread, { target: { value: "7" } });
    fireEvent.click(screen.getAllByTestId("plugins-agent")[1]!);
    fireEvent.click(screen.getAllByTestId("plugins-own-messages")[1]!);
    expect(screen.queryByTestId("plugins-messages-blocks")).toBeNull();
    submit();
    expect(onApprove.mock.calls[0]![0]).toMatchObject({
      messages: [{ id: "tickets", target: { conversationId: "c_1", parentSeq: 7 }, asMember: true }],
      tools: { names: ["find_ticket", "reply_ticket"], agents: ["a_2"], ownMessages: ["reply_ticket"] },
      grants: { people: ["link"] },
    });
    // Without people:link no post goes out as a member, and an unticked tool drops its own-messages tick.
    fireEvent.click(grantBox("people:link"));
    fireEvent.click(grantBox("tool:reply_ticket"));
    submit();
    const second = onApprove.mock.calls[1]![0];
    expect(second.messages).toEqual([{ id: "tickets", target: { conversationId: "c_1", parentSeq: 7 } }]);
    expect(second.tools).toEqual({ names: ["find_ticket"], agents: ["a_2"], ownMessages: [] });
  });

  it("a manifest without messages or tools sends neither and shows no new rows", () => {
    act(() => setLocale(locale));
    const { onApprove } = form(pending({ ports: { notify: [{ id: "n", label: "N" }] }, tools: undefined, people: undefined }));
    for (const id of ["plugins-tools", "plugins-agents", "plugins-messages-target", "plugins-own-messages", "plugins-as-described"]) expect(screen.queryByTestId(id)).toBeNull();
    submit();
    const a = onApprove.mock.calls[0]![0];
    expect("messages" in a || "tools" in a).toBe(false);
  });

  it("the own-messages tick shows only when the manifest has messages entries", () => {
    act(() => setLocale(locale));
    form(pending({ ports: {}, people: undefined }));
    expect(screen.getAllByTestId("plugins-grant").some((b) => b.getAttribute("data-grant") === "tool:find_ticket")).toBe(true);
    expect(screen.queryByTestId("plugins-own-messages")).toBeNull();
  });
});

type Call = { method: string; url: string };
async function makeApi(answer: (c: Call) => Response | undefined = () => undefined) {
  const calls: Call[] = [];
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    const c = { method, url: u };
    calls.push(c);
    const a = answer(c);
    if (a) return a;
    if (u === "/api/conversations") return json({ conversations: [...ROOMS, room("c_9", "Old", { archived: true })] });
    if (u === "/api/agents") return json({ agents: AGENTS });
    if (u.startsWith("/api/conversations/c_2/messages")) return json({ messages: [] });
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  await api.session();
  return { api, calls };
}

describe("#1601 install card reads rooms and agents", () => {
  it("only for a manifest that asks; archived rooms are left out; a room's threads are its top-level posts", async () => {
    const { api, calls } = await makeApi((c) => (c.url === "/api/plugins" ? json({ docker: true, plugins: [] }) : undefined));
    render(<PluginInstall api={api} onSignedOut={vi.fn()} opened={{ pending: pending(), seq: 1 }} />);
    await waitFor(() => expect(within(target()).getAllByRole("option").map((o) => o.textContent)).toEqual([t("plugins.messages.chooseRoom"), "Support", "Sales"]));
    await waitFor(() => expect(screen.getAllByTestId("plugins-agent")).toHaveLength(2));
    fireEvent.change(target(), { target: { value: "c_2" } });
    await waitFor(() => expect(calls.some((c) => c.url === "/api/conversations/c_2/messages?topOnly=1&limit=20")).toBe(true));
  });

  it("does not read them for a manifest without messages or tools", async () => {
    const { api, calls } = await makeApi((c) => (c.url === "/api/plugins" ? json({ docker: true, plugins: [] }) : undefined));
    render(<PluginInstall api={api} onSignedOut={vi.fn()} opened={{ pending: pending({ ports: { notify: [{ id: "n", label: "N" }] }, tools: undefined }), seq: 1 }} />);
    await screen.findByTestId("plugins-approve");
    expect(calls.some((c) => c.url === "/api/conversations" || c.url === "/api/agents")).toBe(false);
  });
});

describe.each(["en", "zh-CN"] as const)("#1601 Remove confirm counts (%s)", (locale) => {
  it("lists what goes when the server sends counts, and nothing new otherwise", async () => {
    act(() => setLocale(locale));
    const base = { name: "Desk", version: "1.0.0", author: "Ex", badge: "verified", state: "running", signInOnly: 0, grants: { ports: {}, net: [], secrets: [], people: [] }, slots: [] };
    const { api } = await makeApi((c) => (c.url === "/api/plugins" && c.method === "GET"
      ? json({ docker: true, plugins: [{ ...base, id: "desk", removes: { tools: 2, agents: 3, room: "Support" } }, { ...base, id: "plain", name: "Plain" }] }) : undefined));
    render(<PluginsInstalledSection api={api} onSignedOut={vi.fn()} />);
    await screen.findAllByTestId("plugins-row");
    const row = (id: string) => screen.getAllByTestId("plugins-row").find((r) => r.getAttribute("data-plugin") === id)!;
    fireEvent.click(within(row("desk")).getByTestId("plugins-remove"));
    expect(within(row("desk")).getByTestId("plugins-remove-counts").textContent).toBe(t("plugins.remove.counts", { n: 2, m: 3, room: "Support" }));
    fireEvent.click(within(row("plain")).getByTestId("plugins-remove"));
    expect(within(row("plain")).getByTestId("plugins-remove-confirm")).toBeTruthy();
    expect(within(row("plain")).queryByTestId("plugins-remove-counts")).toBeNull();
  });
});
