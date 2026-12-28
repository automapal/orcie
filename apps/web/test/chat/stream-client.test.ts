import { describe, expect, it, vi } from "vitest";
import { openStream } from "../../src/stream-client";

class FakeES {
  static last: FakeES;
  onmessage: ((e: { data: string; lastEventId?: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(public url: string) { FakeES.last = this; }
  close() { this.closed = true; }
  emit(data: string, lastEventId = "") { this.onmessage?.({ data, lastEventId }); }
}

describe("openStream", () => {
  it("connects to the events route", () => {
    openStream({ EventSourceImpl: FakeES as never, onEvent: () => undefined });
    expect(FakeES.last.url).toBe("/api/events");
  });
  it("passes valid events on, normalised", () => {
    const onEvent = vi.fn();
    openStream({ EventSourceImpl: FakeES as never, onEvent });
    FakeES.last.emit(JSON.stringify({ id: 1, type: "message", message: { conversationId: "r", seq: 1, text: "x" } }));
    expect(onEvent).toHaveBeenCalledTimes(1);
    expect(onEvent.mock.calls[0]![0].message.lastReplyAt).toBeNull();
  });
  it.each([
    { id: 2, type: "pause", paused: true, since: "2026-12-05T10:00:00.000Z" },
    { id: 3, type: "request", request: { id: 1 }, openCount: 1 },
    { id: 4, type: "browser", agentId: "a_1", state: { active: true, holder: "agent", since: "2026-12-05T10:00:00.000Z", helpPending: false, session: 1 } },
  ])("passes the owner-only $type event on (it was dropped before B3)", (ev) => {
    const onEvent = vi.fn();
    openStream({ EventSourceImpl: FakeES as never, onEvent });
    FakeES.last.emit(JSON.stringify(ev));
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: ev.type }));
  });
  it("passes a provider-setup event on with its numeric id and providerId (contract)", () => {
    const onEvent = vi.fn();
    openStream({ EventSourceImpl: FakeES as never, onEvent });
    FakeES.last.emit(JSON.stringify({ id: 42, type: "provider-setup", providerId: "openai", state: "building", steps: ["pull", "build", "bootstrap", "verify"], step: 1, percent: 45 }));
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ id: 42, type: "provider-setup", providerId: "openai", step: 1, percent: 45 }));
    onEvent.mockClear();
    // The provider id is `providerId`, never the event id: an event whose id is a string is dropped.
    FakeES.last.emit(JSON.stringify({ id: "openai", type: "provider-setup", providerId: "openai", state: "building" }));
    expect(onEvent).not.toHaveBeenCalled();
  });
  it.each(["not json", "{}", JSON.stringify({ id: "1", type: "resync" }), JSON.stringify({ id: 1, type: "nope" }), JSON.stringify({ id: 0, type: "resync" }), JSON.stringify(null)])(
    "ignores a malformed or unknown event: %s",
    (data) => {
      const onEvent = vi.fn();
      openStream({ EventSourceImpl: FakeES as never, onEvent });
      FakeES.last.emit(data);
      expect(onEvent).not.toHaveBeenCalled();
    },
  );
  it("closes the connection", () => {
    const s = openStream({ EventSourceImpl: FakeES as never, onEvent: () => undefined });
    s.close();
    expect(FakeES.last.closed).toBe(true);
  });
  it("reports a connection error without throwing", () => {
    const onError = vi.fn();
    openStream({ EventSourceImpl: FakeES as never, onEvent: () => undefined, onError });
    FakeES.last.onerror?.();
    expect(onError).toHaveBeenCalled();
  });
});

// #1633 [automapal-orcie-be-4]: perms.changed (d1632 §5a) is a contract event, so the page passes it on and the state keeps
// everything else as it was until the web side (#1658) applies the new perms.
describe("perms.changed", () => {
  it("is passed on, and applying it changes nothing but the last event id", async () => {
    const { applyEvent, initialState } = await import("../../src/stream-state");
    const onEvent = vi.fn();
    openStream({ EventSourceImpl: FakeES as never, onEvent });
    const ev = { id: 7, type: "perms.changed", role: "member", perms: ["rooms.post"] };
    FakeES.last.emit(JSON.stringify(ev));
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "perms.changed", role: "member" }));
    const before = initialState();
    const after = applyEvent(before, onEvent.mock.calls[0]![0]);
    expect({ ...after, lastEventId: before.lastEventId }).toEqual(before);
  });
});
