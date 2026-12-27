// Wake cap (owner's token plan, item B): one wake carries the newest unseen messages up to WAKE_MAX_MESSAGES / WAKE_MAX_CHARS;
// older ones are named in a note and marked seen with the turn's claim, so a backlog of 500 is one small wake, not ten big ones.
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
const ctxs: Array<{ tainted: boolean; ownerOnly: boolean | undefined }> = [];
type World = { turns: ReturnType<typeof openSqliteTurns>; delivery: ReturnType<typeof openSqliteDelivery>; store: Store; router: Router; fake: FakeProvider; sessions: SessionStore; memory: MemoryStore; audit: AuditLog; close(): void };
function world(o: { noReview?: boolean } = {}): World {
  const store = openSqliteStore(dir, clock, "w"), memory = openSqliteMemory(dir, "w"), sessions = openSqliteSessions(dir, "w");
  const opened = openSqliteDelivery(dir, "w");
  // Without a review source (D91), the router decides taint from the delivered lines themselves.
  const delivery = o.noReview ? Object.assign(Object.create(opened) as typeof opened, { review: undefined }) : opened;
  const audit = openSqliteAudit(dir, "w"), turns = openSqliteTurns(dir, "w");
  const fake = new FakeProvider();
  const providers = createProviderRegistry(); providers.register(fake);
  let router!: Router;
  const tools = createToolHandlers(memory, clock, (a, c, t, taint) => router.post(a, c, t, taint));
  router = createRouter({ store, delivery, memory, sessions, providers, clock, toolsFor: (ctx) => { ctxs.push({ tainted: ctx.tainted, ownerOnly: ctx.ownerOnly }); return tools(ctx); }, audit, turns, onError: () => {} });
  return { turns, delivery, store, router, fake, sessions, memory, audit, close: () => { for (const h of [memory, sessions, opened, audit, turns] as Array<{ close(): void }>) h.close(); store.close(); } };
}
let w: World;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-wakecap-")); n = 0; ctxs.length = 0; w = world(); });
afterEach(() => { w.close(); rmSync(dir, { recursive: true, force: true }); });


import { capWake, WAKE_MAX_CHARS, WAKE_MAX_MESSAGES } from "../../src/domain/turns.js";
const newPart = (p: string) => p.split("New messages:").pop()!;
const backlog = (x: World, conversationId: string, n: number, text = (i: number) => `backlog message ${i}`) => {
  for (let i = 1; i <= n; i++) x.store.append({ conversationId, senderId: "owner", senderName: "Owner", senderRole: "owner", text: text(i) });
};
const wake = (x: World, conversationId: string, text: string) => {
  x.store.append({ conversationId, senderId: "owner", senderName: "Owner", senderRole: "owner", text });
  x.router.onMessage(conversationId, { senderId: "owner", senderRole: "owner", text });
};

