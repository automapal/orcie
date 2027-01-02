// #2035 slice 2 [automapal-orcie-frontend] (docs/design/d1662-chat-channels.md §15): chat groups as rooms, the web part.
// The binding form has no room picker: the owner ticks agents (in tick order, the first is the default; none is allowed) and
// pairing makes the room. A `room` binding's row says so. The room's header shows the channel as `chat-room-badge`, the members
// panel marks the default agent and offers "Make default" on the others, and a roster note says how a group picks an agent.
// en + zh-CN.
// Fails on main: `mode`/`agentIds` aren't parsed, the form posts a room and one agent, and none of the §15.6 testids exist.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../src/i18n";
import { pluginRowOf, type Api, type PluginRow } from "../../src/api";
import type { AgentView, ConversationView } from "../../src/contract";
import { PluginChannels } from "../../src/PluginChannels";
import { RoomChannelsBadge } from "../../src/RoomChannelsBadge";
import { ChatHeader } from "../../src/ChatHeader";
import {
  bindingAgents, channelBindingOf, roomChannelsOf, type ChannelBinding, type PluginChannelsView, type RoomChannel,
} from "../../src/channelBindings";

const B1 = "1".repeat(32);
const B2 = "2".repeat(32);
const NOW = Date.parse("2026-12-13T12:00:00.000Z");
const wire = (over: Record<string, unknown> = {}) => ({
  bindingId: B1, channelId: "team", groupLabel: "G1 sales", grant: "discuss", senders: "all", state: "pairing",
  deliveredToday: 0, refusedToday: 0, rules: [], createdAt: "2026-12-01T00:00:00.000Z", mode: "room", agentIds: ["ag_2", "ag_1"], ...over,
});
const roomBinding = (over: Record<string, unknown> = {}): ChannelBinding => channelBindingOf(wire(over))!;
const row = (): PluginRow => pluginRowOf({
  id: "bridge", name: "Chat bridge", version: "1.0.0", author: "Ex", badge: "verified", state: "running", signInOnly: 0, slots: [],
  grants: { ports: { channels: [{ id: "team", label: "Team chat", secrets: [] }] }, net: [], secrets: [], people: [] },
})!;
const AGENTS = [{ id: "ag_1", name: "Ann" }, { id: "ag_2", name: "Bo" }, { id: "ag_3", name: "Cy" }] as unknown as AgentView[];
const conv = (id: string, title: string, memberIds: string[]) =>
  ({ id, kind: "room", title, unread: 0, lastSeq: 0, lastMessageAt: null, memberIds, lastPreview: "" }) as unknown as ConversationView;

function setup(v: PluginChannelsView) {
  const api = {
    pluginChannels: vi.fn(async () => v),
    agents: vi.fn(async () => AGENTS),
    addChannelBinding: vi.fn(async () => ({ binding: roomBinding({ bindingId: B2, groupLabel: "G2" }), code: "orcie-ABCDEFGH",
      expiresAt: "2026-12-13T12:10:00.000Z" })),
    revokeChannelBinding: vi.fn(async () => {}),
  };
  render(<PluginChannels api={api as unknown as Api} row={row()} rowId="p1" blocked={undefined} noteFor={() => undefined}
    onNote={vi.fn()} signedOut={() => false} fail2fa={vi.fn()} markBusy={() => true} isBusy={() => false}
    conversations={[conv("c_9", "G1 sales", ["ag_1", "ag_2"])]} now={() => NOW} />);
  return api;
}
const view = (bindings: ChannelBinding[]): PluginChannelsView => ({ tenants: ["T1"], bindings, audit: [], refusesGuests: [] });

afterEach(() => { act(() => setLocale("en")); });

