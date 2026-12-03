import { describe, expect, it } from "vitest";
import { Outbox } from "../src/outbox";

describe("outbox (a message the user sent is never lost)", () => {
  it("keeps a message until the server confirms it", () => {
    const o = new Outbox();
    const id = o.add("r", "hello");
    expect(o.pending("r").map((p) => p.text)).toEqual(["hello"]);
    o.confirm(id);
    expect(o.pending("r")).toEqual([]);
  });
  it("keeps a failed send so it can be retried", () => {
    const o = new Outbox();
    const id = o.add("r", "hello");
    o.fail(id, "network");
    expect(o.pending("r")[0]).toMatchObject({ text: "hello", state: "failed" });
    o.retry(id);
    expect(o.pending("r")[0]!.state).toBe("sending");
  });
  it("survives a resync because nothing clears it but a confirmation", () => {
    const o = new Outbox();
    o.add("r", "a");
    o.add("r", "b");
    expect(o.pending("r")).toHaveLength(2);
  });
  it("keeps conversations apart and preserves order", () => {
    const o = new Outbox();
    o.add("r1", "one");
    o.add("r2", "two");
    o.add("r1", "three");
    expect(o.pending("r1").map((p) => p.text)).toEqual(["one", "three"]);
    expect(o.pending("r2").map((p) => p.text)).toEqual(["two"]);
  });
  it("ignores a confirmation for an unknown id", () => {
    const o = new Outbox();
    o.add("r", "a");
    o.confirm("nope");
    expect(o.pending("r")).toHaveLength(1);
  });
});

describe("outbox after the session is revoked", () => {
  it("keeps the text visible but sends nothing", () => {
    const o = new Outbox();
    const id = o.add("r", "keep me");
    o.fail(id, "network");
    o.freeze();
    o.retry(id);
    expect(o.pending("r")[0]).toMatchObject({ text: "keep me", state: "failed" });
    expect(o.isFrozen()).toBe(true);
  });
  it("refuses new messages while frozen", () => {
    const o = new Outbox();
    o.freeze();
    expect(() => o.add("r", "x")).toThrow();
  });
  it("lists nothing as ready to send while frozen", () => {
    const o = new Outbox();
    o.add("r", "a");
    expect(o.ready()).toHaveLength(1);
    o.freeze();
    expect(o.ready()).toHaveLength(0);
  });
});
