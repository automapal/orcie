// HR's plan arrives from an agent, so the page reads it as untrusted: known fields only, plain strings within the limits.
import { describe, expect, it } from "vitest";
import { normalizeHirePlan } from "../../src/hire-plan";

const ok = { conversationId: "dm-hr", agentId: "hr", at: "2026-12-06T10:42:00.000Z", tainted: false };
describe("normalizeHirePlan", () => {
  it("keeps known fields within the limits and drops the rest", () => {
    const v = normalizeHirePlan({ ...ok, plan: { name: "Ada", role: "x".repeat(61), size: "huge", skills: 3, extra: "y", startingMemory: "notes", notes: "  " } });
    expect(v?.plan).toEqual({ name: "Ada", startingMemory: "notes" });
  });
  it("treats a plan with no tainted flag as tainted", () => {
    const { tainted: _t, ...rest } = ok;
    expect(normalizeHirePlan({ ...rest, plan: {} })?.tainted).toBe(true);
  });
  it("refuses a bad id, time or plan", () => {
    for (const bad of [{ ...ok, conversationId: "../x", plan: {} }, { ...ok, at: "soon", plan: {} }, { ...ok, plan: null }, null, "plan"]) expect(normalizeHirePlan(bad)).toBeUndefined();
  });
});