describe("#2035 room bindings on the wire", () => {
  it("reads a room binding without a room yet, keeps its agents in order and drops bad ids", () => {
    const b = channelBindingOf(wire({ agentIds: ["ag_2", "", "ag_1", "ag_2", 7] }))!;
    expect(b.mode).toBe("room");
    expect(b.conversationId).toBeUndefined();
    expect(b.agentIds).toEqual(["ag_2", "ag_1"]);
    expect(bindingAgents(b)).toEqual(["ag_2", "ag_1"]);
  });
  it("a binding with no mode is an agent binding and still needs its room and agent", () => {
    const old = channelBindingOf(wire({ mode: undefined, agentIds: undefined, conversationId: "c_1", agentId: "ag_1" }))!;
    expect(old.mode).toBe("agent");
    expect(bindingAgents(old)).toEqual(["ag_1"]);
    expect(channelBindingOf(wire({ mode: undefined, agentIds: undefined }))).toBeUndefined();
  });
  it("roomChannels says the mode, and the default agent only for a room binding", () => {
    const cs = roomChannelsOf({ channels: [
      { bindingId: B1, pluginId: "bridge", pluginName: "Chat bridge", groupLabel: "G1", state: "on", mode: "room", agentId: "ag_2" },
      { bindingId: B2, pluginId: "bridge", pluginName: "Chat bridge", groupLabel: "G2", state: "on", mode: "agent", agentId: "ag_1" },
    ] });
    expect(cs.map((c) => [c.mode, c.agentId])).toEqual([["room", "ag_2"], ["agent", undefined]]);
  });
});

describe("#2035 the binding form ticks agents", () => {
  it("has no room picker and posts the ticked agents in tick order; the first is marked default", async () => {
    const api = setup(view([]));
    fireEvent.click(await screen.findByTestId("plugins-channel-add"));
    expect(screen.queryByTestId("plugins-channel-room")).toBeNull();
    expect(screen.queryByTestId("plugins-channel-agent")).toBeNull();
    expect(screen.queryByTestId("plugins-channel-hand")).toBeNull();
    const box = await screen.findByTestId("binding-agents");
    const tick = (name: string) => within(box).getByRole("checkbox", { name: new RegExp(name) });
    await waitFor(() => expect(tick("Ann")).toHaveFocus());
    fireEvent.click(tick("Cy"));
    fireEvent.click(tick("Ann"));
    fireEvent.click(tick("Bo"));
    fireEvent.click(tick("Cy"));
    expect(within(box).getByTestId("binding-agent-default").closest("label")).toHaveTextContent("Ann");
    expect(within(box).getAllByTestId("binding-agent-default")).toHaveLength(1);
    expect(screen.getByTestId("plugins-channel-room-replies")).toHaveTextContent("the answer of any agent in the room goes back to the group");
    fireEvent.change(screen.getByTestId("plugins-channel-label"), { target: { value: "G2" } });
    fireEvent.click(screen.getByTestId("plugins-channel-add-submit"));
    await screen.findByTestId("plugins-channel-code");
    expect(api.addChannelBinding).toHaveBeenCalledWith("bridge", {
      channelId: "team", agentIds: ["ag_1", "ag_2"], grant: "discuss", senders: "all", groupLabel: "G2", secrets: {},
    });
  });
  it("allows no agent at all", async () => {
    const api = setup(view([]));
    fireEvent.click(await screen.findByTestId("plugins-channel-add"));
    fireEvent.change(screen.getByTestId("plugins-channel-label"), { target: { value: "G2" } });
    fireEvent.click(screen.getByTestId("plugins-channel-add-submit"));
    await screen.findByTestId("plugins-channel-code");
    expect(api.addChannelBinding).toHaveBeenCalledWith("bridge", expect.objectContaining({ agentIds: [] }));
  });
  it("the execute warning speaks of any agent in the room", async () => {
    setup(view([]));
    fireEvent.click(await screen.findByTestId("plugins-channel-add"));
    fireEvent.click(screen.getByRole("radio", { name: /use tools/i }));
    expect(screen.getByTestId("plugins-channel-execute-warn")).toHaveTextContent("make any agent in this room use its tools");
  });
  it("a room binding's row says the room is made on pairing and lists its agents, the default first", async () => {
    setup(view([roomBinding(), roomBinding({ bindingId: B2, state: "on", conversationId: "c_9", agentId: "ag_2", agentIds: ["ag_2", "ag_1"] })]));
    const rows = await screen.findAllByTestId("plugins-channel-binding");
    await waitFor(() => expect(within(rows[1]!).getByTestId("plugins-channel-agents")).toHaveTextContent("Bo (default), Ann"));
    expect(rows[0]).toHaveTextContent("(room made on pairing)");
    expect(within(rows[0]!).getByTestId("plugins-channel-agents")).toHaveTextContent("Bo, Ann");
    expect(rows[1]).toHaveTextContent("G1 sales");
  });
  it("zh-CN: the card says the group is connected as new rooms", async () => {
    act(() => setLocale("zh-CN"));
    setup(view([]));
    expect(await screen.findByText(/连接为新的聊天室/)).toHaveTextContent(
      "把“Team chat”连接为新的聊天室。已连接群里的人无需Orcie 账号即可作为访客给你加入该聊天室的智能体发消息，智能体的回答会发回该群。");
  });
});

