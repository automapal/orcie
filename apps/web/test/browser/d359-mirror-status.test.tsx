// C3 #359, guest mirror side: the guest owner's mirror shows the host's own agents in the room with their live state
// (dot) and the tool label only — in the header member list and in the mirror bar — and follows `room_activity` events
// without a reload. Never arguments, message text or output. [automapal-orcie-fe-3]
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import type { Api } from "../../src/api";
import type { MirrorInfo } from "../../src/contract";
import { setLocale } from "../../src/i18n";
import { cleanActivity, effectiveActivity, mirrorHostAgents, type LiveRoomActivity } from "../../src/roomActivity";

class FakeES {
  static last: FakeES | undefined;
  onmessage: ((e: { data: string }) => void) | null = null; onerror = null; onopen = null;
  constructor(public url: string) { FakeES.last = this; }
  close() { /* */ }
  emit(o: unknown) { this.onmessage?.({ data: JSON.stringify(o) }); }
}
afterEach(() => { act(() => setLocale("en")); localStorage.clear(); window.history.replaceState({}, "", "/"); FakeES.last = undefined; });

const mirrorOf = (o: Record<string, unknown>) => o as unknown as MirrorInfo;

function fakeApi(roomView: Record<string, unknown>, agents: unknown[] = []) {
  return {
    session: vi.fn(async () => ({ personId: "o", displayName: "Owner", role: "owner", status: "approved", canSend: true, secondFactorPassed: true, csrfToken: "t" })),
    conversations: vi.fn(async () => [roomView]), messages: vi.fn(async () => []),
    agents: vi.fn(async () => agents), people: vi.fn(async () => []), activity: vi.fn(async () => []),
    authMethods: vi.fn(async () => ({ google: false })), peers: vi.fn(async () => ({ peers: [], codes: [] })), providers: vi.fn(async () => []),
    version: vi.fn(async () => ({ version: "dev" })), csrfToken: () => "t",
  } as unknown as Api;
}

const HOST_ACTIVITY = [
  { agentId: "h1", name: "Scout", state: "working", tool: "bash" },
  { agentId: "h2", name: "Reader", state: "browsing" },
  { agentId: "h3", name: "Resting", state: "idle" },
];
const mirrorRoom = (hostActivity: unknown[] = HOST_ACTIVITY, extra: Record<string, unknown> = {}) => ({
  id: "m1", kind: "room", title: "Launch", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [], lastPreview: "",
  mirror: { hostOrg: "Acme", state: "active", agents: [{ agentId: "a1", name: "Mina" }], hostActivity }, ...extra,
});

describe("#359 mirror host activity: model helpers", () => {
  it("takes only a known state and a tool label with working/browsing, in the contract alphabet", () => {
    expect(cleanActivity("working", "bash")).toEqual({ state: "working", tool: "bash" });
    expect(cleanActivity("browsing", "web_search")).toEqual({ state: "browsing", tool: "web_search" });
    expect(cleanActivity("working", "rm -rf /")).toEqual({ state: "working" });
    expect(cleanActivity("working", "x".repeat(41))).toEqual({ state: "working" });
    expect(cleanActivity("idle", "bash")).toEqual({ state: "idle" });
    expect(cleanActivity("queued", "bash")).toEqual({ state: "idle" });
    expect(cleanActivity(undefined, undefined)).toEqual({ state: "idle" });
  });

  it("a live event wins over the snapshot, and an idle event hides an older working snapshot", () => {
    expect(effectiveActivity(undefined, { state: "working", tool: "bash" })).toEqual({ state: "working", tool: "bash" });
    expect(effectiveActivity({ state: "browsing" }, { state: "working", tool: "bash" })).toEqual({ state: "browsing" });
    expect(effectiveActivity({ state: "idle" }, { state: "working", tool: "bash" })).toEqual({ state: "idle" });
    expect(effectiveActivity(undefined, undefined)).toEqual({ state: "idle" });
  });

  it("mirrorHostAgents overlays live state on hostActivity, adds a named live-only agent, and shows none when ended", () => {
    const mirror = mirrorOf({ hostOrg: "Acme", state: "active", agents: [], hostActivity: HOST_ACTIVITY });
    const live: Record<string, LiveRoomActivity> = {
      h1: { state: "idle" },
      h2: { state: "working", tool: "web_search", name: "Reader" },
      h4: { state: "working", tool: "read", name: "Newbie" },
      h5: { state: "idle" },
    };
    const hosts = mirrorHostAgents(mirror, live);
    expect(hosts.map((h) => [h.agentId, h.name, h.activity.state, h.activity.tool])).toEqual([
      ["h1", "Scout", "idle", undefined],
      ["h2", "Reader", "working", "web_search"],
      ["h3", "Resting", "idle", undefined],
      ["h4", "Newbie", "working", "read"],
    ]);
    // Malformed ids are dropped; an ended mirror carries no host agents whatever the events said.
    expect(mirrorHostAgents(mirrorOf({ hostOrg: "Acme", state: "active", agents: [], hostActivity: [{ agentId: "bad id!", state: "working" }] }), undefined)).toEqual([]);
    expect(mirrorHostAgents(mirrorOf({ hostOrg: "Acme", state: "ended", agents: [], hostActivity: HOST_ACTIVITY }), live)).toEqual([]);
  });
});

