// HR's propose_plan (the onboarding window, legacy parity): HR fills in the plan beside its chat; it hires nothing. Only HR, only
// in its own DM; closed fields within the HireForm limits; the latest plan per DM, also sent as the owner-only hire_plan event.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHiring } from "../../src/domain/hiring.js";
import { createHirePlans, parseHirePlan } from "../../src/domain/hire-plan.js";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { openSqliteAudit } from "../../src/adapters/sqlite-audit.js";
import { canSend } from "../../src/domain/stream-filter.js";
import type { HirePlanView } from "@orcie/contract";
import type { AuditLog, Store, ToolContext } from "../../src/ports.js";

let dir: string; let store: Store; let audit: AuditLog & { close(): void };
const clock = { now: () => new Date("2026-12-06T10:00:00Z") };
let sent: HirePlanView[];
let plans: ReturnType<typeof createHirePlans>;
let hiring: ReturnType<typeof createHiring>;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "orcie-plan-")); sent = [];
  store = openSqliteStore(dir, clock, "w"); audit = openSqliteAudit(dir, "w");
  plans = createHirePlans((p) => sent.push(p));
  hiring = createHiring({ store, providerIds: () => ["fake"], signedIn: async () => true, host: { cpus: 8, memoryMb: 16384 }, audit, clock, plans });
});
afterEach(() => { audit.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });
const ctx = (agentId: string, conversationId: string, tainted = false): ToolContext => ({ agentId, conversationId, tainted });

describe("propose_plan", () => {
  it("HR fills in the plan in its own DM: kept as the latest for that DM and sent to the owner", async () => {
    const hr = store.ensureHr("fake");
    const out = await hiring.call(ctx(hr.id, hr.dmId), "propose_plan", { name: "Researcher", role: "Analyst", size: "large", skills: "papers, stats", reportsTo: "" });
    expect(out).toMatch(/shown to the owner/);
    const want = { conversationId: hr.dmId, agentId: hr.id, plan: { name: "Researcher", role: "Analyst", size: "large", skills: "papers, stats" }, at: "2026-12-06T10:00:00.000Z", tainted: false };
    expect(plans.latest(hr.dmId)).toEqual(want);
    expect(sent).toEqual([want]);
    expect(store.agents().some((a) => a.name === "Researcher"), "a plan hires nothing").toBe(false);
    await hiring.call(ctx(hr.id, hr.dmId, true), "propose_plan", { name: "Researcher 2" });
    expect(plans.latest(hr.dmId)).toMatchObject({ plan: { name: "Researcher 2" }, tainted: true });
  });
  it("only HR, only in its own DM", async () => {
    const hr = store.ensureHr("fake");
    const w = store.createAgent({ name: "Worker", providerId: "fake", model: "m" });
    await expect(async () => hiring.call(ctx(w.id, w.dmId), "propose_plan", { name: "X" })).rejects.toThrow(/only the HR agent/);
    const room = store.createRoom({ title: "Team", agentIds: [hr.id, w.id] });
    if (room === "no-agent") throw new Error("room");
    await expect(async () => hiring.call(ctx(hr.id, room.id), "propose_plan", { name: "X" })).rejects.toThrow(/direct message/);
    expect(sent).toEqual([]);
  });
  it("closed fields within the limits; size one of the presets; at least one field", () => {
    expect(parseHirePlan({ name: "A", web: true })).toEqual({ ok: false, error: "unknown field web" });
    expect(parseHirePlan({ name: "x".repeat(41) })).toMatchObject({ ok: false });
    expect(parseHirePlan({ size: "huge" })).toMatchObject({ ok: false });
    expect(parseHirePlan({ role: 7 })).toMatchObject({ ok: false });
    expect(parseHirePlan({})).toMatchObject({ ok: false });
    expect(parseHirePlan({ name: " Ann\u200b " })).toEqual({ ok: true, plan: { name: "Ann" } });
  });
  it("the hire_plan event reaches the owner's stream only", () => {
    const ev = { id: "1", type: "hire_plan", plan: { conversationId: "dm-hr", agentId: "hr", plan: { name: "A" }, at: "", tainted: false } };
    expect(canSend({ role: "owner" }, ev)).toBe(true);
    expect(canSend({ role: "member", canSeeConversation: () => true } as never, ev)).toBe(false);
  });
});