const ch = (over: Partial<RoomChannel> = {}): RoomChannel =>
  ({ bindingId: B1, pluginId: "bridge", pluginName: "Chat bridge", groupLabel: "G1 sales", state: "on", mode: "room", agentId: "ag_2", ...over });

describe("#2035 the chat room's header", () => {
  it("shows the channel as the room's badge and hands the channels up", async () => {
    const onLoaded = vi.fn();
    render(<RoomChannelsBadge load={async () => [ch()]} onRevoke={vi.fn()} onLoaded={onLoaded} />);
    expect(await screen.findByTestId("chat-room-badge")).toHaveTextContent("Connected to G1 sales via Chat bridge");
    expect(onLoaded).toHaveBeenCalledWith([ch()]);
    // The §11 menu is the same one.
    fireEvent.click(screen.getByTestId("room-channel-badge"));
    expect(screen.getByTestId("room-channel-revoke")).toBeInTheDocument();
  });
  it("an agent binding is no chat room", async () => {
    render(<RoomChannelsBadge load={async () => [ch({ mode: "agent", agentId: undefined })]} onRevoke={vi.fn()} />);
    await screen.findByTestId("room-channel-badge");
    expect(screen.queryByTestId("chat-room-badge")).toBeNull();
  });
  const members = [{ id: "ag_1", name: "Ann", status: "idle" }, { id: "ag_2", name: "Bo", status: "idle" },
    { id: "rx_1", name: "Far", status: "idle", remote: true }];
  const header = (chatRoom?: Parameters<typeof ChatHeader>[0]["chatRoom"]) =>
    render(<ChatHeader conversation={conv("c_9", "G1 sales", ["ag_1", "ag_2"])} working={false} isOwner members={members} chatRoom={chatRoom} />);
  it("marks the default agent, offers Make default on the other local agents, and says how the group picks one", async () => {
    const onMakeDefault = vi.fn(async () => {});
    header({ defaultAgentId: "ag_2", onMakeDefault });
    const mark = screen.getByTestId("chat-default-agent");
    expect(mark).toHaveAttribute("data-id", "ag_2");
    expect(mark.closest("li")).toHaveTextContent("Bo");
    const make = screen.getAllByTestId("chat-make-default");
    expect(make).toHaveLength(1);
    expect(make[0]!.closest("li")).toHaveTextContent("Ann");
    expect(screen.getByTestId("chat-roster-note")).toHaveTextContent("like \"@Ann your question\". Without a name, the default agent answers.");
    fireEvent.click(make[0]!);
    fireEvent.click(make[0]!);
    await waitFor(() => expect(onMakeDefault).toHaveBeenCalledTimes(1));
    expect(onMakeDefault).toHaveBeenCalledWith("ag_1");
  });
  it("a failed Make default is said in the row; with no default the note says so", async () => {
    header({ defaultAgentId: undefined, onMakeDefault: vi.fn(async () => { throw new Error("no"); }) });
    expect(screen.queryByTestId("chat-default-agent")).toBeNull();
    expect(screen.getByTestId("chat-roster-note")).toHaveTextContent("No agent is the default yet");
    fireEvent.click(screen.getAllByTestId("chat-make-default")[1]!);
    expect(await screen.findByTestId("chat-make-default-error")).toHaveTextContent("Couldn't make Bo the default.");
  });
  it("a plain room has none of it", () => {
    header(undefined);
    expect(screen.queryByTestId("chat-make-default")).toBeNull();
    expect(screen.queryByTestId("chat-roster-note")).toBeNull();
  });
  it("zh-CN", () => {
    act(() => setLocale("zh-CN"));
    header({ defaultAgentId: "ag_2", onMakeDefault: vi.fn(async () => {}) });
    expect(screen.getByTestId("chat-default-agent")).toHaveTextContent("默认");
    expect(screen.getByTestId("chat-make-default")).toHaveTextContent("设为默认");
    expect(screen.getByTestId("chat-roster-note")).toHaveTextContent("“@Ann 你的问题”");
  });
});