describe("#359 mirror host activity: the guest's mirror view", () => {
  const openControls = () => { fireEvent.click(screen.getByTestId("mirror-menu")); fireEvent.click(screen.getByTestId("mirror-menu-agents")); };
  it("shows host agents' dot and tool label in the header member list and the room-header controls, never a profile button", async () => {
    window.history.replaceState({}, "", "/c/m1");
    render(<App api={fakeApi(mirrorRoom(), [{ id: "a1", name: "Mina", status: "idle" }])} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner canSend />);
    await waitFor(() => expect(FakeES.last).toBeDefined(), { timeout: 10_000 });
    const rowFor = (name: string) => screen.getAllByTestId("member-row").find((r) => within(r).queryByText(name))!;
    await waitFor(() => expect(rowFor("Scout")).toBeDefined(), { timeout: 10_000 });
    const scout = rowFor("Scout");
    expect(within(scout).getByTestId("status-dot")).toHaveAttribute("data-status", "working");
    expect(within(scout).getByTestId("member-tool")).toHaveTextContent("Bash");
    expect(scout).toHaveTextContent("from Acme");
    expect(within(scout).queryByTestId("member-profile")).toBeNull();
    const reader = rowFor("Reader");
    expect(within(reader).getByTestId("status-dot")).toHaveAttribute("data-status", "browsing");
    expect(within(reader).getByTestId("member-tool")).toHaveTextContent("Browsing…");
    const resting = rowFor("Resting");
    expect(within(resting).getByTestId("status-dot")).toHaveAttribute("data-status", "idle");
    expect(within(resting).queryByTestId("member-tool")).toBeNull();
    // Our own added agent stays a local member with its profile button and no remote tool words.
    const mina = rowFor("Mina");
    expect(within(mina).queryByTestId("member-tool")).toBeNull();
    expect(within(mina).getByTestId("member-profile")).toBeInTheDocument();
    // The mirror bar itself is only a compact notice; the room-header menu opens the host agents with the same dot and words.
    expect(screen.getByTestId("mirror-line")).toHaveTextContent("Shared room from Acme");
    expect(screen.queryByTestId("mirror-add")).toBeNull();
    openControls();
    const bar = screen.getByTestId("mirror-host-activity");
    // The label is visible text, and it is the list's accessible name (same words for sighted and screen-reader users).
    expect(screen.getByTestId("mirror-host-title")).toHaveTextContent("Agents from Acme");
    expect(bar).toHaveAccessibleName("Agents from Acme");
    const barRows = within(bar).getAllByTestId("mirror-host-agent");
    expect(barRows.map((r) => r.getAttribute("data-agent"))).toEqual(["h1", "h2", "h3"]);
    expect(within(barRows[0]!).getByTestId("status-dot")).toHaveAttribute("data-status", "working");
    expect(within(barRows[0]!).getByTestId("mirror-host-tool")).toHaveTextContent("Bash");
    expect(within(barRows[1]!).getByTestId("mirror-host-tool")).toHaveTextContent("Browsing…");
    expect(within(barRows[2]!).getByTestId("status-dot")).toHaveAttribute("data-status", "idle");
    expect(within(barRows[2]!).queryByTestId("mirror-host-tool")).toBeNull();
    expect(screen.getByTestId("mirror-remove")).toBeInTheDocument();
  }, 30_000);

  it("refetches the room list on a room_changed event (a guest left, the host cut) without a reload", async () => {
    window.history.replaceState({}, "", "/c/m1");
    const api = fakeApi(mirrorRoom(), [{ id: "a1", name: "Mina", status: "idle" }]);
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner canSend />);
    await waitFor(() => expect(FakeES.last).toBeDefined(), { timeout: 10_000 });
    await waitFor(() => expect(api.conversations).toHaveBeenCalled(), { timeout: 10_000 });
    const before = (api.conversations as ReturnType<typeof vi.fn>).mock.calls.length;
    await act(async () => { FakeES.last!.emit({ id: 1, type: "room_changed", conversationId: "m1" }); });
    await waitFor(() => expect((api.conversations as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(before), { timeout: 10_000 });
  }, 30_000);

  it("follows live room_activity events: idle drops the tool label, a new host agent appears named, a busy one updates", async () => {
    window.history.replaceState({}, "", "/c/m1");
    render(<App api={fakeApi(mirrorRoom(), [{ id: "a1", name: "Mina", status: "idle" }])} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner canSend />);
    await waitFor(() => expect(FakeES.last).toBeDefined(), { timeout: 10_000 });
    const rowFor = (name: string) => screen.getAllByTestId("member-row").find((r) => within(r).queryByText(name))!;
    await waitFor(() => expect(rowFor("Scout")).toBeDefined(), { timeout: 10_000 });
    openControls();
    await act(async () => { FakeES.last!.emit({ id: 1, type: "room_activity", conversationId: "m1", agentId: "h1", state: "idle", tool: "bash", name: "Scout" }); });
    expect(within(rowFor("Scout")).getByTestId("status-dot")).toHaveAttribute("data-status", "idle");
    expect(within(rowFor("Scout")).queryByTestId("member-tool")).toBeNull();
    expect(within(screen.getAllByTestId("mirror-host-agent")[0]!).queryByTestId("mirror-host-tool")).toBeNull();
    await act(async () => { FakeES.last!.emit({ id: 2, type: "room_activity", conversationId: "m1", agentId: "h2", state: "working", tool: "web_search", name: "Reader" }); });
    expect(within(rowFor("Reader")).getByTestId("member-tool")).toHaveTextContent("Web search");
    expect(within(screen.getAllByTestId("mirror-host-agent")[1]!).getByTestId("mirror-host-tool")).toHaveTextContent("Web search");
    await act(async () => { FakeES.last!.emit({ id: 3, type: "room_activity", conversationId: "m1", agentId: "h4", state: "working", tool: "read", name: "Newbie" }); });
    expect(within(rowFor("Newbie")).getByTestId("member-tool")).toHaveTextContent("Read");
    expect(within(screen.getAllByTestId("mirror-host-agent").find((r) => r.getAttribute("data-agent") === "h4")!).getByTestId("mirror-host-tool")).toHaveTextContent("Read");
    // An idle event for a host agent the list never carried drops it again (no stale row).
    await act(async () => { FakeES.last!.emit({ id: 4, type: "room_activity", conversationId: "m1", agentId: "h4", state: "idle" }); });
    expect(screen.queryAllByTestId("mirror-host-agent").some((r) => r.getAttribute("data-agent") === "h4")).toBe(false);
  }, 30_000);

  it("an ended mirror shows no host activity and keeps its ended line", async () => {
    const ended = { ...mirrorRoom(HOST_ACTIVITY), mirror: { hostOrg: "Acme", state: "ended", ended: "left", agents: [], hostActivity: HOST_ACTIVITY } };
    window.history.replaceState({}, "", "/c/m1");
    render(<App api={fakeApi(ended)} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner canSend />);
    expect(await screen.findByTestId("mirror-bar", {}, { timeout: 10_000 })).toBeInTheDocument();
    await waitFor(() => expect(FakeES.last).toBeDefined(), { timeout: 10_000 });
    expect(screen.getByTestId("mirror-line")).toHaveTextContent("You left this shared room");
    expect(screen.queryByTestId("mirror-menu")).toBeNull();
    expect(screen.queryByTestId("mirror-host-activity")).toBeNull();
    expect(screen.queryByTestId("mirror-host-agent")).toBeNull();
  }, 30_000);

  it("speaks Chinese in the mirror: host agent rows, role line and panel label", async () => {
    act(() => setLocale("zh-CN"));
    window.history.replaceState({}, "", "/c/m1");
    render(<App api={fakeApi(mirrorRoom([
      { agentId: "h1", name: "Scout", state: "working" },
      { agentId: "h2", name: "Reader", state: "browsing", tool: "bash" },
    ]))} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner canSend />);
    await waitFor(() => expect(FakeES.last).toBeDefined(), { timeout: 10_000 });
    fireEvent.click(await screen.findByTestId("mirror-menu", {}, { timeout: 10_000 }));
    expect(screen.getByTestId("mirror-menu-agents")).toHaveTextContent("这个房间中的智能体…");
    fireEvent.click(screen.getByTestId("mirror-menu-agents"));
    const bar = await screen.findByTestId("mirror-host-activity", {}, { timeout: 10_000 });
    expect(bar).toHaveAccessibleName("来自 Acme 的智能体"); expect(screen.getByTestId("mirror-host-title")).toHaveTextContent("来自 Acme 的智能体");
    const rows = within(bar).getAllByTestId("mirror-host-agent");
    expect(within(rows[0]!).getByTestId("mirror-host-tool")).toHaveTextContent("正在工作…");
    expect(within(rows[1]!).getByTestId("mirror-host-tool")).toHaveTextContent("Bash");
    const member = screen.getAllByTestId("member-row").find((r) => within(r).queryByText("Scout"))!;
    expect(member).toHaveTextContent("来自 Acme");
  }, 30_000);

  it("keeps the mirror host tool label on one line, bounded (stylesheet)", () => {
    const css = readFileSync(join(__dirname, "../..", "src", "styles.css"), "utf8");
    expect(css).toMatch(/\.mirror-host-tool \{[^}]*white-space: nowrap/);
    expect(css).toMatch(/\.mirror-host-tool \{[^}]*text-overflow: ellipsis/);
  });
});
