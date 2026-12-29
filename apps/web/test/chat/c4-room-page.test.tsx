// C4 on the room page (commander's findings on f119b8e7): a guest's mirror has none of the host's room controls and its own
// empty text, and the header counts the agents really in the room on both sides.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App, composerPlaceholder } from "../../src/App";
import type { Api } from "../../src/api";

class FakeES {
  static last: FakeES | undefined;
  onmessage: ((e: { data: string }) => void) | null = null; onerror = null; onopen = null;
  constructor(public url: string) { FakeES.last = this; }
  close() { /* */ }
  emit(o: unknown) { this.onmessage?.({ data: JSON.stringify(o) }); }
}
// A stream left over from the test before must never take this test's events (flake under load: the header could render
// before this App opened its stream, so the emit went to the unmounted App's stream and the refetch never ran).
afterEach(() => { window.history.replaceState({}, "", "/"); FakeES.last = undefined; });

const base = { id: "room1", kind: "room", title: "General", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [] as string[], lastPreview: "" };
function api(room: Record<string, unknown>, later?: Record<string, unknown>) {
  let calls = 0;
  return {
    session: vi.fn(async () => ({ personId: "o", displayName: "Owner", role: "owner", status: "approved", canSend: true, secondFactorPassed: true, csrfToken: "t" })),
    conversations: vi.fn(async () => [calls++ > 0 && later ? later : room]), messages: vi.fn(async () => []), agents: vi.fn(async () => []), people: vi.fn(async () => []),
    authMethods: vi.fn(async () => ({ google: false })), peers: vi.fn(async () => ({ peers: [], codes: [] })), providers: vi.fn(async () => []), version: vi.fn(async () => ({ version: "dev" })), externalAgents: vi.fn(async () => []),
    csrfToken: () => "t",
  } as unknown as Api;
}
const mount = (room: Record<string, unknown>, later?: Record<string, unknown>) => {
  window.history.replaceState({}, "", "/c/room1");
  return render(<App api={api(room, later)} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner canSend />);
};

describe("C4 on the room page", () => {
  it("a guest's mirror shows no Add, Share or room menu, its own empty text, and counts the guest's added agents", async () => {
    mount({ ...base, mirror: { hostOrg: "Acme", hostActivity: [], state: "active", agents: [{ agentId: "a1", name: "Mina" }] } });
    expect(await screen.findByText("Nothing has been posted in this shared room yet.")).toBeInTheDocument();
    expect(screen.queryByTestId("room-agents")).toBeNull();
    expect(screen.queryByTestId("room-share")).toBeNull();
    expect(screen.queryByTestId("room-menu")).toBeNull();
    expect(screen.getByTestId("conversation-status")).toHaveTextContent("Shared from Acme · your agents: Mina");
    expect(document.body.textContent).not.toContain("Use + Add agents");
  });
  it("an ended mirror says so in the header with no green dot (the room is not live)", async () => {
    mount({ ...base, mirror: { hostOrg: "Acme", hostActivity: [], state: "ended", ended: "left", agents: [], roster: [{ org: "Acme", kind: "person", name: "Owner" }, { org: "Acme", kind: "agent", name: "Mina" }] } });
    const status = await screen.findByTestId("conversation-status");
    expect(status).toHaveTextContent("Shared from Acme (ended)");
    expect(status.querySelector("[data-testid=\"status-dot\"]")).toBeNull();
  });
  it("the host's room counts the other Orcie's agents and keeps its controls", async () => {
    mount({ ...base, sharedWith: [{ peerId: "p1", org: "Acme" }], remoteMembers: [{ peerId: "p1", agentId: "x", name: "Scout", org: "Acme" }, { peerId: "p1", agentId: "y", name: "Ray", org: "Acme" }] });
    expect(await screen.findByTestId("room-share")).toBeInTheDocument();
    expect(screen.getByTestId("conversation-status")).toHaveTextContent("2 members");
    expect(screen.getByTestId("conversation-status")).not.toHaveTextContent("No agents yet");
    expect(document.body.textContent).not.toContain("Use + Add agents");
  });
  it("a system line in the room (an agent left) refetches the list, so the header stops counting that agent without a reload", async () => {
    const shared = { ...base, sharedWith: [{ peerId: "p1", org: "Acme" }] };
    mount({ ...shared, remoteMembers: [{ peerId: "p1", agentId: "x", name: "Scout", org: "Acme" }] }, { ...shared, remoteMembers: [] });
    // Explicit waits (release CI on 2272562e): under a loaded machine the mount and the refetch each took over a second.
    expect(await screen.findByTestId("conversation-status", {}, { timeout: 10_000 })).toHaveTextContent("1 member");
    await waitFor(() => expect(FakeES.last).toBeDefined(), { timeout: 10_000 });
    await act(async () => {
      FakeES.last!.emit({ id: 1, type: "message", message: { conversationId: "room1", seq: 1, senderId: "system", senderName: "Orcie", senderRole: "system", text: "Scout (Acme) left the room.", createdAt: "2026-12-07T10:00:00Z", attachments: [], lastReplyAt: null } });
    });
    expect(await screen.findByText("No agents yet", { exact: false, selector: "[data-testid='conversation-status'] *, [data-testid='conversation-status']" }, { timeout: 10_000 })).toBeInTheDocument();
  }, 30_000);
});

