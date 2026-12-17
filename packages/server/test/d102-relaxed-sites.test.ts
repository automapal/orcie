// D102 relaxed mode at every taint refusal in the agent tools (owner bug, 0.1.117: relaxed was on and an agent was still refused,
// because only the GATED check read it). Each site: refused and audited with relaxed off, allowed with it on. Author:
// automapal-backend-dev.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSqliteStore } from "../src/adapters/sqlite-store.js";
import { openSqliteMemory } from "../src/adapters/sqlite-memory.js";
import { createToolHandlers } from "../src/domain/agent-tools.js";
import { guarded } from "../src/domain/taint-guard.js";
import type { AuditEvent, MemoryStore, Store, ToolContext } from "../src/ports.js";

let dir: string; let store: Store; let mem: MemoryStore & { close(): void };
const clock = { now: () => new Date("2026-12-17T12:00:00Z") };
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-d102s-")); store = openSqliteStore(dir, clock, "w"); mem = openSqliteMemory(dir, "w"); });
afterEach(() => { mem.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });

function setup() {
  const ada = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
  const bo = store.createAgent({ name: "Bo", providerId: "fake", model: "m" });
  const room = store.createRoom({ title: "Team", agentIds: [ada.id] });
  const other = store.createRoom({ title: "Other", agentIds: [ada.id] });
  if (room === "no-agent" || other === "no-agent") throw new Error("room");
  const sent: Array<[string, string]> = [], woke: string[] = [], audit: AuditEvent[] = [];
  const tools = createToolHandlers(mem, clock, (_a, c, t) => { sent.push([c, t]); return true; }, undefined, undefined, undefined, undefined, undefined,
    (_a, name) => (name === "Bo" ? room.id : undefined) /* the pair chat: any conversation Ada is in */, undefined, (a) => { woke.push(a); }, undefined, undefined,
    { record: (e) => { audit.push(e); }, recent: () => [], page: () => [] });
  const as = (c: Partial<ToolContext>) => tools({ agentId: ada.id, conversationId: ada.dmId, tainted: false, ...c });
  return { ada, bo, room, other, sent, woke, audit, as };
}
const refusals = (a: AuditEvent[]) => a.filter((e) => e.kind === "tool.refused").map((e) => e.detail);

describe("D102: relaxed mode lifts every taint refusal in the agent tools", () => {
  it("guarded: only a tainted turn with relaxed off", () => {
    expect([guarded({ tainted: false }), guarded({ tainted: true }), guarded({ tainted: true, relaxed: true }), guarded({ tainted: true, relaxed: false })]).toEqual([false, true, false, true]);
  });
  it("send_message to another agent: refused and audited when tainted, sent in relaxed mode", async () => {
    const { as, sent, audit } = setup();
    await expect(as({ tainted: true })("send_message", { to: "Bo", text: "hi" })).rejects.toThrow("not available while handling untrusted input");
    expect(refusals(audit)).toEqual(["send_message: tainted (chat with another agent)"]);
    expect(sent).toEqual([]);
    expect(await as({ tainted: true, relaxed: true })("send_message", { to: "Bo", text: "hi" })).toBe("sent");
    expect(sent.length).toBe(1);
  });
  it("another Orcie's text to a third conversation (#103): refused and audited, carried in relaxed mode", async () => {
    const { as, other, sent, audit } = setup();
    const peer = { tainted: true, taintOrgs: () => ["org-x"] };
    await expect(as(peer)("send_message", { conversationId: other.id, text: "hi" })).rejects.toThrow("not available while handling untrusted input");
    expect(refusals(audit)).toEqual(["send_message: tainted (another Orcie's text to a third conversation)"]);
    expect(await as({ ...peer, relaxed: true })("send_message", { conversationId: other.id, text: "hi" })).toBe("sent");
    expect(sent).toEqual([[other.id, "hi"]]);
  });
  it("still_working (idle wake, gated): refused when tainted (the gate audits that), booked in relaxed mode, from any conversation (D145); outside the owner DM only when relaxed", async () => {
    const { as, room, woke } = setup();
    await expect(as({ tainted: true })("still_working", { minutes: 10 })).rejects.toThrow("not available while handling untrusted input");
    expect(await as({ tainted: true, relaxed: true })("still_working", { minutes: 10 })).toContain("woken in about 10 minutes");
    expect(woke.length).toBe(1);
    await expect(as({ conversationId: room.id })("still_working", { minutes: 10 })).rejects.toThrow("only in your direct message");
    expect(await as({ conversationId: room.id, relaxed: true })("still_working", { minutes: 10 })).toContain("woken in about 10 minutes");
    expect(woke.length).toBe(2);
  });
});
