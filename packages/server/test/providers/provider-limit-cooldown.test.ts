// #1007: after a provider's 429 with a known reset, the router shows one "usage limit, resumes at HH:MM" notice per room, runs
// no turn for those agents until the reset, and wakes the queued turns at the reset, once each. Without a reset: the old notice.
// Author: automapal-orcie-be-2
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
import { resumeLabel } from "../../src/ports.js";
import type { Store } from "../../src/ports.js";

const T0 = Date.UTC(2026, 11, 18, 9, 0, 0);
const RESET = T0 + 65 * 60_000; // 10:05 UTC
let nowMs = T0;
const clock = { now: () => new Date(nowMs) };
let dir: string; let store: Store; let router: Router; let fake: FakeProvider; let closers: Array<{ close(): void }>;

beforeEach(() => {
  nowMs = T0;
  dir = mkdtempSync(join(tmpdir(), "orcie-1007-"));
  store = openSqliteStore(dir, clock, "w");
  const memory = openSqliteMemory(dir, "w"), sessions = openSqliteSessions(dir, "w"), audit = openSqliteAudit(dir, "w"), turns = openSqliteTurns(dir, "w"), delivery = openSqliteDelivery(dir, "w");
  fake = new FakeProvider();
  const providers = createProviderRegistry(); providers.register(fake);
  const tools = createToolHandlers(memory, clock, (a, c, t, taint) => router.post(a, c, t, taint));
  router = createRouter({ store, delivery, memory, sessions, providers, clock, toolsFor: (ctx) => tools(ctx), audit, turns, onError: () => {} });
  closers = [memory, sessions, audit, turns, delivery];
});
afterEach(() => { for (const h of closers) h.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });

const texts = (cid: string) => store.messages(cid, {})!.map((m) => m.text);
const ownerSays = async (cid: string, text: string) => {
  store.append({ conversationId: cid, senderId: "owner", senderName: "Owner", senderRole: "owner", text });
  router.onMessage(cid, { senderId: "owner", senderRole: "owner", text });
  await router.idle();
};
const limitNotices = (cid: string) => texts(cid).filter((t) => t.includes("usage limit"));

describe("#1007 provider usage-limit cooldown", () => {
  it("resumeLabel: HH:MM UTC, with the date when the reset is a day away", () => {
    expect(resumeLabel(RESET, T0)).toBe("10:05 UTC");
    expect(resumeLabel(T0 + 2 * 86_400_000, T0)).toBe("2026-12-20 09:00 UTC");
  });

  it("two agents in one room hit the limit: one notice, nothing runs before the reset, each answers once after it", async () => {
    const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    const b = store.createAgent({ name: "Bo", providerId: "fake", model: "m" });
    const room = store.createRoom({ title: "Team", agentIds: [a.id, b.id] });
    if (room === "no-agent") throw new Error("room");
    fake.script([{ fail: "provider_limit", resumeAt: RESET }, "ada answers"], a.id);
    fake.script([{ fail: "provider_limit", resumeAt: RESET }, "bo answers"], b.id);
    await ownerSays(room.id, "@here what is the plan?");
    expect(fake.turns).toHaveLength(2);
    const notes = limitNotices(room.id);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("resume at 10:05 UTC");
    expect(notes[0]).toContain("nothing needs to be sent again");

    nowMs = RESET - 1000;
    router.tick(); await router.idle();
    expect(fake.turns).toHaveLength(2);

    nowMs = RESET + 1000;
    router.tick(); await router.idle();
    expect(fake.turns).toHaveLength(4);
    for (const t of fake.turns.slice(2)) expect(t.prompt).toContain("what is the plan?");
    expect(texts(room.id)).toEqual(expect.arrayContaining(["ada answers", "bo answers"]));

    router.tick(); await router.idle(); // woken once, not on every tick
    expect(fake.turns).toHaveLength(4);
  });

  it("a message during the cooldown calls no provider; it is answered at the reset", async () => {
    const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    fake.script([{ fail: "provider_limit", resumeAt: RESET }, "answered both"]);
    await ownerSays(a.dmId, "first");
    expect(fake.turns).toHaveLength(1);
    nowMs = T0 + 10 * 60_000;
    await ownerSays(a.dmId, "second");
    expect(fake.turns).toHaveLength(1);
    expect(limitNotices(a.dmId)).toHaveLength(1);

    nowMs = RESET;
    router.tick(); await router.idle();
    expect(fake.turns).toHaveLength(2);
    expect(fake.turns[1]!.prompt).toContain("first");
    expect(fake.turns[1]!.prompt).toContain("second");
    expect(texts(a.dmId)).toContain("answered both");
  });

  it("without a reset time: the old per-agent notice, and tick re-runs nothing", async () => {
    const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    fake.script([{ fail: "provider_limit" }]);
    await ownerSays(a.dmId, "hello");
    expect(texts(a.dmId).some((t) => t.includes("Ada could not answer") && t.includes("Try again later"))).toBe(true);
    nowMs = T0 + 3_600_000;
    router.tick(); await router.idle();
    expect(fake.turns).toHaveLength(1);
  });

  it("a reset already in the past is not a cooldown", async () => {
    const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    fake.script([{ fail: "provider_limit", resumeAt: T0 - 1000 }, "later"]);
    await ownerSays(a.dmId, "hello");
    expect(texts(a.dmId).some((t) => t.includes("Ada could not answer"))).toBe(true);
    await ownerSays(a.dmId, "again");
    expect(fake.turns).toHaveLength(2);
  });
});
