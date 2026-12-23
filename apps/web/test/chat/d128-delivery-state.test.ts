// D128 on the page (Author: automapal-frontend-dev): the owner's post to a shared room is stored pending, and when the host accepts it
// the server sends it again with a new seq and the same clientMessageId. The page shows one line, with the latest delivery.
import { describe, expect, it } from "vitest";
import { applyEvent, initialState, mergeMessages } from "../../src/stream-state";
import type { MessageView, StreamEvent } from "../../src/contract";

const msg = (seq: number, extra: Partial<MessageView> = {}): MessageView => ({
  conversationId: "r", seq, senderId: "owner", senderName: "Owner", senderRole: "owner",
  text: `m${seq}`, createdAt: "2026-12-16T10:00:00Z", attachments: [], ...extra,
});
const ev = (id: number, message: MessageView): StreamEvent => ({ id, type: "message", message });
const seqs = (s: ReturnType<typeof initialState>) => (s.messages["r"] ?? []).map((m) => `${m.seq}:${m.delivery ?? "-"}`);

describe("D128 delivery on the page", () => {
  it("a delivered post with a new seq replaces its pending line (stream)", () => {
    let s = initialState();
    s = applyEvent(s, ev(1, msg(3, { text: "hi", clientMessageId: "c1", delivery: "pending" })));
    s = applyEvent(s, ev(2, msg(4, { senderId: "peer", senderRole: "member" })));
    s = applyEvent(s, ev(3, msg(5, { text: "hi", clientMessageId: "c1", delivery: "delivered" })));
    expect(seqs(s)).toEqual(["4:-", "5:delivered"]);
  });
  it("a change on the same seq updates the line instead of being dropped", () => {
    let s = applyEvent(initialState(), ev(1, msg(3, { clientMessageId: "c1", delivery: "pending" })));
    s = applyEvent(s, ev(2, msg(3, { clientMessageId: "c1", delivery: "failed", deliveryFailure: "host_unreachable" })));
    expect(seqs(s)).toEqual(["3:failed"]);
    expect(s.messages["r"]![0]!.deliveryFailure).toBe("host_unreachable");
  });
  it("a fetched page also replaces the pending line it renumbered", () => {
    const have = [msg(3, { clientMessageId: "c1", delivery: "pending" })];
    expect(mergeMessages(have, [msg(4), msg(5, { clientMessageId: "c1", delivery: "delivered" })]).map((m) => m.seq)).toEqual([4, 5]);
  });
  it("a page fetched before delivery that lands after it doesn't bring the pending line back", () => {
    let s = applyEvent(initialState(), ev(1, msg(3, { clientMessageId: "c1", delivery: "pending" })));
    s = applyEvent(s, ev(2, msg(5, { clientMessageId: "c1", delivery: "delivered" })));
    const stale = [msg(3, { clientMessageId: "c1", delivery: "pending" }), msg(4)];
    expect(mergeMessages(s.messages["r"]!, stale).map((m) => `${m.seq}:${m.delivery ?? "-"}`)).toEqual(["4:-", "5:delivered"]);
    expect(mergeMessages([msg(5, { clientMessageId: "c1", delivery: "delivered" })], [msg(3, { clientMessageId: "c1", delivery: "pending" })]).map((m) => m.seq)).toEqual([5]);
  });
  it("a line without delivery never takes over one by reusing its clientMessageId", () => {
    let s = applyEvent(initialState(), ev(1, msg(3, { clientMessageId: "c1", delivery: "pending" })));
    s = applyEvent(s, ev(2, msg(4, { senderId: "m1", senderRole: "member", clientMessageId: "c1" })));
    expect(seqs(s)).toEqual(["3:pending", "4:-"]);
    expect(mergeMessages(s.messages["r"]!, [msg(5, { clientMessageId: "c1" })]).map((m) => m.seq)).toEqual([3, 4, 5]);
  });
  it("the owner's delivered post never removes another sender's line with the same clientMessageId", () => {
    let s = applyEvent(initialState(), ev(1, msg(2, { senderId: "m1", senderRole: "member", clientMessageId: "c1" })));
    s = applyEvent(s, ev(2, msg(5, { clientMessageId: "c1", delivery: "delivered" })));
    expect(seqs(s)).toEqual(["2:-", "5:delivered"]);
  });
  it("a plain message delivered twice is still kept once, first copy", () => {
    let s = applyEvent(initialState(), ev(1, msg(1, { text: "a" })));
    s = applyEvent(s, ev(2, msg(1, { text: "b" })));
    expect(s.messages["r"]!.map((m) => m.text)).toEqual(["a"]);
  });
});
