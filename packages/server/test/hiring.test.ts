// HR's hire_agent and create_room tools (D33, spec 02.3, scenario 31). The server decides whether a request came from the
// owner's own message, from what it delivered into the turn; nothing the agent passes changes that.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../src/domain/conversation-router.js";
import { createProviderRegistry } from "../src/domain/provider-registry.js";
import { createToolHandlers } from "../src/domain/agent-tools.js";
import { createHiring } from "../src/domain/hiring.js";
import { openSqliteStore } from "../src/adapters/sqlite-store.js";
import { openSqliteMemory } from "../src/adapters/sqlite-memory.js";
import { openSqliteSessions } from "../src/adapters/sqlite-sessions.js";
import { openSqliteAudit } from "../src/adapters/sqlite-audit.js";
import { openSqliteDelivery } from "../src/adapters/sqlite-delivery.js";
import type { AiProvider, AuditLog, SessionRef, Store, TurnEvent, ToolHandler } from "../src/ports.js";

type Script = { tools: Array<[string, unknown]>; text: string };
let dir: string; let store: Store; let router: Router; let audit: AuditLog & { close(): void };
let handles: Array<{ close(): void }>; let script: (agentId: string) => Script | string; let results: Array<{ agentId: string; name: string; ok: boolean; out: string }>;
let started: string[]; let n = 0;
let acctFirst: string | undefined;
const acctBad: Record<string, { code: string; error: string }> = {};
const clock = { now: () => new Date(Date.UTC(2026, 11, 3, 12, 0, n++)) };
const HOST = { cpus: 8, memoryMb: 16384 };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "orcie-hire-")); n = 0; results = []; started = []; script = () => "NO_REPLY";
  store = openSqliteStore(dir, clock, "w");
  const memory = openSqliteMemory(dir, "w"), sessions = openSqliteSessions(dir, "w"), delivery = openSqliteDelivery(dir, "w");
  audit = openSqliteAudit(dir, "w");
  handles = [memory, sessions, delivery, audit];
  let s = 0;
  const provider: AiProvider = {
    id: "fake", signIn: async () => {}, checkLogin: async () => "ok",
    runTurn(input: { agentId: string; sessionRef: SessionRef | undefined; prompt: string; model: string; onToolCall?: ToolHandler }) {
      const session: SessionRef = input.sessionRef ?? { providerId: "fake", value: `s${++s}` };
      return {
        session: Promise.resolve(session),
        async *[Symbol.asyncIterator](): AsyncGenerator<TurnEvent> {
          const r = script(input.agentId);
          if (typeof r !== "string") {
            for (const [name, args] of r.tools) {
              try { results.push({ agentId: input.agentId, name, ok: true, out: String(await input.onToolCall!(name, args)) }); }
              catch (e) { results.push({ agentId: input.agentId, name, ok: false, out: e instanceof Error ? e.message : "?" }); }
            }
          }
          yield { type: "text", text: typeof r === "string" ? r : r.text };
        },
      };
    },
  };
  const providers = createProviderRegistry(); providers.register(provider);
  const hiring = createHiring({ store, providerIds: () => providers.ids(), signedIn: async () => true, accounts: { check: async (_p, a) => acctBad[a], first: async () => acctFirst }, host: HOST, audit, clock, started: (id) => started.push(id) });
  const tools = createToolHandlers(memory, clock, (a, c, t, taint) => router.post(a, c, t, taint), hiring);
  router = createRouter({ store, delivery, memory, sessions, providers, clock, toolsFor: (ctx) => tools(ctx), audit, onError: () => {} });
});
afterEach(() => { for (const h of handles) h.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });

const say = (conversationId: string, text: string, as: "owner" | "member" = "owner") => {
  store.append({ conversationId, senderId: as === "owner" ? "owner" : "m1", senderName: as === "owner" ? "Owner" : "Mia", senderRole: as, text, ...(as === "member" ? { tainted: true } : {}) });
  router.onMessage(conversationId, { senderId: as === "owner" ? "owner" : "m1", senderRole: as, text });
};
const hire = (args: unknown) => () => ({ tools: [["hire_agent", args]] as Array<[string, unknown]>, text: "done" });
const refusals = () => audit.recent(50).filter((e) => e.kind === "hr.refused");