describe("wake cap (owner's token plan, item B)", () => {
  it("an agent asleep through a backlog over the cap gets one wake under 12k characters: the newest 30, starting with the note; the 471 older ones stay readable with read_room", async () => {
    const a = w.store.createAgent({ name: "Shopper", providerId: "fake", model: "m" });
    backlog(w, a.dmId, 500); // stored, nobody woken: the agent sleeps through them
    wake(w, a.dmId, "the newest one");
    await w.router.idle();
    expect(w.fake.turns).toHaveLength(1);
    const prompt = w.fake.turns[0]!.prompt;
    const part = newPart(prompt);
    expect(part.length).toBeLessThan(WAKE_MAX_CHARS);
    expect(prompt.startsWith(`471 older messages not shown; use read_room "${a.dmId}" with before 472 to read them.`)).toBe(true);
    expect(part).toContain("the newest one");
    expect(part).toContain("backlog message 472");
    expect(part).not.toContain("backlog message 471\n");
    expect((part.match(/^#\d+ /gm) ?? []).length).toBe(WAKE_MAX_MESSAGES);
    // The cursor moved past them, so no second wake...
    expect(w.delivery.unseen(a.id, a.dmId, 10)).toEqual([]);
    await w.router.idle();
    expect(w.fake.turns).toHaveLength(1);
    // ...and none is lost: paging back with read_room from the note's number returns every one of them.
    const read: string[] = [];
    let before = 472;
    for (let i = 0; i < 20; i++) { // bounded: a store that ignored `before` would page forever
      const page = w.memory.readRoom(a.id, a.dmId, 50, before)!;
      if (page.length === 0 || page[0]!.seq >= before) break;
      read.unshift(...page.map((m) => m.text));
      before = page[0]!.seq;
    }
    expect(read).toEqual(Array.from({ length: 471 }, (_, i) => `backlog message ${i + 1}`));
  });
  it("the character cap cuts before the message cap: big messages give fewer lines, still under 12k", async () => {
    const a = w.store.createAgent({ name: "Shopper", providerId: "fake", model: "m" });
    backlog(w, a.dmId, 40, (i) => `big ${i} ` + "x".repeat(1500));
    wake(w, a.dmId, "go");
    await w.router.idle();
    const part = newPart(w.fake.turns[0]!.prompt);
    expect(part.length).toBeLessThan(WAKE_MAX_CHARS);
    expect(w.fake.turns[0]!.prompt).toMatch(/^\d+ older messages not shown; use read_room/);
    expect(part).toContain("big 40 ");
    expect(w.delivery.unseen(a.id, a.dmId, 10)).toEqual([]);
  });
  it("a single 2.4 MB message is cut to fit, with a note to read the rest", async () => {
    const a = w.store.createAgent({ name: "Shopper", providerId: "fake", model: "m" });
    wake(w, a.dmId, "HEAD " + "y".repeat(2_400_000));
    await w.router.idle();
    const part = newPart(w.fake.turns[0]!.prompt);
    expect(part.length).toBeLessThan(WAKE_MAX_CHARS);
    expect(part).toContain("HEAD ");
    expect(part).toContain("[cut: too long to show in full]");
  });
  it("a small batch is unchanged: no note, every message", async () => {
    const a = w.store.createAgent({ name: "Shopper", providerId: "fake", model: "m" });
    backlog(w, a.dmId, 3);
    wake(w, a.dmId, "hi");
    await w.router.idle();
    const part = newPart(w.fake.turns[0]!.prompt);
    expect(w.fake.turns[0]!.prompt).not.toContain("not shown");
    for (const t of ["backlog message 1", "backlog message 3", "hi"]) expect(part).toContain(t);
  });
  it("capWake keeps the newest, oldest first, and counts what it dropped", () => {
    const msgs = Array.from({ length: 5 }, (_, i) => ({ seq: i + 1, senderId: "o", senderName: "Owner", senderRole: "owner" as const, text: "z".repeat(100), createdAt: "", tainted: false }));
    const r = capWake(msgs, { maxMessages: 3 });
    expect(r.kept.map((m) => m.seq)).toEqual([3, 4, 5]);
    expect(r.dropped).toBe(2);
    const c = capWake(msgs, { maxChars: 250 });
    expect(c.kept.map((m) => m.seq)).toEqual([4, 5]);
    expect(c.dropped).toBe(3);
  });

  describe("QA on 654927d2 / f0e7d3e7: what the cap leaves out still counts for taint and owner-only", () => {
    const tainted = (x: World, conversationId: string) => x.store.append({ conversationId, senderId: "peer-agent", senderName: "Peer", senderRole: "agent", text: "outside text", tainted: true });
    const reminder = (x: World, conversationId: string) => x.store.append({ conversationId, senderId: "reminder", senderName: "Reminder", senderRole: "system", text: "a reminder" });
    it("without a review source: a tainted message just past the 30-message cap makes the turn tainted", async () => {
      w.close(); w = world({ noReview: true });
      const a = w.store.createAgent({ name: "Shopper", providerId: "fake", model: "m" });
      tainted(w, a.dmId); backlog(w, a.dmId, WAKE_MAX_MESSAGES - 1); wake(w, a.dmId, "now");
      await w.router.idle();
      expect(newPart(w.fake.turns[0]!.prompt)).not.toContain("outside text");
      expect(ctxs.at(-1)).toMatchObject({ tainted: true, ownerOnly: false });
    });
    it("without a review source: a tainted message the character cap leaves out makes the turn tainted", async () => {
      w.close(); w = world({ noReview: true });
      const a = w.store.createAgent({ name: "Shopper", providerId: "fake", model: "m" });
      wake(w, a.dmId, "first"); await w.router.idle(); // a first, clean turn: the next wake carries no history block
      tainted(w, a.dmId); backlog(w, a.dmId, 1, () => "x".repeat(WAKE_MAX_CHARS - 30)); wake(w, a.dmId, "now");
      await w.router.idle();
      expect(w.fake.turns).toHaveLength(2);
      expect(w.fake.turns[1]!.prompt).toMatch(/^1 older message not shown/); // the character cap left the tainted line out
      expect(ctxs.at(-1)).toMatchObject({ tainted: true, ownerOnly: false });
    });
    it("someone else's untainted line just past the cap makes an owner-DM turn not owner-only", async () => {
      const a = w.store.createAgent({ name: "Shopper", providerId: "fake", model: "m" });
      reminder(w, a.dmId); backlog(w, a.dmId, WAKE_MAX_MESSAGES - 1); wake(w, a.dmId, "now");
      await w.router.idle();
      expect(ctxs.at(-1)).toMatchObject({ tainted: false, ownerOnly: false });
    });
    it("a backlog of only the owner's own clean posts past the cap stays clean and owner-only", async () => {
      const a = w.store.createAgent({ name: "Shopper", providerId: "fake", model: "m" });
      backlog(w, a.dmId, WAKE_MAX_MESSAGES + 5); wake(w, a.dmId, "now");
      await w.router.idle();
      expect(ctxs.at(-1)).toMatchObject({ tainted: false, ownerOnly: true });
    });
  });
});
