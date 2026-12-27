import { describe, expect, it } from "vitest";
import { canSend, eventForViewer, messageForViewer, OWNER_VIEWER, type Viewer } from "../../src/domain/stream-filter.js";

// A member who can see room-a only, which has agent ada; bo works elsewhere.
const member: Viewer = { role: "member", canSeeConversation: (c) => c === "room-a", sharesAgent: (a) => a === "ada" };
const msg = (conversationId: string) => ({ id: 1, type: "message", message: { conversationId, seq: 1, text: "x" } });

describe("stream filter (web-ui design §8, §9)", () => {
  it("lets the owner see every event", () => {
    for (const e of [msg("room-b"), { type: "activity", conversationId: "room-b", agentId: "bo", item: {} }, { type: "agent", agentId: "bo", status: "working" }, { type: "typing", conversationId: "dm-bo", agentId: "bo", on: true }])
      expect(canSend(OWNER_VIEWER, e)).toBe(true);
  });
  it("never sends activity to a member, even for a conversation they can see", () => {
    expect(canSend(member, { type: "activity", conversationId: "room-a", agentId: "ada", item: { id: "1" } })).toBe(false);
    expect(canSend(member, { type: "activity", conversationId: "room-a", agentId: "ada", update: { id: "1" } })).toBe(false);
  });
  it("sends messages, conversation updates and typing only for conversations the member can see", () => {
    expect(canSend(member, msg("room-a"))).toBe(true);
    expect(canSend(member, msg("room-b"))).toBe(false);
    expect(canSend(member, { type: "message", message: null })).toBe(false);
    expect(canSend(member, { type: "conversation", conversationId: "room-a", unread: 1 })).toBe(true);
    expect(canSend(member, { type: "conversation", conversationId: "dm-ada", unread: 1 })).toBe(false);
    expect(canSend(member, { type: "typing", conversationId: "room-a", agentId: "ada", on: true })).toBe(true);
    expect(canSend(member, { type: "typing", conversationId: "dm-ada", agentId: "ada", on: true })).toBe(false); // the owner's DM with ada
  });
  it("sends agent status only for agents the member shares a conversation with, never naming one they cannot see", () => {
    expect(canSend(member, { type: "agent", agentId: "ada", status: "working" })).toBe(true);
    expect(canSend(member, { type: "agent", agentId: "bo", status: "working" })).toBe(false);
    expect(canSend(member, { type: "agent", agentId: "ada", status: "working", conversationId: "dm-ada" })).toBe(false);
    expect(canSend(member, { type: "agent", agentId: "ada", status: "working", workingIn: ["room-a"] })).toBe(true);
    expect(canSend(member, { type: "agent", agentId: "ada", status: "working", workingIn: ["room-a", "dm-ada"] })).toBe(false);
    expect(canSend(member, { type: "agent", agentId: "ada", status: "working", workingIn: "room-a" })).toBe(false);
  });
  it("denies unknown or malformed events to members", () => {
    expect(canSend(member, { type: "something-new", conversationId: "room-a" })).toBe(false);
    expect(canSend(member, { conversationId: "room-a" })).toBe(false);
    expect(canSend(member, { type: 5 })).toBe(false);
    expect(canSend(member, { type: "resync" })).toBe(true);
  });
});

describe("tainted is for the owner only (MessageView, spec 04 section 5)", () => {
  const tainted = { conversationId: "room-a", seq: 2, text: "from a member", tainted: true };
  it("keeps the flag for the owner, on a message and on a message event", () => {
    expect(messageForViewer(OWNER_VIEWER, tainted)).toEqual(tainted);
    expect(eventForViewer(OWNER_VIEWER, { id: 3, type: "message", message: tainted })).toEqual({ id: 3, type: "message", message: tainted });
  });
  it("drops the flag for a member who may see the message, and sends nothing they may not see", () => {
    expect(messageForViewer(member, tainted)).not.toHaveProperty("tainted");
    const out = eventForViewer(member, { id: 3, type: "message", message: tainted });
    expect(out).toEqual({ id: 3, type: "message", message: { conversationId: "room-a", seq: 2, text: "from a member" } });
    expect(JSON.stringify(out)).not.toContain("tainted");
    expect(eventForViewer(member, { id: 4, type: "message", message: { ...tainted, conversationId: "room-b" } })).toBeUndefined();
  });
});

describe("notice codes for members (P0)", () => {
  it("an owner-only code becomes agent-unavailable for a member; the owner keeps it; a member-visible code is kept", () => {
    const n = { conversationId: "room-a", text: "Ada cannot answer", noticeCode: "provider_signed_out" as const, tainted: false };
    expect(messageForViewer(OWNER_VIEWER, n).noticeCode).toBe("provider_signed_out");
    expect(messageForViewer(member, n)).toEqual({ conversationId: "room-a", text: "Ada cannot answer", noticeCode: "agent-unavailable" });
    expect(messageForViewer(member, { ...n, noticeCode: "agent-failed" as const }).noticeCode).toBe("agent-failed");
    const ev = eventForViewer(member, { type: "message", message: n }) as { message: { noticeCode: string } };
    expect(ev.message.noticeCode).toBe("agent-unavailable");
  });
});

describe("unread is the owner's own read state", () => {
  const ev = { id: 7, type: "conversation", conversationId: "room-a", unread: 5 };
  it("keeps the count for the owner", () => {
    expect(eventForViewer(OWNER_VIEWER, ev)).toEqual(ev);
  });
  it("gives a member 0, never the owner's count, on a conversation they can see; one they cannot see is not sent", () => {
    expect(eventForViewer(member, ev)).toEqual({ id: 7, type: "conversation", conversationId: "room-a", unread: 0 });
    expect(eventForViewer(member, { ...ev, conversationId: "room-b" })).toBeUndefined();
  });
});

describe("#576: the proposal event is the owner's alone", () => {
  const proposal = { type: "proposal", agentId: "ada", proposal: { id: "p-1", agentId: "ada", state: "held", to: "x" } };
  it("goes to the owner, and never to a member, even one who shares the agent", () => {
    expect(canSend(OWNER_VIEWER, proposal)).toBe(true);
    expect(canSend(member, proposal)).toBe(false);
    expect(canSend({ role: "member", canSeeConversation: () => true, sharesAgent: () => true }, proposal)).toBe(false);
    expect(eventForViewer(member, { id: 9, ...proposal })).toBeUndefined();
  });
});
