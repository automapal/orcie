// #568: while an agent has browser downloads, the first tool that isn't a platform tool taints the turn, on any runtime. Author: automapal-orcie-be-4.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../src/domain/conversation-router.js";
import { createProviderRegistry } from "../src/domain/provider-registry.js";
import { createToolHandlers } from "../src/domain/agent-tools.js";
import { FakeProvider } from "../src/adapters/fake-provider.js";
import { openSqliteStore } from "../src/adapters/sqlite-store.js";
import { openSqliteMemory } from "../src/adapters/sqlite-memory.js";
import { openSqliteSessions } from "../src/adapters/sqlite-sessions.js";
import { openSqliteAudit } from "../src/adapters/sqlite-audit.js";
import { openSqliteDelivery } from "../src/adapters/sqlite-delivery.js";
import { openSqliteTurns } from "../src/adapters/sqlite-turns.js";
import { openSqliteReminders } from "../src/adapters/sqlite-reminders.js";
import type { Store } from "../src/ports.js";

let dir: string; let has = true;
const clock = { now: () => new Date(Date.UTC(2026, 11, 21, 9, 0, 0)) };
let store: Store; let router: Router; let fake: FakeProvider; let closers: Array<{ close(): void }>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "orcie-dltaint-")); has = true;
  store = openSqliteStore(dir, clock, "w");
  const memory = openSqliteMemory(dir, "w"), sessions = openSqliteSessions(dir, "w"), audit = openSqliteAudit(dir, "w"), turns = openSqliteTurns(dir, "w");
  const delivery = openSqliteDelivery(dir, "w"), reminders = openSqliteReminders(dir, "w");
  fake = new FakeProvider();
  const providers = createProviderRegistry(); providers.register(fake);
  const tools = createToolHandlers(memory, clock, (a, c, t, taint) => router.post(a, c, t, taint), undefined, reminders);
  router = createRouter({ store, delivery, memory, sessions, providers, clock, toolsFor: (ctx) => tools(ctx), audit, turns, reminders, onError: () => {},
    downloads: { has: () => has } });
  closers = [memory, sessions, audit, turns, delivery, reminders];
});
afterEach(() => { for (const h of closers) h.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });

async function turn(tool: string): Promise<boolean> {
  const a = store.agent("ada") ?? store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
  fake.script([{ text: "done", tools: [{ name: tool, args: {}, end: "ok" }] }]);
  store.append({ conversationId: a.dmId, senderId: "owner", senderName: "Owner", senderRole: "owner", text: "go" });
  router.onMessage(a.dmId, { senderId: "owner", senderRole: "owner", text: "go" });
  await router.idle();
  const reply = store.messages(a.dmId, {})!.filter((m) => m.senderId !== "owner").at(-1)!;
  return reply.tainted === true;
}

describe("downloads taint the turn", () => {
  it.each(["Bash", "Read", "local_shell", "run_command"])("a %s call, whatever the runtime, taints the turn while the agent has downloads", async (tool) => {
    expect(await turn(tool)).toBe(true);
  });
  it("nothing taints once the owner has cleared the downloads", async () => {
    has = false;
    expect(await turn("Bash")).toBe(false);
  });
  it("a turn that calls only platform tools is not tainted by the downloads", async () => {
    expect(await turn("mcp__orcie__remember")).toBe(false);
  });
});
