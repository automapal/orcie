// C3 #359: the host owner's room view shows each remote agent's live state (dot) and the tool label only — never its work,
// arguments or output; an absent or idle state shows no words. [automapal-orcie-fe-4]
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import type { Api } from "../../src/api";
import { ChatHeader } from "../../src/ChatHeader";
import { remoteActivityText } from "../../src/status";
import type { ConversationView } from "../../src/contract";
import { setLocale } from "../../src/i18n";

class FakeES {
  static last: FakeES | undefined;
  onmessage: ((e: { data: string }) => void) | null = null; onerror = null; onopen = null;
  constructor(public url: string) { FakeES.last = this; }
  close() { /* */ }
  emit(o: unknown) { this.onmessage?.({ data: JSON.stringify(o) }); }
}
// A stream left over from the test before must never take this test's events (same rule as c4-room-page.test.tsx).
afterEach(() => { act(() => setLocale("en")); localStorage.clear(); window.history.replaceState({}, "", "/"); FakeES.last = undefined; });
const room = { id: "room1", kind: "room", title: "Launch", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [], lastPreview: "" } as unknown as ConversationView;

function fakeApi(roomView: Record<string, unknown>) {
  return {
    session: vi.fn(async () => ({ personId: "o", displayName: "Owner", role: "owner", status: "approved", canSend: true, secondFactorPassed: true, csrfToken: "t" })),
    conversations: vi.fn(async () => [roomView]), messages: vi.fn(async () => []),
    agents: vi.fn(async () => [{ id: "host1", name: "Anne", status: "working" }]), people: vi.fn(async () => []),
    authMethods: vi.fn(async () => ({ google: false })), peers: vi.fn(async () => ({ peers: [], codes: [] })), providers: vi.fn(async () => []),
    version: vi.fn(async () => ({ version: "dev" })), csrfToken: () => "t",
  } as unknown as Api;
}

