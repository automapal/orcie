import { describe, expect, it } from "vitest";
import { acceptedEffect, deliveryVisible, nextDelivery, retriable, DELIVERY_LIMITS, type DeliveryState } from "../src/index.js";

const pending: DeliveryState = { delivery: "pending" };
describe("D128 delivery state machine", () => {
  it("pending: accepted delivers; a refusal or the window fails it with its reason", () => {
    expect(nextDelivery(pending, { kind: "answer", result: "accepted" })).toEqual({ delivery: "delivered" });
    expect(nextDelivery(pending, { kind: "answer", result: "room_post_rate" })).toEqual({ delivery: "failed", failure: "room_post_rate" });
    expect(nextDelivery(pending, { kind: "answer", result: "not_shared" })).toEqual({ delivery: "failed", failure: "not_shared" });
    expect(nextDelivery(pending, { kind: "window" })).toEqual({ delivery: "failed", failure: "host_unreachable" });
    expect(nextDelivery(pending, { kind: "mirror_ended" })).toEqual({ delivery: "failed", failure: "mirror_ended" });
    expect(nextDelivery(pending, { kind: "retry" })).toEqual(pending);
  });
  it("delivered never changes", () => {
    const d: DeliveryState = { delivery: "delivered" };
    for (const e of [{ kind: "window" }, { kind: "mirror_ended" }, { kind: "retry" }, { kind: "answer", result: "not_shared" }, { kind: "answer", result: "room_post_rate" }] as const) expect(nextDelivery(d, e)).toEqual(d);
  });
  it("a late accepted answer still delivers a failed post (the host did store it)", () => {
    expect(nextDelivery({ delivery: "failed", failure: "host_unreachable" }, { kind: "answer", result: "accepted" })).toEqual({ delivery: "delivered" });
    expect(nextDelivery({ delivery: "failed", failure: "not_shared" }, { kind: "answer", result: "accepted" })).toEqual({ delivery: "delivered" });
  });
  it("Retry works only for retriable failures and goes back to pending", () => {
    expect(nextDelivery({ delivery: "failed", failure: "host_unreachable" }, { kind: "retry" })).toEqual(pending);
    expect(nextDelivery({ delivery: "failed", failure: "room_post_rate" }, { kind: "retry" })).toEqual(pending);
    for (const f of ["not_shared", "mirror_ended"] as const) {
      expect(retriable(f)).toBe(false);
      expect(nextDelivery({ delivery: "failed", failure: f }, { kind: "retry" })).toEqual({ delivery: "failed", failure: f });
    }
  });
  it("a failed post ignores the window and the other failures", () => {
    const f: DeliveryState = { delivery: "failed", failure: "room_post_rate" };
    expect(nextDelivery(f, { kind: "window" })).toEqual(f);
    expect(nextDelivery(f, { kind: "answer", result: "not_shared" })).toEqual(f);
  });
  it("resends fit inside the window", () => {
    expect(Math.max(...DELIVERY_LIMITS.resendAfterMs)).toBeLessThan(DELIVERY_LIMITS.windowMs);
  });
  it("a late accepted: wakes for pending and failed posts, nothing for a delivered one, audit only for a deleted one", () => {
    expect(acceptedEffect({ delivery: "pending" })).toBe("deliver_and_wake");
    expect(acceptedEffect({ delivery: "failed", failure: "host_unreachable" })).toBe("deliver_and_wake");
    expect(acceptedEffect({ delivery: "failed", failure: "not_shared" })).toBe("deliver_and_wake");
    expect(acceptedEffect({ delivery: "delivered" })).toBe("none");
    expect(acceptedEffect("deleted")).toBe("audit_only");
  });
  it("pending and failed lines are the owner's alone; delivered and local lines are everyone's", () => {
    for (const d of ["pending", "failed"] as const) { expect(deliveryVisible(d, "owner")).toBe(true); expect(deliveryVisible(d, "other")).toBe(false); }
    for (const a of ["owner", "other"] as const) { expect(deliveryVisible("delivered", a)).toBe(true); expect(deliveryVisible(undefined, a)).toBe(true); }
  });
});
