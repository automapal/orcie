import { describe, expect, it } from "vitest";
import { normalizeConversation, normalizeEvent, normalizeMessage } from "../../src/normalize";

describe("a missing optional timestamp means null (proto3 JSON leaves empty fields out)", () => {
  it("fills lastMessageAt on a conversation", () => {
    const c = normalizeConversation({ id: "a", kind: "room", title: "t", unread: 0, lastSeq: 0 } as never);
    expect(c.lastMessageAt).toBeNull();
  });
  it("keeps a present lastMessageAt", () => {
    const c = normalizeConversation({ id: "a", kind: "room", title: "t", unread: 0, lastSeq: 1, lastMessageAt: "2026-12-03T10:00:00Z" } as never);
    expect(c.lastMessageAt).toBe("2026-12-03T10:00:00Z");
  });
  it("fills lastReplyAt on a message and defaults attachments to an empty list", () => {
    const m = normalizeMessage({ conversationId: "a", seq: 1, text: "x" } as never);
    expect(m.lastReplyAt).toBeNull();
    expect(m.attachments).toEqual([]);
  });
  it("normalises the message and thread inside a message event", () => {
    const e = normalizeEvent({ id: 1, type: "message", message: { conversationId: "a", seq: 2, text: "x" }, thread: { parentSeq: 1, replyCount: 1 } } as never);
    if (e.type !== "message") throw new Error("type");
    expect(e.message.lastReplyAt).toBeNull();
    expect(e.thread!.lastReplyAt).toBeNull();
  });
  it("leaves other events untouched", () => {
    const e = { id: 3, type: "resync" } as const;
    expect(normalizeEvent(e)).toEqual(e);
  });
});
