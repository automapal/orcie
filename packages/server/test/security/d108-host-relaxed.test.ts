// D108: a host agent's turn is never relaxed.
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
const seen: Array<[string, string]> = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "orcie-d108h-")); nowMs = Date.UTC(2026, 11, 13, 9, 0, 0);
  store = openSqliteStore(dir, clock, "w");
  const memory = openSqliteMemory(dir, "w"), sessions = openSqliteSessions(dir, "w"), audit = openSqliteAudit(dir, "w"), turns = openSqliteTurns(dir, "w");
  const delivery = openSqliteDelivery(dir, "w"), reminders = openSqliteReminders(dir, "w");
  fake = new FakeProvider();
  const providers = createProviderRegistry(); providers.register(fake);
  const tools = createToolHandlers(memory, clock, (a, c, t, taint) => router.post(a, c, t, taint), undefined, reminders, undefined, undefined, undefined, undefined, undefined, (a, m, c) => router.stillWorking(a, m, c));
  // The install switch is on and no chat is set off: every chat is relaxed, except where the agent is "host".
  router = createRouter({ store, delivery, memory, sessions, providers, clock, toolsFor: (ctx) => tools(ctx), audit, turns, reminders, onError: () => {},
    relaxed: (cid, aid) => { seen.push([cid, aid]); return aid !== "host-agent"; } });
  closers = [memory, sessions, audit, turns, delivery, reminders];
});
afterEach(() => { for (const h of closers) h.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });

describe("D108 the router asks per agent", () => {
  it("passes the agent's id with the conversation, so the server can keep a host agent guarded", async () => {
    const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    store.append({ conversationId: a.dmId, senderId: "owner", senderName: "Owner", senderRole: "owner", text: "hello there" });
    router.onMessage(a.dmId, { senderId: "owner", senderRole: "owner", text: "hello there" });
    await router.idle();
    expect(fake.turns.at(-1)!.relaxed).toBe(true);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(([, aid]) => aid === a.id)).toBe(true);
  });
});

// QA: the relaxedFor line itself. Through the real server: the switch is on, and a host agent's turn still runs guarded
// while an ordinary agent's turn in the same state is relaxed.
describe("D108 a host agent is never relaxed (through the server)", () => {
  it("runs the host agent's turn guarded with the switch on, and an ordinary agent's relaxed", async () => {
    const { mkdirSync } = await import("node:fs");
    const { startServer } = await import("../../src/adapters/http/server.js");
    const { openFileCredentials } = await import("../../src/adapters/file-credentials.js");
    const { ownerSession } = await import("../../test-support/browser-auth.js");
    const d = mkdtempSync(join(tmpdir(), "d108hs-")), home = mkdtempSync(join(tmpdir(), "d108home-"));
    mkdirSync(join(home, "site"), { recursive: true });
    const normal = new FakeProvider("claude"), host = new FakeProvider("host");
    const providers = createProviderRegistry(); providers.register(normal); providers.register(host);
    openFileCredentials(d, "default").put("provider", "claude", "test-login-not-a-secret");
    const srv = await startServer({ port: 0, dataDir: d, testLogin: true, providers, hrProviderId: "claude", hostHome: home });
    try {
      const { cookie, csrf } = await ownerSession(srv.url, d, true);
      const call = (method: string, path: string, body?: unknown) => fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      expect((await call("PUT", "/api/safety/host-agents", { on: true })).status).toBe(200);
      expect((await call("PUT", "/api/safety/relaxed", { on: true })).status).toBe(200);
      const h = await (await call("POST", "/api/agents", { name: "Mac", providerId: "claude", host: { folder: "~/site" } })).json() as { id: string; dmId: string };
      const n = await (await call("POST", "/api/agents", { name: "Ada", providerId: "claude" })).json() as { id: string; dmId: string };
      for (const [a, text] of [[n, "ordinary words"], [h, "host words"]] as const) {
        expect((await call("POST", `/api/conversations/${a.dmId}/messages`, { text, clientMessageId: `m-${a.id}` })).status).toBe(201);
        await srv.idle();
      }
      expect(normal.turns.at(-1)?.relaxed).toBe(true);
      expect(host.turns.length).toBeGreaterThan(0);
      expect(host.turns.every((t) => t.relaxed !== true)).toBe(true);
    } finally { await srv.stop(); rmSync(d, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); }
  });
});
