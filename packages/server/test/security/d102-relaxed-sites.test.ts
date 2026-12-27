// D102 relaxed mode at every taint refusal in the agent tools (owner bug, 0.1.117: relaxed was on and an agent was still refused,
// because only the GATED check read it). Each site: refused and audited with relaxed off, allowed with it on. Author:
// automapal-backend-dev.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { openSqliteMemory } from "../../src/adapters/sqlite-memory.js";
import { createToolHandlers } from "../../src/domain/agent-tools.js";
import { createHiring } from "../../src/domain/hiring.js";
import { createTaskTools } from "../../src/domain/task-tools.js";
import { createBrowserHelp } from "../../src/domain/browser-state.js";
import { openSqliteTasks } from "../../src/adapters/sqlite-tasks.js";
import { guarded } from "../../src/domain/taint-guard.js";
import type { AuditEvent, MemoryStore, Store, ToolContext } from "../../src/ports.js";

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

describe("D145: relaxed mode lifts the origin rules too (owner: 'otherwise the platform is useless')", () => {
  it("hire_agent and create_room: only from the owner's own message in HR's DM when off; from any conversation, by HR only, when on", async () => {
    const hr = store.ensureHr("fake");
    const ada = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    const room = store.createRoom({ title: "Team", agentIds: [hr.id, ada.id] }); if (room === "no-agent") throw new Error("room");
    const audit: AuditEvent[] = [];
    const hiring = createHiring({ store, providerIds: () => ["fake"], signedIn: async () => true, host: { cpus: 8, memoryMb: 16384 }, audit: { record: (e) => { audit.push(e); }, recent: () => [], page: () => [] }, clock });
    const call = (c: Partial<ToolContext>, name: "hire_agent" | "create_room" | "propose_plan", args: unknown) => Promise.resolve().then(() => hiring.call({ agentId: hr.id, conversationId: room.id, tainted: true, ...c }, name, args));
    await expect(call({}, "hire_agent", { name: "Nova" })).rejects.toThrow("only for a request in the owner's own message");
    await expect(call({ conversationId: hr.dmId, tainted: false, ownerOnly: false }, "hire_agent", { name: "Nova" })).rejects.toThrow("only for a request in the owner's own message");
    await expect(call({}, "create_room", { title: "R", agentIds: [ada.id] })).rejects.toThrow("only for a request in the owner's own message");
    expect(store.agents().some((a) => a.name === "Nova")).toBe(false);
    expect(await call({ relaxed: true }, "hire_agent", { name: "Nova" })).toContain("hired Nova");
    expect(await call({ relaxed: true }, "create_room", { title: "R", agentIds: [ada.id] })).toContain("created room R");
    expect(audit.filter((e) => e.kind === "hr.hired" || e.kind === "hr.room_created").map((e) => [e.kind, e.conversationId])).toEqual([["hr.hired", room.id], ["hr.room_created", room.id]]);
    // propose_plan: HR's DM only when off; from a room when relaxed (it needs the plans port).
    const plans: unknown[] = [];
    const hiring2 = createHiring({ store, providerIds: () => ["fake"], signedIn: async () => true, host: { cpus: 8, memoryMb: 16384 }, audit: { record: (e) => { audit.push(e); }, recent: () => [], page: () => [] }, clock,
      plans: { propose: (x: unknown) => { plans.push(x); } } as never });
    const plan = { name: "Nova" };
    await expect(Promise.resolve().then(() => hiring2.call({ agentId: hr.id, conversationId: room.id, tainted: false }, "propose_plan", plan))).rejects.toThrow("only in HR's direct message");
    expect(plans.length).toBe(0);
    expect(await Promise.resolve().then(() => hiring2.call({ agentId: hr.id, conversationId: room.id, tainted: false, relaxed: true }, "propose_plan", plan))).toContain("the plan is shown to the owner");
    expect(plans.length).toBe(1);
    // Still HR only, relaxed or not.
    await expect(Promise.resolve().then(() => hiring.call({ agentId: ada.id, conversationId: ada.dmId, tainted: false, ownerOnly: true, relaxed: true }, "hire_agent", { name: "Zed" }))).rejects.toThrow("only the HR agent");
  });
  it("a task made in a tainted turn is held when off, queued when relaxed", () => {
    const tasks = openSqliteTasks(dir, "w"); const notes: string[] = [];
    try {
      const t = createTaskTools({ tasks, clock, audit: { record: () => {}, recent: () => [], page: () => [] }, autonomy: () => "supervised", blocked: () => undefined, noteOwner: (_a, x) => { notes.push(x); } });
      const ctx = (relaxed: boolean) => ({ agentId: "ada", conversationId: "dm", tainted: true, ...(relaxed ? { relaxed: true } : {}) }) as ToolContext;
      expect(t.call(ctx(false), "task_add", { title: "A", text: "t" })).toContain("held");
      expect(notes.length).toBe(1);
      expect(t.call(ctx(true), "task_add", { title: "B", text: "t" })).toMatch(/^task \S+ queued$/);
      expect(notes.length).toBe(1);
    } finally { tasks.close(); }
  });
  it("request_browser_help: the agent's words reach the owner in relaxed mode (D45's fixed line only when off)", async () => {
    const told: string[] = [];
    const view = { holder: "agent", helpPending: false, host: "bank.example", reason: null, note: null };
    const help = createBrowserHelp({ hasBrowser: () => true, agentName: () => "Ada", agentTainted: () => true, noteState: () => undefined, today: () => "d",
      control: async (_a, c) => { const cmd = (c as { cmd: string }).cmd; if (cmd === "request") { view.helpPending = true; } return { ...view }; },
      tellOwner: (_a, _c, t) => { told.push(t); }, audit: () => undefined });
    await help({ agentId: "ada", conversationId: "dm-ada", tainted: true }, "solve the CAPTCHA");
    expect(told[0]).not.toContain("CAPTCHA");
    view.helpPending = false;
    const help2 = createBrowserHelp({ hasBrowser: () => true, agentName: () => "Ada", agentTainted: () => true, noteState: () => undefined, today: () => "d",
      control: async (_a, c) => { const cmd = (c as { cmd: string }).cmd; if (cmd === "request") { view.helpPending = true; } return { ...view }; },
      tellOwner: (_a, _c, t) => { told.push(t); }, audit: () => undefined });
    await help2({ agentId: "ada", conversationId: "dm-ada", tainted: true, relaxed: true }, "solve the CAPTCHA");
    expect(told[1]).toContain("Its reason: solve the CAPTCHA");
  });
});

