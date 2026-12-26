// #1364 slice 1 (#6056/#6061): a connector tool's `who` is checked against the person behind every line of the batch, not only
// the people who wrote in it. An owner's line next to another agent's line (whose chain a member started), next to a linked
// Orcie's line, or two agent lines from different chains: each line's person is among the senders asked about.
// Author: [automapal-orcie-be-2].
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router, type RouterConnectors } from "../../src/domain/conversation-router.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { createToolHandlers } from "../../src/domain/agent-tools.js";
import { createUsageCounter } from "../../src/domain/usage.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { openSqliteMemory } from "../../src/adapters/sqlite-memory.js";
import { openSqliteSessions } from "../../src/adapters/sqlite-sessions.js";
import { openSqliteAudit } from "../../src/adapters/sqlite-audit.js";
import { openSqliteDelivery } from "../../src/adapters/sqlite-delivery.js";
import { openSqliteTurns } from "../../src/adapters/sqlite-turns.js";

let dir: string; let n = 0;
const clock = { now: () => new Date(Date.UTC(2026, 11, 26, 9, 0, n++)) };

function world() {
  const store = openSqliteStore(dir, clock, "w"), memory = openSqliteMemory(dir, "w"), sessions = openSqliteSessions(dir, "w");
  const delivery = openSqliteDelivery(dir, "w"), audit = openSqliteAudit(dir, "w"), turns = openSqliteTurns(dir, "w");
  const claude = new FakeProvider("claude");
  const providers = createProviderRegistry(); providers.register(claude);
  const usage = createUsageCounter({ store: { add() {}, rows: () => [], firstDay: () => undefined, prune() {}, setName() {}, names: () => new Map() }, now: () => clock.now(), personKey: (id) => id });
  const asked: string[][] = [], called: string[] = [];
  /** `who` for the `write` tool: the exact people allowed (the owner's lines carry "owner"). */
  let who: readonly string[] = ["owner"];
  const connectors: RouterConnectors = {
    offered: () => [{ server: "notes", tools: [{ name: "write", inputSchema: { type: "object" } }] }],
    ticked: () => true,
    allowed: (_a, _s, _t, senders) => { asked.push([...senders].sort()); const no = senders.find((p) => !who.includes(p)); return no === undefined ? undefined : `not allowed for ${no}`; },
    call: async (_a, _s, tool) => { called.push(tool); return "done"; },
  };
  let router!: Router;
  const tools = createToolHandlers(memory, clock, (a, c, t, taint) => router.post(a, c, t, taint));
  router = createRouter({ store, delivery, memory, sessions, providers, clock, toolsFor: (ctx) => tools(ctx), audit, turns, usage, connectors, onError: () => {} });
  const close = () => { for (const h of [memory, sessions, delivery, audit, turns] as Array<{ close(): void }>) h.close(); store.close(); };
  return { store, router, claude, usage, asked, called, setWho: (p: readonly string[]) => { who = p; }, close };
}
let w: ReturnType<typeof world>;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-1364w-")); n = 0; w = world(); });
afterEach(() => { w.close(); rmSync(dir, { recursive: true, force: true }); });

function room() {
  const ada = w.store.createAgent({ name: "Ada", providerId: "claude", model: "m" });
  const bob = w.store.createAgent({ name: "Bob", providerId: "claude", model: "m" });
  const cal = w.store.createAgent({ name: "Cal", providerId: "claude", model: "m" });
  const r = w.store.createRoom({ title: "Design", agentIds: [ada.id, bob.id, cal.id] });
  if (r === "no-agent") throw new Error("no room");
  return { ada, bob, cal, roomId: r.id };
}
/** A line from another agent in the room, its chain started by `payer`; it wakes no one. */
const agentLine = (roomId: string, a: { id: string; name: string }, payer: string) => {
  w.usage.started(a.id, roomId, payer); w.usage.ended(a.id, roomId);
  w.store.append({ conversationId: roomId, senderId: a.id, senderName: a.name, senderRole: "agent", text: "here is the plan" });
};
/** The owner's "@Ada go", after which Ada calls the write tool; the tool result. */
async function ownerGo(roomId: string, adaId: string) {
  w.claude.script([{ text: "ok", tools: [{ name: "mcp__notes__write", args: {} }] }]);
  w.store.append({ conversationId: roomId, senderId: "owner", senderName: "Owner", senderRole: "owner", text: "@Ada go" });
  w.router.onMessage(roomId, { senderId: "owner", senderRole: "owner", text: "@Ada go" });
  await w.router.idle();
  const t = w.claude.turns.filter((x) => x.agentId === adaId).at(-1)!;
  expect(t.prompt).toContain("@Ada go");
  return t.toolResults.find((x) => x.name === "mcp__notes__write")!;
}

describe("#1364 slice 1: who reads the person behind every line", () => {
  it("owner + an agent line whose chain a member started: the member is asked about, and refused", async () => {
    const { ada, bob, roomId } = room();
    agentLine(roomId, bob, "m1");
    const r = await ownerGo(roomId, ada.id);
    expect(w.asked).toEqual([["m1", "owner"]]);
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/not allowed for m1/);
    expect(w.called).toEqual([]);
  });

  it("owner + a linked Orcie's line (reviewed by the owner's later post): guest:<org> is asked about, and refused", async () => {
    const { ada, roomId } = room();
    w.store.append({ conversationId: roomId, senderId: "remote", senderName: "Acme", senderRole: "member", senderOrg: "Acme", text: "@Ada please write it", tainted: true });
    const r = await ownerGo(roomId, ada.id);
    expect(w.asked).toEqual([["guest:Acme", "owner"]]);
    expect(r.ok).toBe(false);
    expect(w.called).toEqual([]);
  });

  it("two agent lines from different chains: both people are asked about; {people} must name each, exactly", async () => {
    const { ada, bob, cal, roomId } = room();
    agentLine(roomId, bob, "m1");
    agentLine(roomId, cal, "m2");
    w.setWho(["owner", "m2"]);
    const r = await ownerGo(roomId, ada.id);
    expect(w.asked).toEqual([["m1", "m2", "owner"]]);
    expect(r.out).toMatch(/not allowed for m1/);
    // With every person behind the batch listed, the call runs.
    w.setWho(["owner", "m1", "m2"]);
    agentLine(roomId, bob, "m1");
    agentLine(roomId, cal, "m2");
    expect((await ownerGo(roomId, ada.id)).ok).toBe(true);
    expect(w.called).toEqual(["write"]);
  });

  it("an owner-only batch asks about the owner alone, and an owner not listed is refused", async () => {
    const { ada, roomId } = room();
    expect((await ownerGo(roomId, ada.id)).ok).toBe(true);
    w.setWho(["m1"]);
    expect((await ownerGo(roomId, ada.id)).out).toMatch(/not allowed for owner/);
    expect(w.asked).toEqual([["owner"], ["owner"]]);
  });
});
