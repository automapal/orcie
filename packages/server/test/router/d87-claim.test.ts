// D87, one message one reply: a turn claims its batch on the read cursor (from exactly where it started) before it posts, so a
// second turn on the same message, in another process or session, posts nothing and is audited. Two servers on one database race.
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
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-d87-")); n = 0; w = world(); });
afterEach(() => { w.close(); rmSync(dir, { recursive: true, force: true }); });

const say = (x: World, conversationId: string, text: string, as: "owner" | "member" = "owner", parentSeq?: number) => {
  x.store.append({ conversationId, senderId: as === "owner" ? "owner" : "m1", senderName: as === "owner" ? "Owner" : "Mia", senderRole: as, text, ...(as === "member" ? { tainted: true } : {}), ...(parentSeq !== undefined ? { parentSeq } : {}) });
  x.router.onMessage(conversationId, { senderId: as === "owner" ? "owner" : "m1", senderRole: as, text, ...(parentSeq !== undefined ? { parentSeq } : {}) } as never);
};
const lastPrompt = () => w.fake.turns.at(-1)!.prompt;
const historyOf = (p: string) => p.split("New messages:")[0]!;
async function chat(dmId: string, ...texts: string[]) { for (const t of texts) { say(w, dmId, t); await w.router.idle(); } }

describe("D87 one message, one reply", () => {
  it("two turns racing on one message (two servers on one database): only the first claim posts; the other is dropped and audited", async () => {
    const a = w.store.createAgent({ name: "Shopper", providerId: "fake", model: "m" });
    const other = world(); // a second server process on the same data folder
    try {
      w.fake.blockNext(); other.fake.blockNext();
      w.store.append({ conversationId: a.dmId, senderId: "owner", senderName: "Owner", senderRole: "owner", text: "hello once" });
      w.router.onMessage(a.dmId, { senderId: "owner", senderRole: "owner", text: "hello once" });
      other.router.onMessage(a.dmId, { senderId: "owner", senderRole: "owner", text: "hello once" });
      await new Promise((r) => setTimeout(r, 30));
      other.fake.release(); await other.router.idle(); // the other server answers first
      w.fake.release(); await w.router.idle(); // then this one finishes the same message
      const replies = (w.store.messages(a.dmId, {}) ?? []).filter((m) => m.senderRole === "agent");
      expect(replies).toHaveLength(1);
      expect(w.audit.recent(20).filter((e) => e.kind === "turn.duplicate_dropped")).toHaveLength(1);
      // The next message still gets its one reply.
      say(w, a.dmId, "and again"); await w.router.idle();
      expect((w.store.messages(a.dmId, {}) ?? []).filter((m) => m.senderRole === "agent")).toHaveLength(2);
    } finally { other.close(); }
  });
  it("a turn that failed claims nothing: the next turn handles the same message and posts exactly one reply", async () => {
    const a = w.store.createAgent({ name: "Shopper", providerId: "fake", model: "m" });
    w.fake.script([{ fail: "transient" }, "second try answers"]);
    say(w, a.dmId, "please help"); await w.router.idle();
    expect((w.store.messages(a.dmId, {}) ?? []).filter((m) => m.senderRole === "agent")).toHaveLength(0); // the failed turn posted no reply
    say(w, a.dmId, "hello again"); await w.router.idle();
    const replies = (w.store.messages(a.dmId, {}) ?? []).filter((m) => m.senderRole === "agent");
    expect(replies).toHaveLength(1);
    expect(replies[0]!.text).toContain("second try");
    expect(w.audit.recent(20).filter((e) => e.kind === "turn.duplicate_dropped")).toHaveLength(0);
    expect(w.fake.turns.at(-1)!.prompt).toContain("please help"); // the unanswered message was still unseen
  });
  it("a message in a thread and one in the main chat each get exactly one reply", async () => {
    const a = w.store.createAgent({ name: "Shopper", providerId: "fake", model: "m" });
    say(w, a.dmId, "main message"); await w.router.idle();
    const root = (w.store.messages(a.dmId, {}) ?? []).find((m) => m.text === "main message")!.seq;
    say(w, a.dmId, "thread message", "owner", root); await w.router.idle();
    say(w, a.dmId, "another main message"); await w.router.idle();
    const replies = (w.store.messages(a.dmId, {}) ?? []).filter((m) => m.senderRole === "agent");
    expect(replies).toHaveLength(3);
    expect(w.audit.recent(20).filter((e) => e.kind === "turn.duplicate_dropped")).toHaveLength(0);
  });
  it("a pending retry whose batch another server already answered posts nothing and ends its turn row", async () => {
    const a = w.store.createAgent({ name: "Shopper", providerId: "fake", model: "m" });
    const r = w.store.append({ conversationId: a.dmId, senderId: "owner", senderName: "Owner", senderRole: "owner", text: "answered elsewhere" });
    const seq = (r as { message: { seq: number } }).message.seq;
    // A restart leftover: this server's turn row for the message, which another server has since answered (its cursor moved).
    w.turns.begin({ turnKey: "leftover1", agentId: a.id, conversationId: a.dmId, upto: seq, attempt: 1, tainted: false, startedAt: new Date(Date.UTC(2026, 11, 7, 9, 0, 0)).toISOString(), chargedTokens: 0, chargedActions: 0 });
    w.delivery.advance(a.id, a.dmId, seq);
    expect(w.turns.leftover()).toHaveLength(1);
    w.router.recover(); await w.router.idle();
    expect(w.fake.turns).toHaveLength(0);
    expect((w.store.messages(a.dmId, {}) ?? []).filter((m) => m.senderRole === "agent" || m.senderRole === "system")).toHaveLength(0);
    expect(w.turns.leftover(), "the row is ended, so no later restart retries it or posts an 'interrupted' notice").toHaveLength(0);
  });
});
