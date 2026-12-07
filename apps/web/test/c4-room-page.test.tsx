// C4 on the room page (commander's findings on f119b8e7): a guest's mirror has none of the host's room controls and its own
// empty text, and the header counts the agents really in the room on both sides.
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App, composerPlaceholder } from "../src/App";
import type { Api } from "../src/api";

class FakeES {
  static last: FakeES;
  onmessage: ((e: { data: string }) => void) | null = null; onerror = null; onopen = null;
  constructor(public url: string) { FakeES.last = this; }
  close() { /* */ }
  emit(o: unknown) { this.onmessage?.({ data: JSON.stringify(o) }); }
}
afterEach(() => { window.history.replaceState({}, "", "/"); });

const base = { id: "room1", kind: "room", title: "General", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [] as string[], lastPreview: "" };
function api(room: Record<string, unknown>, later?: Record<string, unknown>) {
  let calls = 0;
  return {
    session: vi.fn(async () => ({ personId: "o", displayName: "Owner", role: "owner", status: "approved", canSend: true, secondFactorPassed: true, csrfToken: "t" })),
    conversations: vi.fn(async () => [calls++ > 0 && later ? later : room]), messages: vi.fn(async () => []), agents: vi.fn(async () => []), people: vi.fn(async () => []),
    authMethods: vi.fn(async () => ({ google: false })), peers: vi.fn(async () => ({ peers: [], codes: [] })), providers: vi.fn(async () => []), version: vi.fn(async () => ({ version: "dev" })),
    csrfToken: () => "t",
  } as unknown as Api;
}
const mount = (room: Record<string, unknown>, later?: Record<string, unknown>) => {
  window.history.replaceState({}, "", "/c/room1");
  return render(<App api={api(room, later)} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner canSend />);
};

describe("C4 on the room page", () => {
  it("a guest's mirror shows no Add, Share or room menu, its own empty text, and counts the guest's added agents", async () => {
    mount({ ...base, mirror: { hostOrg: "Acme", state: "active", agents: [{ agentId: "a1", name: "Mina" }] } });
    expect(await screen.findByText("Nothing has been posted in this shared room yet.")).toBeInTheDocument();
    expect(screen.queryByTestId("room-agents")).toBeNull();
    expect(screen.queryByTestId("room-share")).toBeNull();
    expect(screen.queryByTestId("room-menu")).toBeNull();
    expect(screen.getByTestId("conversation-status")).toHaveTextContent("Shared from Acme · your agents: Mina");
    expect(document.body.textContent).not.toContain("Use + Add agents");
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
    expect(await screen.findByTestId("conversation-status")).toHaveTextContent("1 member");
    await act(async () => {
      FakeES.last.emit({ id: 1, type: "message", message: { conversationId: "room1", seq: 1, senderId: "system", senderName: "Orcie", senderRole: "system", text: "Scout (Acme) left the room.", createdAt: "2026-12-07T10:00:00Z", attachments: [], lastReplyAt: null } });
    });
    expect(await screen.findByText("No agents yet", { exact: false, selector: "[data-testid='conversation-status'] *, [data-testid='conversation-status']" })).toBeInTheDocument();
  });
});

describe("the message box's hint", () => {
  it("names the room, cuts a long name, and is just Message on a phone", () => {
    expect(composerPlaceholder("room", "General", false)).toBe("Message #General");
    expect(composerPlaceholder("room", "Quarterly planning with Acme and Globex longname", false)).toBe("Message #Quarterly planning with…");
    expect(composerPlaceholder("dm", "echo", false)).toBe("Message echo");
    expect(composerPlaceholder("room", "Quarterly planning with Acme and Globex longname", true)).toBe("Message");
  });
});
