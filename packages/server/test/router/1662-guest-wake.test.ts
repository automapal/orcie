// #1662 §6 [automapal-orcie-be-2]: a guest line (a chat-channel sender) wakes only the binding's agent, and only while it's a member
// of the room; naming another agent, @here, or an owner-style "everyone" wakes nobody else.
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
import type { ConversationView } from "@orcie/contract";
import type { Store } from "../../src/ports.js";

let dir: string; let n = 0; let closeAll: () => void;
const clock = { now: () => new Date(Date.UTC(2026, 11, 7, 9, 0, n++)) };
let store: Store; let router: Router; let fake: FakeProvider;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "orcie-1662wake-")); n = 0;
  store = openSqliteStore(dir, clock, "w");
  const memory = openSqliteMemory(dir, "w"), sessions = openSqliteSessions(dir, "w"), delivery = openSqliteDelivery(dir, "w");
  const audit = openSqliteAudit(dir, "w"), turns = openSqliteTurns(dir, "w");
  fake = new FakeProvider();
  const providers = createProviderRegistry(); providers.register(fake);
  const tools = createToolHandlers(memory, clock, (a, c, t, taint) => router.post(a, c, t, taint));
  router = createRouter({ store, delivery, memory, sessions, providers, clock, toolsFor: (ctx) => tools(ctx), audit, turns, onError: () => {} });
  closeAll = () => { for (const h of [memory, sessions, delivery, audit, turns] as Array<{ close(): void }>) h.close(); store.close(); };
});
afterEach(() => { closeAll(); rmSync(dir, { recursive: true, force: true }); });

const guest = (room: string, text: string, wakeOnly?: string) => {
  store.append({ conversationId: room, senderId: "guest:b:s", senderName: "Ann (guest · Acme · #help)", senderRole: "guest", text });
  router.onMessage(room, { senderId: "guest:b:s", senderRole: "guest", text, ...(wakeOnly !== undefined ? { wakeOnly } : {}) });
};

describe("#1662 §6: a guest line wakes only the bound agent", () => {
  it("wakes the bound agent (not the room's first member), whoever the text names", async () => {
    const ada = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    const bo = store.createAgent({ name: "Bo", providerId: "fake", model: "m" });
    const room = store.createRoom({ title: "Help", agentIds: [ada.id, bo.id] }) as ConversationView;
    // Bo's own answer is neutral: the default echo would repeat "@Ada", and an agent's line may wake an agent.
    fake.script(["on it"], bo.id);
    guest(room.id, "@Ada and @everyone, Ada please answer", bo.id);
    await router.idle();
    expect(fake.turns.map((t) => t.agentId)).toEqual([bo.id]);
  });

  it("wakes nobody without a bound agent, or when the bound agent isn't in the room", async () => {
    const ada = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    const bo = store.createAgent({ name: "Bo", providerId: "fake", model: "m" });
    const room = store.createRoom({ title: "Help", agentIds: [ada.id] }) as ConversationView;
    guest(room.id, "hello Ada");
    guest(room.id, "hello Ada", bo.id);
    await router.idle();
    expect(fake.turns).toEqual([]);
  });
});
