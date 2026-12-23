import { describe, expect, it } from "vitest";
import { applyEvent, clearLive, initialState, resyncDone } from "../../src/stream-state";
import type { MessageView, StreamEvent } from "../../src/contract";

const msg = (conversationId: string, seq: number, extra: Partial<MessageView> = {}): MessageView => ({
  conversationId, seq, senderId: "p1", senderName: "Ann", senderRole: "member",
  text: `m${seq}`, createdAt: "2026-12-03T10:00:00Z", attachments: [], ...extra,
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

describe("threads (scenario 3: a reply changes the parent's count, not the top level)", () => {
  const thread = (parentSeq: number, replyCount: number) => ({ parentSeq, replyCount, lastReplyAt: "2026-12-03T10:05:00Z" });
  it("updates the parent's replyCount and lastReplyAt from the thread summary", () => {
    let s = applyEvent(initialState(), ev(1, msg("r", 1, { replyCount: 0, lastReplyAt: null })));
    s = applyEvent(s, { id: 2, type: "message", message: msg("r", 2, { parentSeq: 1 }), thread: thread(1, 1) });
    const parent = s.messages["r"]!.find((m) => m.seq === 1)!;
    expect(parent.replyCount).toBe(1);
    expect(parent.lastReplyAt).toBe("2026-12-03T10:05:00Z");
  });
  it("keeps the reply out of the top-level list", () => {
    let s = applyEvent(initialState(), ev(1, msg("r", 1)));
    s = applyEvent(s, { id: 2, type: "message", message: msg("r", 2, { parentSeq: 1 }), thread: thread(1, 1) });
    expect(s.messages["r"]!.filter((m) => m.parentSeq === undefined).map((m) => m.seq)).toEqual([1]);
  });
  it("applies the summary even when the reply itself is a duplicate seq", () => {
    let s = applyEvent(initialState(), ev(1, msg("r", 1)));
    s = applyEvent(s, { id: 2, type: "message", message: msg("r", 2, { parentSeq: 1 }), thread: thread(1, 1) });
    s = applyEvent(s, { id: 3, type: "message", message: msg("r", 2, { parentSeq: 1 }), thread: thread(1, 2) });
    expect(s.messages["r"]!.find((m) => m.seq === 1)!.replyCount).toBe(2);
    expect(s.messages["r"]!.filter((m) => m.seq === 2)).toHaveLength(1);
  });
  it("never lowers a reply count", () => {
    let s = applyEvent(initialState(), ev(1, msg("r", 1)));
    s = applyEvent(s, { id: 2, type: "message", message: msg("r", 3, { parentSeq: 1 }), thread: thread(1, 2) });
    s = applyEvent(s, { id: 3, type: "message", message: msg("r", 2, { parentSeq: 1 }), thread: thread(1, 1) });
    expect(s.messages["r"]!.find((m) => m.seq === 1)!.replyCount).toBe(2);
  });
  it("does not add a conversation unread change for a reply", () => {
    let s = applyEvent(initialState(), ev(1, msg("r", 1)));
    const before = s.unread;
    s = applyEvent(s, { id: 2, type: "message", message: msg("r", 2, { parentSeq: 1 }), thread: thread(1, 1) });
    expect(s.unread).toEqual(before);
  });
});

describe("typing indicators", () => {
  it("tracks who is typing per conversation and clears on off", () => {
    let s = applyEvent(initialState(), { id: 1, type: "typing", conversationId: "r", agentId: "a1", on: true });
    expect(s.typing["r"]).toEqual(["a1"]);
    s = applyEvent(s, { id: 2, type: "typing", conversationId: "r", agentId: "a1", on: false });
    expect(s.typing["r"] ?? []).toEqual([]);
  });
  it("does not list the same agent twice", () => {
    let s = applyEvent(initialState(), { id: 1, type: "typing", conversationId: "r", agentId: "a1", on: true });
    s = applyEvent(s, { id: 2, type: "typing", conversationId: "r", agentId: "a1", on: true });
    expect(s.typing["r"]).toEqual(["a1"]);
  });
  it("clears typing for an agent when its message arrives", () => {
    let s = applyEvent(initialState(), { id: 1, type: "typing", conversationId: "r", agentId: "a1", on: true });
    s = applyEvent(s, ev(2, msg("r", 1, { senderId: "a1", senderRole: "agent" })));
    expect(s.typing["r"] ?? []).toEqual([]);
  });
});

// C4 #359: another Orcie's agent live state in a shared room (owner only, live only), from the `room_activity` event.
describe("room activity (C4 #359)", () => {
  const activity = (id: number, o: Record<string, unknown>) => ({ id, type: "room_activity", conversationId: "r", agentId: "a1", ...o }) as unknown as StreamEvent;
  it("keeps each remote agent's state and tool label per conversation, the latest event winning", () => {
    let s = applyEvent(initialState(), activity(1, { state: "working", tool: "bash" }));
    expect(s.roomActivity?.["r"]?.["a1"]).toEqual({ state: "working", tool: "bash" });
    s = applyEvent(s, activity(2, { agentId: "a2", state: "browsing" }));
    s = applyEvent(s, activity(3, { state: "idle", tool: "bash" }));
    expect(s.roomActivity?.["r"]?.["a1"]).toEqual({ state: "idle" });
    expect(s.roomActivity?.["r"]?.["a2"]).toEqual({ state: "browsing" });
  });
  it("drops a malformed event (bad state or ids) and a tool label outside the contract alphabet or with idle", () => {
    const good = applyEvent(initialState(), activity(1, { state: "working", tool: "bash" }));
    for (const bad of [
      activity(2, { state: "dancing" }),
      activity(2, { state: "working", conversationId: "../x" }),
      activity(2, { state: "working", agentId: "" }),
    ]) expect(applyEvent(good, bad).roomActivity).toEqual(good.roomActivity);
    // A bad tool label never reaches the view: only the state is kept.
    expect(applyEvent(good, activity(2, { state: "working", tool: "bash --help; rm -rf /" })).roomActivity?.["r"]?.["a1"]).toEqual({ state: "working" });
    expect(applyEvent(good, activity(2, { state: "working", tool: "x".repeat(41) })).roomActivity?.["r"]?.["a1"]).toEqual({ state: "working" });
    // idle is kept but never carries a tool label, even if one is sent.
    expect(applyEvent(good, activity(2, { state: "idle", tool: "bash" })).roomActivity?.["r"]?.["a1"]).toEqual({ state: "idle" });
    expect(applyEvent(good, activity(2, { state: "working", tool: "web_search" })).roomActivity?.["r"]?.["a1"]).toEqual({ state: "working", tool: "web_search" });
  });
  it("is dropped on reconnect, since live state is not replayed", () => {
    const s = applyEvent(initialState(), activity(1, { state: "working", tool: "bash" }));
    expect(clearLive(s).roomActivity).toEqual({});
  });
  it("is dropped after a resync too, once the lists and room views are refetched", () => {
    let s = applyEvent(initialState(), activity(1, { state: "working", tool: "bash" }));
    s = applyEvent(s, { id: 40, type: "resync" });
    expect(s.roomActivity?.["r"]?.["a1"]).toEqual({ state: "working", tool: "bash" });
    expect(resyncDone(s).roomActivity).toEqual({});
    expect(resyncDone(s).needsResync).toBe(false);
  });
});

// #385: provider setup status from the owner-only `provider-setup` event (contract ProviderSetupStatus).
describe("provider setup progress (#385)", () => {
  const setup = (id: number, o: Record<string, unknown>) => ({ id, type: "provider-setup", providerId: "openai", ...o }) as unknown as StreamEvent;
  it("keeps the latest status per provider: building, ready at 100%, failed with its plain-worded error", () => {
    let s = applyEvent(initialState(), setup(1, { state: "building", steps: ["pull", "build", "bootstrap", "verify"], step: 1, percent: 45 }));
    expect(s.providerSetup?.["openai"]).toEqual({ state: "building", steps: ["pull", "build", "bootstrap", "verify"], step: 1, percent: 45 });
    s = applyEvent(s, setup(2, { state: "ready", steps: ["pull", "build", "bootstrap", "verify"], step: 3, percent: 100 }));
    expect(s.providerSetup?.["openai"]).toEqual({ state: "ready", steps: ["pull", "build", "bootstrap", "verify"], step: 3, percent: 100 });
    s = applyEvent(s, setup(3, { state: "failed", steps: ["pull", "build", "bootstrap", "verify"], step: 2, percent: 60, error: "no space left on device" }));
    expect(s.providerSetup?.["openai"]).toEqual({ state: "failed", steps: ["pull", "build", "bootstrap", "verify"], step: 2, percent: 60, error: "no space left on device" });
  });
  it("drops a malformed provider id", () => {
    const s = applyEvent(initialState(), setup(1, { providerId: "../x", state: "building" }));
    expect(s.providerSetup).toBeUndefined();
  });
});

// #576: an owner-only `proposal` event bumps a per-agent counter, so that agent's held list refetches.
describe("proposal event", () => {
  const prop = (id: number, agentId: unknown) => ({ id, type: "proposal", agentId, proposal: { id: "p1" } }) as unknown as StreamEvent;
  it("bumps the counter of the agent it names, and ignores a malformed agent id", () => {
    let s = applyEvent(initialState(), prop(1, "a1"));
    s = applyEvent(s, prop(2, "a1"));
    s = applyEvent(s, prop(3, "a2"));
    expect(s.proposals).toEqual({ a1: 2, a2: 1 });
    expect(applyEvent(s, prop(4, "bad id!")).proposals).toEqual({ a1: 2, a2: 1 });
  });
});
