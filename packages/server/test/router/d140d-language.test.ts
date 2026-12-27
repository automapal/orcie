// D140d: an agent is asked, in the turn's prompt, to answer in the language of the person who wrote last. Author: automapal-backend-dev-2.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../src/domain/conversation-router.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { createToolHandlers } from "../../src/domain/agent-tools.js";
import { languageNote } from "../../src/domain/turns.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { openSqliteMemory } from "../../src/adapters/sqlite-memory.js";
import { openSqliteSessions } from "../../src/adapters/sqlite-sessions.js";
import { openSqliteAudit } from "../../src/adapters/sqlite-audit.js";
import { openSqliteDelivery } from "../../src/adapters/sqlite-delivery.js";
import { openSqliteTurns } from "../../src/adapters/sqlite-turns.js";
import type { Store } from "../../src/ports.js";

let dir: string; const clock = { now: () => new Date(Date.UTC(2026, 11, 13, 9, 0, 0)) };
let store: Store; let router: Router; let fake: FakeProvider; let closers: Array<{ close(): void }>;
const locales = new Map<string, string>();

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "orcie-d140d-")); locales.clear();
  store = openSqliteStore(dir, clock, "w");
  const memory = openSqliteMemory(dir, "w"), sessions = openSqliteSessions(dir, "w"), audit = openSqliteAudit(dir, "w"), turns = openSqliteTurns(dir, "w"), delivery = openSqliteDelivery(dir, "w");
  fake = new FakeProvider();
  const providers = createProviderRegistry(); providers.register(fake);
  const tools = createToolHandlers(memory, clock, (a, c, t, taint) => router.post(a, c, t, taint));
  router = createRouter({ store, delivery, memory, sessions, providers, clock, toolsFor: (ctx) => tools(ctx), audit, turns, onError: () => {}, personLocale: (id) => locales.get(id) });
  closers = [memory, sessions, audit, turns, delivery];
});
afterEach(() => { for (const h of closers) h.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });

async function say(dmId: string, senderId: string, text: string) {
  store.append({ conversationId: dmId, senderId, senderName: senderId, senderRole: "owner", text });
  router.onMessage(dmId, { senderId, senderRole: "owner", text });
  await router.idle();
}
const NOTE = /Simplified Chinese/;

describe("D140d agents answer in the person's language", () => {
  it("languageNote asks for Chinese only for zh-CN; English, another value and no choice add nothing", () => {
    expect(languageNote("zh-CN")).toMatch(NOTE);
    expect(languageNote("en")).toBe(""); expect(languageNote(undefined)).toBe(""); expect(languageNote("fr")).toBe("");
  });
  it("a zh-CN person's turn carries the request, before the new messages", async () => {
    const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    locales.set("owner", "zh-CN");
    await say(a.dmId, "owner", "你好");
    const p = fake.turns.at(-1)!.prompt;
    expect(p).toMatch(NOTE);
    expect(p.indexOf("Simplified Chinese")).toBeLessThan(p.indexOf("New messages:"));
  });
  it("an English person, or one with no saved language, gets the turn exactly as before", async () => {
    const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    await say(a.dmId, "owner", "hello");
    expect(fake.turns.at(-1)!.prompt).not.toMatch(NOTE);
    locales.set("owner", "en");
    await say(a.dmId, "owner", "again");
    expect(fake.turns.at(-1)!.prompt).not.toMatch(NOTE);
  });
  it("follows the person who wrote last: each turn takes its own writer's language", async () => {
    const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    locales.set("owner", "zh-CN");
    await say(a.dmId, "owner", "你好");
    expect(fake.turns.at(-1)!.prompt).toMatch(NOTE);
    locales.set("owner", "en");
    await say(a.dmId, "owner", "now in English");
    expect(fake.turns.at(-1)!.prompt).not.toMatch(NOTE);
  });
  it("in a batch from two people, the one who wrote last decides", async () => {
    const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    locales.set("owner", "zh-CN"); locales.set("p-co", "en");
    for (const [id, text] of [["owner", "你好"], ["p-co", "hello"]] as const) store.append({ conversationId: a.dmId, senderId: id, senderName: id, senderRole: "owner", text });
    router.onMessage(a.dmId, { senderId: "p-co", senderRole: "owner", text: "hello" });
    await router.idle();
    const first = fake.turns.at(-1)!.prompt;
    expect(first).toContain("你好"); // both messages were in the one batch
    expect(first).not.toMatch(NOTE);
    for (const [id, text] of [["p-co", "hi again"], ["owner", "再见"]] as const) store.append({ conversationId: a.dmId, senderId: id, senderName: id, senderRole: "owner", text });
    router.onMessage(a.dmId, { senderId: "owner", senderRole: "owner", text: "再见" });
    await router.idle();
    expect(fake.turns.at(-1)!.prompt).toMatch(NOTE);
  });
  it("an agent's line after the person's does not decide: the person's language still counts", async () => {
    const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    const b = store.createAgent({ name: "Bo", providerId: "fake", model: "m" });
    locales.set("owner", "zh-CN");
    store.append({ conversationId: a.dmId, senderId: "owner", senderName: "owner", senderRole: "owner", text: "你好" });
    store.append({ conversationId: a.dmId, senderId: b.id, senderName: "Bo", senderRole: "agent", text: "fyi from Bo" });
    router.onMessage(a.dmId, { senderId: "owner", senderRole: "owner", text: "你好" });
    await router.idle();
    const p = fake.turns.at(-1)!.prompt;
    expect(p).toContain("fyi from Bo"); // the agent's line was in the same batch
    expect(p).toMatch(NOTE);
  });
  it("the request is not in the system frame, so a language change never ends a session", async () => {
    const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    locales.set("owner", "zh-CN");
    await say(a.dmId, "owner", "你好");
    expect(fake.turns.at(-1)!.system ?? "").not.toMatch(NOTE);
  });
});

// The real server hands the router each person's saved language (people.locale); the router test above fakes it, so the wiring is pinned by reading server.ts.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
describe("server.ts wiring", () => {
  it("gives the router a personLocale that reads the person's saved locale", () => {
    const src = readFileSync(fileURLToPath(new URL("../../src/adapters/http/server.ts", import.meta.url)), "utf8");
    expect(src).toMatch(/personLocale: \(pid\) => people\.get\(pid\)\?\.locale/);
  });
});
