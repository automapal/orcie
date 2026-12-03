import { describe, expect, it } from "vitest";
import { applyEvent, initialState } from "../src/stream-state";
import type { MessageView, StreamEvent } from "../src/stream-types";

const msg = (conversationId: string, seq: number, extra: Partial<MessageView> = {}): MessageView => ({
  conversationId, seq, senderId: "p1", senderName: "Ann", senderRole: "member",
  text: `m${seq}`, createdAt: "2026-12-03T10:00:00Z", ...extra,
});
const ev = (id: number, message: MessageView): StreamEvent => ({ id, type: "message", message });

describe("stream state", () => {
  it("adds messages in seq order per conversation", () => {
    let s = initialState();
    s = applyEvent(s, ev(1, msg("r", 2)));
    s = applyEvent(s, ev(2, msg("r", 1)));
    expect(s.messages["r"]!.map((m) => m.seq)).toEqual([1, 2]);
  });
  it("is idempotent for a message delivered twice", () => {
    let s = initialState();
    s = applyEvent(s, ev(1, msg("r", 1)));
    s = applyEvent(s, ev(2, msg("r", 1)));
    expect(s.messages["r"]).toHaveLength(1);
  });
  it("ignores an event whose id it has already seen", () => {
    let s = applyEvent(initialState(), ev(5, msg("r", 1)));
    const again = applyEvent(s, { id: 5, type: "conversation", conversationId: "r", unread: 9 });
    expect(again).toBe(s);
  });
  it("remembers the last event id for resume", () => {
    let s = applyEvent(initialState(), ev(7, msg("r", 1)));
    expect(s.lastEventId).toBe(7);
    s = applyEvent(s, { id: 9, type: "agent", agentId: "a1", status: "working" });
    expect(s.lastEventId).toBe(9);
    expect(s.agents["a1"]).toBe("working");
  });
  it("takes the unread count from the server", () => {
    const s = applyEvent(initialState(), { id: 1, type: "conversation", conversationId: "r", unread: 3 });
    expect(s.unread["r"]).toBe(3);
  });
  it("marks a resync and keeps the messages it has until they are refetched", () => {
    let s = applyEvent(initialState(), ev(1, msg("r", 1)));
    s = applyEvent(s, { id: 40, type: "resync" });
    expect(s.needsResync).toBe(true);
    expect(s.lastEventId).toBe(40);
    expect(s.messages["r"]).toHaveLength(1);
  });
  it("flags a revoked session", () => {
    const s = applyEvent(initialState(), { id: 2, type: "session-revoked" });
    expect(s.revoked).toBe(true);
  });
  it("keeps a revoked session revoked whatever arrives later", () => {
    let s = applyEvent(initialState(), { id: 2, type: "session-revoked" });
    s = applyEvent(s, ev(3, msg("r", 1)));
    expect(s.revoked).toBe(true);
    expect(s.messages["r"]).toBeUndefined();
  });
  it("does not show a thread reply as a top-level message", () => {
    let s = applyEvent(initialState(), ev(1, msg("r", 1)));
    s = applyEvent(s, ev(2, msg("r", 2, { parentSeq: 1 })));
    expect(s.messages["r"]!.filter((m) => m.parentSeq === undefined).map((m) => m.seq)).toEqual([1]);
  });
});

describe("control events are not subject to the id check", () => {
  it("honours a resync whose id is below lastEventId (ids may restart after a server restart)", () => {
    let s = applyEvent(initialState(), ev(500, msg("r", 1)));
    s = applyEvent(s, { id: 3, type: "resync" });
    expect(s.needsResync).toBe(true);
    expect(s.lastEventId).toBe(3); // resume from the server's new numbering
  });
  it("honours session-revoked whose id is below lastEventId", () => {
    let s = applyEvent(initialState(), ev(500, msg("r", 1)));
    s = applyEvent(s, { id: 2, type: "session-revoked" });
    expect(s.revoked).toBe(true);
    expect(s.messages["r"]).toBeUndefined();
  });
  it("still ignores an ordinary event with a lower id", () => {
    const s = applyEvent(initialState(), ev(500, msg("r", 1)));
    expect(applyEvent(s, ev(2, msg("r", 2)))).toBe(s);
  });
  it("takes events with the new numbering after a resync", () => {
    let s = applyEvent(initialState(), ev(500, msg("r", 1)));
    s = applyEvent(s, { id: 3, type: "resync" });
    s = applyEvent(s, ev(4, msg("r", 2)));
    expect(s.messages["r"]!.map((m) => m.seq)).toEqual([1, 2]);
  });
});