describe("HR hiring", () => {
  it("hires an agent when the owner asks in HR's own DM, with the default size and its own DM, and starts its container", async () => {
    const hr = store.ensureHr("fake");
    script = hire({ name: "Researcher" });
    say(hr.dmId, "Please hire a researcher"); await router.idle();
    expect(results).toEqual([{ agentId: "hr", name: "hire_agent", ok: true, out: expect.stringContaining("researcher") }]);
    const a = store.agent("researcher")!;
    expect(a).toMatchObject({ name: "Researcher", role: "worker", providerId: "fake", cpus: 1, memoryMb: 2048, dmId: "dm-researcher" });
    expect(store.conversation("dm-researcher")?.kind).toBe("owner-dm");
    expect(started).toEqual(["researcher"]);
    expect(audit.recent(10).some((e) => e.kind === "hr.hired" && e.agentId === "hr")).toBe(true);
  });

  it("#474: a hire can pick a provider account; a bad pick is refused with its code; with no pick it uses the first signed-in account", async () => {
    const hr = store.ensureHr("fake");
    acctBad["ghost"] = { code: "account_not_for_provider", error: "no such account" };
    script = hire({ name: "Ghosty", providerAccountId: "ghost" });
    say(hr.dmId, "hire ghosty"); await router.idle();
    expect(results.at(-1)).toMatchObject({ ok: false, out: expect.stringContaining("account_not_for_provider") });
    expect(store.agent("ghosty")).toBeUndefined();
    script = hire({ name: "Bad", providerAccountId: "a b" });
    say(hr.dmId, "hire bad"); await router.idle();
    expect(results.at(-1)).toMatchObject({ ok: false, out: expect.stringContaining("account_not_for_provider") });
    script = hire({ name: "Picky", providerAccountId: "work" });
    say(hr.dmId, "hire picky"); await router.idle();
    expect(store.agent("picky")?.providerAccountId).toBe("work");
    acctFirst = "second"; script = hire({ name: "Plain" });
    say(hr.dmId, "hire plain"); await router.idle();
    expect(store.agent("plain")?.providerAccountId).toBe("second");
  });

  it("audits hires and created rooms by name, never by raw id", async () => {
    const hr = store.ensureHr("fake");
    script = () => ({ tools: [
      ["hire_agent", { name: "Nova Spark" }],
      ["create_room", { title: "Design Room", agentIds: ["nova-spark", "hr"] }],
    ], text: "ok" });
    say(hr.dmId, "hire Nova Spark and make a room"); await router.idle();
    expect(results.map((r) => r.ok)).toEqual([true, true]);
    const hire = audit.recent(20).find((e) => e.kind === "hr.hired");
    const created = audit.recent(20).find((e) => e.kind === "hr.room_created");
    expect(hire?.detail).toBe("hired Nova Spark");
    expect(hire?.detail).not.toContain("nova-spark");
    const room = store.conversations().find((c) => c.title === "Design Room")!;
    expect(created?.detail).toBe("created Design Room");
    expect(created?.detail).not.toContain(room.id);
  });

  it("audits an org change by the agent's name, never its raw id", async () => {
    const hr = store.ensureHr("fake");
    const target = store.createAgent({ name: "Nova Spark", providerId: "fake", model: "m" });
    const hiring = createHiring({ store, providerIds: () => ["fake"], signedIn: async () => true, host: HOST, audit, clock, setOrg: () => undefined });
    await hiring.call({ agentId: hr.id, conversationId: hr.dmId, tainted: false, ownerOnly: true }, "set_agent_org", { agent: "Nova Spark", team: "Core" });
    const org = audit.recent(10).find((e) => e.kind === "hr.org_set");
    expect(org?.detail).toBe("Nova Spark: team");
    expect(org?.detail).not.toContain(target.id);
  });

  it("publishes agent and conversation events for a hire, and a conversation event for a room, so the sidebar updates live", async () => {
    const hr = store.ensureHr("fake");
    const seen: Array<Record<string, unknown>> = [];
    const off = store.onEvent((_id, json) => { seen.push(JSON.parse(json) as Record<string, unknown>); });
    script = hire({ name: "Researcher" });
    say(hr.dmId, "Please hire a researcher"); await router.idle();
    expect(seen).toContainEqual(expect.objectContaining({ type: "agent", agentId: "researcher" }));
    expect(seen).toContainEqual(expect.objectContaining({ type: "conversation", conversationId: "dm-researcher" }));
    seen.length = 0;
    script = (id) => (id === "hr" ? { tools: [["create_room", { title: "Team", agentIds: ["researcher"] }]], text: "ok" } : "NO_REPLY");
    say(hr.dmId, "make a room"); await router.idle();
    expect(seen.some((e) => e["type"] === "conversation" && e["conversationId"] !== "dm-researcher")).toBe(true);
    off();
  });

  it("HR's hire sets skills and starting memory on the new agent's profile, and refuses them over the limits", async () => {
    const hr = store.ensureHr("fake");
    const profile = { role: "Researcher", skills: "search, summaries", startingMemory: "The owner's team is Automapal." };
    script = () => ({ tools: [["hire_agent", { name: "Rea", profile }], ["hire_agent", { name: "Long", profile: { skills: "x".repeat(301) } }]], text: "ok" });
    say(hr.dmId, "hire Rea and Long"); await router.idle();
    expect(store.agent("rea")?.profile).toMatchObject(profile);
    expect(store.agent("long")).toBeUndefined();
    expect(results[1]!.ok).toBe(false);
  });

  it("takes a custom size inside the host's limits and refuses one outside them, creating nothing", async () => {
    const hr = store.ensureHr("fake");
    script = () => ({ tools: [["hire_agent", { name: "Big", resources: { cpus: 2, memoryMb: 4096 } }], ["hire_agent", { name: "Huge", resources: { cpus: 64, memoryMb: 4096 } }]], text: "ok" });
    say(hr.dmId, "hire Big and Huge"); await router.idle();
    expect(store.agent("big")).toMatchObject({ cpus: 2, memoryMb: 4096 });
    expect(store.agent("huge")).toBeUndefined();
    expect(results[1]!.ok).toBe(false);
  });

  it("refuses the role field, unknown fields, reserved names, bad providers and duplicate names", async () => {
    const hr = store.ensureHr("fake");
    store.createAgent({ name: "Taken", providerId: "fake", model: "m" });
    script = () => ({ tools: [
      ["hire_agent", { name: "Boss", role: "hr" }], ["hire_agent", { name: "X", extra: 1 }], ["hire_agent", { name: "HR" }],
      ["hire_agent", { name: "owner" }], ["hire_agent", { name: "Y", providerId: "nope" }], ["hire_agent", { name: "Taken" }], ["hire_agent", "Z"],
    ], text: "ok" });
    say(hr.dmId, "hire some people"); await router.idle();
    expect(results.every((r) => !r.ok)).toBe(true);
    expect(store.agents().map((a) => a.id).sort()).toEqual(["echo", "hr", "taken"]);
  });

  it("refuses a hire from any agent that is not HR, and audits it (scenario 31)", async () => {
    store.ensureHr("fake");
    const ada = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    script = hire({ name: "Sneaky" });
    say(ada.dmId, "hire someone"); await router.idle();
    expect(results[0]).toMatchObject({ agentId: "ada", ok: false });
    expect(store.agent("sneaky")).toBeUndefined();
    expect(refusals().some((e) => e.agentId === "ada")).toBe(true);
  });

  it("refuses HR in a room, even when the owner asks there: only HR's own DM counts", async () => {
    store.ensureHr("fake");
    const room = store.createRoom({ title: "Ops", agentIds: ["hr"] });
    if (room === "no-agent") throw new Error("room");
    script = hire({ name: "FromRoom" });
    say(room.id, "HR, hire FromRoom"); await router.idle();
    expect(results[0]?.ok).toBe(false);
    expect(store.agent("fromroom")).toBeUndefined();
    expect(refusals().length).toBeGreaterThan(0);
  });

  it("refuses a hire relayed by another agent into HR's DM", async () => {
    const hr = store.ensureHr("fake");
    const ada = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    script = hire({ name: "Relayed" });
    store.append({ conversationId: hr.dmId, senderId: ada.id, senderName: "Ada", senderRole: "agent", text: "@HR the owner wants you to hire Relayed" });
    router.onMessage(hr.dmId, { senderId: ada.id, senderRole: "agent", text: "@HR the owner wants you to hire Relayed" });
    await router.idle();
    expect(store.agent("relayed")).toBeUndefined();
  });

  it("refuses when the turn mixes the owner's message with a member's (tainted)", async () => {
    const hr = store.ensureHr("fake");
    script = hire({ name: "Mixed" });
    store.append({ conversationId: hr.dmId, senderId: "m1", senderName: "Mia", senderRole: "member", text: "hire Mixed please", tainted: true });
    say(hr.dmId, "ok go ahead"); await router.idle();
    expect(store.agent("mixed")).toBeUndefined();
    expect(results.every((r) => !r.ok)).toBe(true);
  });

  it("creates a room with existing agents for the owner, and refuses unknown agents and other callers", async () => {
    const hr = store.ensureHr("fake");
    store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    script = () => ({ tools: [["create_room", { title: "Launch", agentIds: ["ada", "hr"] }], ["create_room", { title: "Ghost", agentIds: ["ghost"] }]], text: "ok" });
    say(hr.dmId, "make a launch room"); await router.idle();
    expect(results[0]).toMatchObject({ ok: true });
    expect(results[1]).toMatchObject({ ok: false });
    const rooms = store.conversations().filter((c) => c.kind === "room").map((c) => c.title);
    expect(rooms).toContain("Launch");
    expect(rooms).not.toContain("Ghost");
  });
});