describe("the message box's hint", () => {
  it("names the room, cuts a long name, and is just Message on a phone", () => {
    expect(composerPlaceholder("room", "General", false)).toBe("Message #General");
    expect(composerPlaceholder("room", "Quarterly planning with Acme and Globex longname", false)).toBe("Message #Quarterly planning with…");
    expect(composerPlaceholder("dm", "echo", false)).toBe("Message echo");
    expect(composerPlaceholder("room", "Quarterly planning with Acme and Globex longname", true)).toBe("Message");
  });
});

describe("mention chips in a room (owner, Dec 8)", () => {
  it("only the room's current agents get a chip; a removed agent's @name is plain text", async () => {
    const a = api({ ...base, memberIds: ["a1"] });
    (a as unknown as { agents: unknown }).agents = vi.fn(async () => [{ id: "a1", name: "Quiet", status: "idle" }, { id: "a3", name: "Gone", status: "idle" }]);
    (a as unknown as { messages: unknown }).messages = vi.fn(async () => [{ conversationId: "room1", seq: 1, senderId: "a1", senderName: "Quiet", senderRole: "agent", text: "@Gone can say, ask @Quiet too", createdAt: "2026-12-08T10:00:00Z", attachments: [], lastReplyAt: null }]);
    window.history.replaceState({}, "", "/c/room1");
    render(<App api={a} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner canSend />);
    expect(await screen.findByText("@Quiet")).toHaveAttribute("data-mention", "Quiet");
    expect(document.querySelector("[data-mention='Gone']")).toBeNull();
    expect(screen.getByTestId("message")).toHaveTextContent("@Gone can say");
  });
});

describe("the owner's agent checklist (owner, Dec 8)", () => {
  it("lists a laid-off room member by its own name, ticked, and unticking it removes it from the room", async () => {
    const a = api({ ...base, memberIds: ["a1", "a9"] });
    (a as unknown as { agents: unknown }).agents = vi.fn(async () => [{ id: "a1", name: "Quiet", status: "idle" }]);
    const remove = vi.fn(async () => undefined);
    (a as unknown as { removeRoomMember: unknown }).removeRoomMember = remove;
    (a as unknown as { retiredAgents: unknown }).retiredAgents = vi.fn(async () => [{ id: "a9", name: "Surfy" }]);
    window.history.replaceState({}, "", "/c/room1");
    render(<App api={a} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner canSend />);
    fireEvent.click(await screen.findByTestId("room-agents"));
    await waitFor(() => expect(screen.getAllByTestId("room-agent-toggle").map((r) => r.getAttribute("aria-label"))).toContain("Surfy"));
    const gone = screen.getAllByTestId("room-agent-toggle").find((r) => r.getAttribute("aria-label") === "Surfy") as HTMLInputElement;
    expect(gone.closest("label")).toHaveTextContent("Surfy (laid off)");
    expect(screen.queryByText(/Former agent/)).toBeNull();
    expect(gone.checked).toBe(true);
    fireEvent.click(gone);
    await waitFor(() => expect(remove).toHaveBeenCalledWith("room1", "a9"));
  });
});

describe("roomPickable", () => {
  it("names a laid-off member by id when its name can't be found", async () => {
    const { roomPickable } = await import("../../src/App");
    expect(roomPickable({ memberIds: ["a1", "zz"] }, [{ id: "a1", name: "Quiet", status: "idle" }]).map((a) => [a.name, a.role])).toEqual([["Quiet", undefined], ["Laid-off agent (zz)", "(laid off)"]]);
  });
});
