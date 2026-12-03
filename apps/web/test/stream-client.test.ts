import { describe, expect, it, vi } from "vitest";
import { openStream } from "../src/stream-client";

class FakeES {
  static last: FakeES;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(public url: string) { FakeES.last = this; }
  close() { this.closed = true; }
  emit(data: string) { this.onmessage?.({ data }); }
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
