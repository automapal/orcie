// #210: a turn that fails while Orcie rebuilds its agent images is queued, not dropped. Its messages stay unseen and the agent
// answers them on its own once the build is over; nobody sends anything again. Without a build nothing is re-run.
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
import type { Store } from "../../src/ports.js";

let dir: string; let building: boolean;
const clock = { now: () => new Date(Date.UTC(2026, 11, 18, 9, 0, 0)) };
let store: Store; let router: Router; let fake: FakeProvider; let closers: Array<{ close(): void }>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "orcie-210-")); building = true;
  store = openSqliteStore(dir, clock, "w");
  const memory = openSqliteMemory(dir, "w"), sessions = openSqliteSessions(dir, "w"), audit = openSqliteAudit(dir, "w"), turns = openSqliteTurns(dir, "w"), delivery = openSqliteDelivery(dir, "w");
  fake = new FakeProvider();
  const providers = createProviderRegistry(); providers.register(fake);
  const tools = createToolHandlers(memory, clock, (a, c, t, taint) => router.post(a, c, t, taint));
  router = createRouter({ store, delivery, memory, sessions, providers, clock, toolsFor: (ctx) => tools(ctx), audit, turns, onError: () => {}, imagesBuilding: () => building });
  closers = [memory, sessions, audit, turns, delivery];
});
afterEach(() => { for (const h of closers) h.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });

const texts = (cid: string) => store.messages(cid, {})!.map((m) => m.text);
const ownerSays = async (cid: string, text: string) => {
  store.append({ conversationId: cid, senderId: "owner", senderName: "Owner", senderRole: "owner", text });
  router.onMessage(cid, { senderId: "owner", senderRole: "owner", text });
  await router.idle();
};

describe("#210 turns during an image rebuild", () => {
  it("a turn that fails during the build is answered by itself once the build ends, once", async () => {
    const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    fake.script([{ fail: "transient" }, "here is the answer"]);
    await ownerSays(a.dmId, "what is the plan?");
    expect(fake.turns).toHaveLength(1);
    const notice = texts(a.dmId).find((t) => t.includes("building its agent images"));
    expect(notice).toBeDefined();
    expect(notice).toContain("Your message is kept");
    expect(notice).not.toContain("Send the message again");

    router.tick(); await router.idle(); // still building: nothing runs yet
    expect(fake.turns).toHaveLength(1);

    building = false;
    router.tick(); await router.idle();
    expect(fake.turns).toHaveLength(2);
    expect(fake.turns[1]!.prompt).toContain("what is the plan?");
    expect(texts(a.dmId)).toContain("here is the answer");

    router.tick(); await router.idle(); // woken once, not on every tick
    expect(fake.turns).toHaveLength(2);
  });

  it("nothing re-runs if a later message already got the agent to answer before the build ended", async () => {
    const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    fake.script([{ fail: "transient" }, "answered both"]);
    await ownerSays(a.dmId, "first");
    await ownerSays(a.dmId, "second"); // the old image still works for this one
    expect(fake.turns).toHaveLength(2);
    expect(fake.turns[1]!.prompt).toContain("first");
    building = false;
    router.tick(); await router.idle();
    expect(fake.turns).toHaveLength(2);
  });

  it("with no build a failed turn is not queued: the usual notice, and tick runs nothing", async () => {
    building = false;
    const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    fake.script([{ fail: "transient" }, "should not run"]);
    await ownerSays(a.dmId, "hi");
    expect(texts(a.dmId).some((t) => t.includes("could not answer. Send the message again"))).toBe(true);
    router.tick(); await router.idle();
    expect(fake.turns).toHaveLength(1);
  });

  // [automapal-orcie-be-4] #210 gap (1): the build replaces the container, so a container_down then is queued too.
  it("a container that is down during the build is queued like any failure, not told to restart and send again", async () => {
    const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    fake.script([{ fail: "container_down" }, "back up"]);
    await ownerSays(a.dmId, "are you there?");
    expect(texts(a.dmId).some((t) => /Restart it|send the message again/i.test(t))).toBe(false);
    expect(texts(a.dmId).find((t) => t.includes("building its agent images"))).toContain("Your message is kept");
    building = false;
    router.tick(); await router.idle();
    expect(fake.turns).toHaveLength(2);
    expect(fake.turns[1]!.prompt).toContain("are you there?");
    expect(texts(a.dmId)).toContain("back up");
  });

  it("with no build a container that is down gets the Restart notice, and tick runs nothing", async () => {
    building = false;
    const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    fake.script([{ fail: "container_down" }, "should not run"]);
    await ownerSays(a.dmId, "hi");
    expect(texts(a.dmId).some((t) => t.includes("Restart it, then send the message again"))).toBe(true);
    router.tick(); await router.idle();
    expect(fake.turns).toHaveLength(1);
  });
});