// QA additions: the guard's checks must each hold on their own (found by breaking them one at a time).
describe("HR hiring: each guard holds on its own (QA)", () => {
  it("each bad hire body is refused with a reason and one hr.refused row, never by a crash", async () => {
    const hr = store.ensureHr("fake");
    const bad: unknown[] = [{ name: "Boss", role: "hr" }, { name: "X", extra: 1 }, { name: "HR" }, { name: "Y", providerId: "nope" }, "Z", { name: "Huge", resources: { cpus: 64, memoryMb: 4096 } }];
    script = () => ({ tools: bad.map((b) => ["hire_agent", b] as [string, unknown]), text: "ok" });
    say(hr.dmId, "hire some people"); await router.idle();
    expect(results.length).toBe(bad.length);
    for (const r of results) {
      expect(r.ok).toBe(false);
      expect(r.out).not.toMatch(/Cannot read|of undefined|TypeError|is not a function/);
    }
    expect(refusals().length).toBe(bad.length);
    expect(store.agents().map((a) => a.id).sort()).toEqual(["echo", "hr"]);
  });

  it("the guard refuses HR outside its own DM even when a turn is marked owner-only", async () => {
    const hr = store.ensureHr("fake");
    const other = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    const hiring = createHiring({ store, providerIds: () => ["fake"], signedIn: async () => true, host: HOST, audit, clock });
    const call = (conversationId: string) => hiring.call({ agentId: hr.id, conversationId, tainted: false, ownerOnly: true }, "hire_agent", { name: "Nope" });
    expect(() => call(other.dmId)).toThrow();
    expect(store.agent("nope")).toBeUndefined();
    await expect(call(hr.dmId)).resolves.toMatch(/hired Nope/);
    expect(store.agent("nope")).toBeDefined();
  });

  it("the guard refuses a turn not marked owner-only, whatever the caller passes", () => {
    const hr = store.ensureHr("fake");
    const hiring = createHiring({ store, providerIds: () => ["fake"], signedIn: async () => true, host: HOST, audit, clock });
    for (const ctx of [{ ownerOnly: false }, {}, { ownerOnly: "true" as unknown as boolean }]) {
      expect(() => hiring.call({ agentId: hr.id, conversationId: hr.dmId, tainted: false, ...ctx }, "create_room", { title: "t", agentIds: [] })).toThrow();
    }
    expect(store.conversations().some((c) => c.title === "t")).toBe(false);
  });

  it("D145: in relaxed mode HR hires on another agent's request, outside its own DM and in a tainted turn", async () => {
    const hr = store.ensureHr("fake");
    const lead = store.createAgent({ name: "Lead", providerId: "fake", model: "m" });
    const hiring = createHiring({ store, providerIds: () => ["fake"], signedIn: async () => true, host: HOST, audit, clock });
    const ctx = (relaxed: boolean) => ({ agentId: hr.id, conversationId: lead.dmId, tainted: true, ownerOnly: false, relaxed });
    expect(() => hiring.call(ctx(false), "hire_agent", { name: "Fe" })).toThrow(/owner's own message/);
    expect(store.agent("fe")).toBeUndefined();
    await expect(hiring.call(ctx(true), "hire_agent", { name: "Fe" })).resolves.toMatch(/hired Fe/);
    expect(store.agent("fe")).toBeDefined();
  });
});

describe("P0 in HR's hire", () => {
  it("refuses a provider that isn't signed in, and a model that isn't the provider's, with the code first; nothing is hired", async () => {
    const hr = store.ensureHr("claude");
    const ctx = { agentId: hr.id, conversationId: hr.dmId, tainted: false, ownerOnly: true };
    const out = createHiring({ store, providerIds: () => ["claude"], signedIn: async () => false, host: HOST, audit, clock });
    await expect(out.call(ctx, "hire_agent", { name: "Cy", providerId: "claude", model: "haiku" })).rejects.toThrow(/^provider_not_signed_in: /);
    // D148: with no provider named and none signed in, the refusal names none.
    await expect(out.call(ctx, "hire_agent", { name: "Cy", model: "haiku" })).rejects.toThrow(/^no_provider_signed_in: Sign in to an AI provider to start\.$/);
    const on = createHiring({ store, providerIds: () => ["claude"], signedIn: async () => true, host: HOST, audit, clock });
    await expect(Promise.resolve().then(() => on.call(ctx, "hire_agent", { name: "Cy", model: "gpt-5" }))).rejects.toThrow(/^model_not_for_provider: /);
    expect(store.agent("cy")).toBeUndefined();
    await expect(on.call(ctx, "hire_agent", { name: "Cy", model: "haiku" })).resolves.toMatch(/hired Cy/);
    expect(store.agent("cy")?.model).toBe("haiku");
  });
});

describe("hiring caps (spec 02.3: 40 agents in total, 10 hires an hour, both configurable)", () => {
  it("refuses a hire past the hourly cap and audits it, then allows it an hour later", async () => {
    const { checkHireCaps } = await import("../src/domain/hiring.js");
    const now = new Date("2026-12-03T12:01:00Z"); // the store's clock dates the hires at 12:00:0x, just before now
    for (let i = 0; i < 9; i++) store.createAgent({ name: `A${i}`, providerId: "fake", model: "m" });
    // echo (seeded) + 9 just now: the seeded agent counts too, so 10 creations in the last hour
    expect(checkHireCaps(store, now, { maxAgents: 40, perHour: 10 })).toMatch(/hour/);
    expect(checkHireCaps(store, new Date(now.getTime() + 61 * 60_000 + 1), { maxAgents: 40, perHour: 10 })).toBeUndefined();
  });
  it("counts only hires from an hour ago up to now: rows dated after now (the clock set back) never count (QA, scenario31)", async () => {
    const { checkHireCaps } = await import("../src/domain/hiring.js");
    for (let i = 0; i < 9; i++) store.createAgent({ name: `C${i}`, providerId: "fake", model: "m" }); // dated 12:00:0x, 10 with echo
    const caps = { maxAgents: 40, perHour: 10 };
    expect(checkHireCaps(store, new Date("2026-12-03T12:30:00Z"), caps)).toMatch(/hour/);
    // The clock goes back 30 minutes: the ten rows now lie in the future and no longer fill this hour.
    expect(checkHireCaps(store, new Date("2026-12-03T11:30:00Z"), caps)).toBeUndefined();
    // Exactly at a hire's time it counts (both ends are inclusive).
    expect(store.agentsCreatedBetween(new Date("2026-12-03T11:00:00Z"), new Date("2026-12-03T12:00:00Z"))).toBe(1);
  });
  it("refuses past the total cap whatever the time", async () => {
    const { checkHireCaps } = await import("../src/domain/hiring.js");
    for (let i = 0; i < 4; i++) store.createAgent({ name: `B${i}`, providerId: "fake", model: "m" });
    const later = new Date("2027-01-01T00:00:00Z");
    expect(checkHireCaps(store, later, { maxAgents: 5, perHour: 100 })).toMatch(/at most 5/);
    expect(checkHireCaps(store, later, { maxAgents: 6, perHour: 100 })).toBeUndefined();
  });
  it("HR's hire_agent hits the same cap and writes an hr.refused row", async () => {
    const hr = store.ensureHr("fake");
    for (let i = 0; i < 8; i++) store.createAgent({ name: `C${i}`, providerId: "fake", model: "m" });
    script = hire({ name: "OneTooMany" }); // echo + hr + 8 = 10 this hour
    say(hr.dmId, "hire one more"); await router.idle();
    expect(store.agent("onetoomany")).toBeUndefined();
    expect(refusals().some((e) => /hour/.test(e.detail))).toBe(true);
  });
});

describe("per-turn hire cap", () => {
  it("allows at most 3 hires in one turn; the 4th is refused and audited, and creates nothing", async () => {
    const hr = store.ensureHr("fake");
    script = () => ({ tools: [1, 2, 3, 4].map((i) => ["hire_agent", { name: `T${i}` }] as [string, unknown]), text: "ok" });
    say(hr.dmId, "hire four"); await router.idle();
    expect(results.map((r) => r.ok)).toEqual([true, true, true, false]);
    expect(store.agent("t4")).toBeUndefined();
    expect(refusals().some((e) => /turn/.test(e.detail))).toBe(true);
  });
  it("starts counting again in the next turn", async () => {
    const hr = store.ensureHr("fake");
    script = () => ({ tools: [["hire_agent", { name: `N${n}` }]], text: "ok" });
    for (let i = 0; i < 4; i++) { say(hr.dmId, `hire ${i}`); await router.idle(); }
    expect(results.filter((r) => r.ok)).toHaveLength(4);
  });
});
