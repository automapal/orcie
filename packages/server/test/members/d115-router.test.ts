// D115: the router writes back to the owner DM a thing came from. A reminder or a still_working wake booked in a co-owner's DM
// fires there, never in the first owner's; one booked in the first owner's DM, or with no DM recorded, stays where it always was.
// Author: automapal-backend-dev-2.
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
import { openSqliteReminders } from "../../src/adapters/sqlite-reminders.js";
import type { Store } from "../../src/ports.js";

let dir: string; let nowMs: number;
const clock = { now: () => new Date(nowMs) };
let store: Store; let router: Router; let fake: FakeProvider; let closers: Array<{ close(): void }>;
let reminders: ReturnType<typeof openSqliteReminders>; let delivery: ReturnType<typeof openSqliteDelivery>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "orcie-d115r-")); nowMs = Date.UTC(2026, 11, 13, 9, 0, 0);
  store = openSqliteStore(dir, clock, "w");
  const memory = openSqliteMemory(dir, "w"), sessions = openSqliteSessions(dir, "w"), audit = openSqliteAudit(dir, "w"), turns = openSqliteTurns(dir, "w");
  delivery = openSqliteDelivery(dir, "w"); reminders = openSqliteReminders(dir, "w");
  fake = new FakeProvider();
  const providers = createProviderRegistry(); providers.register(fake);
  const tools = createToolHandlers(memory, clock, (a, c, t, taint) => router.post(a, c, t, taint), undefined, reminders, undefined, undefined, undefined, undefined, undefined, (a, m, c) => router.stillWorking(a, m, c));
  router = createRouter({ store, delivery, memory, sessions, providers, clock, toolsFor: (ctx) => tools(ctx), audit, turns, reminders, onError: () => {} });
  closers = [memory, sessions, audit, turns, delivery, reminders];
});
afterEach(() => { for (const h of closers) h.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });

const texts = (cid: string) => store.messages(cid, {})!.map((m) => m.text);
const agentWithCoOwner = () => {
  const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
  const coDm = store.ensureCoOwnerDm(a.id, "p-co")!;
  return { a, coDm };
};

describe("D115 reminders and wakes return to the DM they came from", () => {
  it("a reminder booked in a co-owner's DM fires there and wakes the agent there", async () => {
    const { a, coDm } = agentWithCoOwner();
    const r = reminders.addReminder(a.id, "check the build", new Date(nowMs + 60_000), clock.now(), coDm);
    if (r === "limit") throw new Error("limit");
    router.remind(r);
    await router.idle();
    expect(texts(coDm)).toContain("Reminder for Ada: check the build");
    expect(texts(a.dmId).some((t) => t.includes("check the build"))).toBe(false);
    expect(fake.turns.at(-1)!.prompt).toContain("check the build");
  });

  it("a reminder with no DM recorded, or one that is not this agent's, fires in the first owner's DM as before", async () => {
    const { a } = agentWithCoOwner();
    const other = store.createAgent({ name: "Bo", providerId: "fake", model: "m" });
    const foreign = store.ensureCoOwnerDm(other.id, "p-co")!;
    for (const [note, dm] of [["plain", undefined], ["foreign", foreign]] as const) {
      const r = reminders.addReminder(a.id, note, new Date(nowMs + 60_000), clock.now(), dm);
      if (r === "limit") throw new Error("limit");
      router.remind(r);
    }
    await router.idle();
    expect(texts(a.dmId)).toEqual(expect.arrayContaining(["Reminder for Ada: plain", "Reminder for Ada: foreign"]));
    expect(texts(foreign).some((t) => t.includes("foreign"))).toBe(false);
  });

  it("a still_working wake asked in a co-owner's DM lands in that DM", async () => {
    const { a, coDm } = agentWithCoOwner();
    router.stillWorking(a.id, 5, coDm);
    nowMs += 6 * 60_000;
    router.tick();
    await router.idle();
    expect(texts(coDm).some((t) => t.startsWith("Wake-up:"))).toBe(true);
    expect(texts(a.dmId).some((t) => t.startsWith("Wake-up:"))).toBe(false);
  });
});
