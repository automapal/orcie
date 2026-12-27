// #453 upgrade drain: running turns finish, a message that arrives meanwhile is stored and answered after the restart, and a turn
// the cap cut is retried through recover().
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../src/domain/conversation-router.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { createToolHandlers } from "../../src/domain/agent-tools.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { openSqliteMemory } from "../../src/adapters/sqlite-memory.js";
import { openSqliteSessions } from "../../src/adapters/sqlite-sessions.js";
import { openSqliteAudit } from "../../src/adapters/sqlite-audit.js";
import { openSqliteDelivery } from "../../src/adapters/sqlite-delivery.js";
import { openSqliteTurns } from "../../src/adapters/sqlite-turns.js";
import type { AuditLog, MemoryStore, SessionStore, Store } from "../../src/ports.js";

let dir: string; let n = 0;
const clock = { now: () => new Date(Date.UTC(2026, 11, 7, 9, 0, n++)) };
type World = { turns: ReturnType<typeof openSqliteTurns>; delivery: ReturnType<typeof openSqliteDelivery>; store: Store; router: Router; fake: FakeProvider; sessions: SessionStore; memory: MemoryStore; audit: AuditLog; close(): void };
function world(): World {
  const store = openSqliteStore(dir, clock, "w"), memory = openSqliteMemory(dir, "w"), sessions = openSqliteSessions(dir, "w");
  const delivery = openSqliteDelivery(dir, "w"), audit = openSqliteAudit(dir, "w"), turns = openSqliteTurns(dir, "w");
  const fake = new FakeProvider();
  const providers = createProviderRegistry(); providers.register(fake);
  let router!: Router;
  const tools = createToolHandlers(memory, clock, (a, c, t, taint) => router.post(a, c, t, taint));
  router = createRouter({ store, delivery, memory, sessions, providers, clock, toolsFor: (ctx) => tools(ctx), audit, turns, onError: () => {} });
  return { turns, delivery, store, router, fake, sessions, memory, audit, close: () => { for (const h of [memory, sessions, delivery, audit, turns] as Array<{ close(): void }>) h.close(); store.close(); } };
}
let w: World;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-d453-")); n = 0; w = world(); });
afterEach(() => { w.close(); rmSync(dir, { recursive: true, force: true }); });

const agentReplies = (x: World, id: string) => (x.store.messages(id, {}) ?? []).filter((m) => m.senderRole === "agent");
const post = (x: World, id: string, text: string) => {
  x.store.append({ conversationId: id, senderId: "owner", senderName: "Owner", senderRole: "owner", text });
  x.router.onMessage(id, { senderId: "owner", senderRole: "owner", text });
};

describe("#453 drain", () => {
  it("a running turn finishes; a message that arrives during the drain stays unseen and is answered after the restart", async () => {
    const a = w.store.createAgent({ name: "Shopper", providerId: "fake", model: "m" });
    w.fake.blockNext();
    post(w, a.dmId, "first");
    await new Promise((r) => setTimeout(r, 30));
    w.router.setDraining(true);
    expect(w.router.drainState()).toEqual({ draining: true, running: [{ agentId: a.id, conversationId: a.dmId }] });
    post(w, a.dmId, "second, during the drain");
    w.fake.release(); await w.router.idle();
    expect(agentReplies(w, a.dmId)).toHaveLength(1); // the running turn finished
    expect(w.fake.turns).toHaveLength(1); // and nothing new started
    expect(w.router.drainState().running).toEqual([]);
    // The restart: a new process on the same data folder; its start-up wake answers what waited.
    w.close(); w = world();
    w.router.resumeAll(); await w.router.idle();
    expect(w.fake.turns.at(-1)!.prompt).toContain("second, during the drain");
    expect(agentReplies(w, a.dmId)).toHaveLength(2);
  });
  it("#453 item 3: every drain change is published as server-drain, including a running turn finishing", async () => {
    const a = w.store.createAgent({ name: "Shopper", providerId: "fake", model: "m" });
    const seen: unknown[] = [];
    const orig = w.store.publishEvent.bind(w.store);
    w.store.publishEvent = (e) => { if (e.type === "server-drain") seen.push({ draining: e.draining, running: e.running }); orig(e); };
    w.fake.blockNext();
    post(w, a.dmId, "first");
    await new Promise((r) => setTimeout(r, 30));
    w.router.setDraining(true);
    w.fake.release(); await w.router.idle();
    w.router.setDraining(false);
    expect(seen).toEqual([
      { draining: true, running: [{ agentId: a.id, name: "Shopper" }] },
      { draining: true, running: [] },
      { draining: false, running: [] },
    ]);
  });
  it("ending the drain in the same process answers what waited", async () => {
    const a = w.store.createAgent({ name: "Shopper", providerId: "fake", model: "m" });
    w.router.setDraining(true);
    post(w, a.dmId, "held");
    await w.router.idle();
    expect(w.fake.turns).toHaveLength(0);
    w.router.setDraining(false); await w.router.idle();
    expect(agentReplies(w, a.dmId)).toHaveLength(1);
  });
  it("the cap expires: the turn the restart cut is retried once through recover()", async () => {
    const a = w.store.createAgent({ name: "Shopper", providerId: "fake", model: "m" });
    const r = w.store.append({ conversationId: a.dmId, senderId: "owner", senderName: "Owner", senderRole: "owner", text: "cut mid-turn" });
    const seq = (r as { message: { seq: number } }).message.seq;
    w.turns.begin({ turnKey: "cut1", agentId: a.id, conversationId: a.dmId, upto: seq, attempt: 1, tainted: false, startedAt: new Date(Date.UTC(2026, 11, 7, 9, 0, 0)).toISOString(), chargedTokens: 0, chargedActions: 0 });
    w.router.recover(); await w.router.idle();
    expect(w.fake.turns).toHaveLength(1);
    expect(w.fake.turns[0]!.prompt).toContain("cut mid-turn");
    expect(agentReplies(w, a.dmId)).toHaveLength(1);
    expect(w.turns.leftover()).toHaveLength(0);
  });
});