describe("#359 host room view: remote agents' live status", () => {
  it("shows the dot and the tool label (or working/browsing) for remote members, never for local ones or when idle", () => {
    render(<ChatHeader conversation={room} working={false} isOwner members={[
      { id: "host1", name: "Anne", status: "working", role: "Frontend engineer" },
      { name: "Scout", status: "working", role: "from Acme", remote: true, tool: "bash" },
      { name: "Reader", status: "browsing", role: "from Acme", remote: true },
      { name: "Thinker", status: "working", role: "from Acme", remote: true },
      { name: "Resting", status: "idle", role: "from Acme", remote: true },
    ]} />);
    const rows = screen.getAllByTestId("member-row");
    expect(rows).toHaveLength(5);
    // A local agent working shows no tool words beside its name (the activity row does that).
    expect(within(rows[0]!).queryByTestId("member-tool")).toBeNull();
    expect(within(rows[1]!).getByTestId("member-tool").textContent).toBe("Bash");
    expect(within(rows[1]!).getByTestId("status-dot").getAttribute("data-status")).toBe("working");
    expect(within(rows[2]!).getByTestId("member-tool").textContent).toBe("Browsing…");
    expect(within(rows[2]!).getByTestId("status-dot").getAttribute("data-status")).toBe("browsing");
    expect(within(rows[3]!).getByTestId("member-tool").textContent).toBe("Working…");
    expect(within(rows[4]!).queryByTestId("member-tool")).toBeNull();
    expect(within(rows[4]!).getByTestId("status-dot").getAttribute("data-status")).toBe("idle");
  });

  it("says it in Chinese too", () => {
    act(() => setLocale("zh-CN"));
    render(<ChatHeader conversation={room} working={false} isOwner members={[
      { name: "Reader", status: "browsing", role: "来自 Acme", remote: true },
      { name: "Thinker", status: "working", role: "来自 Acme", remote: true },
    ]} />);
    const rows = screen.getAllByTestId("member-row");
    expect(within(rows[0]!).getByTestId("member-tool").textContent).toBe("正在浏览…");
    expect(within(rows[1]!).getByTestId("member-tool").textContent).toBe("正在工作…");
  });

  it("remoteActivityText maps state and tool label, and is empty for idle or a missing state", () => {
    expect(remoteActivityText("working", "bash")).toBe("Bash");
    expect(remoteActivityText("browsing", "web_search")).toBe("Web search");
    expect(remoteActivityText("working")).toBe("Working…");
    expect(remoteActivityText("browsing")).toBe("Browsing…");
    expect(remoteActivityText("idle", "bash")).toBe("");
    expect(remoteActivityText(undefined)).toBe("");
    expect(remoteActivityText("unknown")).toBe("");
  });

  it("the stylesheet keeps the tool label on one line, bounded", () => {
    const css = readFileSync(join(__dirname, "../..", "src", "styles.css"), "utf8");
    const last = (sel: string) => [...css.matchAll(new RegExp(`(^|\\n)${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`, "g"))].at(-1)?.[2] ?? "";
    expect(last(".member-list .member-tool")).toMatch(/white-space: nowrap/);
    expect(last(".member-list .member-tool")).toMatch(/text-overflow: ellipsis/);
    expect(last(".share-tool")).toMatch(/white-space: nowrap/);
  });

  // C4 #359: the host owner's stream carries `room_activity`; the header and the Share panel follow it without a reload,
  // and an idle event drops the tool label.
  it("updates the host room view live from room_activity events", async () => {
    const appRoom = { id: "room1", kind: "room", title: "Launch", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: ["host1"], lastPreview: "",
      sharedWith: [{ peerId: "p1", org: "Acme" }],
      remoteMembers: [
        { peerId: "p1", agentId: "r1", name: "Scout", org: "Acme", state: "working", tool: "bash" },
        { peerId: "p1", agentId: "r2", name: "Reader", org: "Acme", state: "idle" },
      ] };
    window.history.replaceState({}, "", "/c/room1");
    render(<App api={fakeApi(appRoom)} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner canSend />);
    await waitFor(() => expect(FakeES.last).toBeDefined(), { timeout: 10_000 });
    const rowFor = (name: string) => screen.getAllByTestId("member-row").find((r) => within(r).queryByText(name))!;
    await waitFor(() => expect(rowFor("Scout")).toBeDefined(), { timeout: 10_000 });
    expect(within(rowFor("Scout")).getByTestId("member-tool")).toHaveTextContent("Bash");
    expect(within(rowFor("Reader")).queryByTestId("member-tool")).toBeNull();
    // A browsing event replaces both state and tool label; idle drops the label.
    await act(async () => { FakeES.last!.emit({ id: 1, type: "room_activity", conversationId: "room1", agentId: "r1", state: "browsing" }); });
    expect(within(rowFor("Scout")).getByTestId("status-dot")).toHaveAttribute("data-status", "browsing");
    expect(within(rowFor("Scout")).getByTestId("member-tool")).toHaveTextContent("Browsing…");
    await act(async () => { FakeES.last!.emit({ id: 2, type: "room_activity", conversationId: "room1", agentId: "r2", state: "working", tool: "web_search" }); });
    expect(within(rowFor("Reader")).getByTestId("status-dot")).toHaveAttribute("data-status", "working");
    expect(within(rowFor("Reader")).getByTestId("member-tool")).toHaveTextContent("Web search");
    await act(async () => { FakeES.last!.emit({ id: 3, type: "room_activity", conversationId: "room1", agentId: "r1", state: "idle", tool: "bash" }); });
    expect(within(rowFor("Scout")).getByTestId("status-dot")).toHaveAttribute("data-status", "idle");
    expect(within(rowFor("Scout")).queryByTestId("member-tool")).toBeNull();
    // The Share panel shows the same live state.
    fireEvent.click(screen.getByTestId("room-share"));
    const shareRow = (await screen.findAllByTestId("share-agent")).find((r) => within(r).queryByText("Reader"))!;
    expect(within(shareRow).getByTestId("status-dot")).toHaveAttribute("data-status", "working");
    expect(within(shareRow).getByTestId("share-agent-activity")).toHaveTextContent("Web search");
  }, 30_000);
});
