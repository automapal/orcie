// D130: after browser help, the owner's release starts a turn when the turn that asked has ended. Author: automapal-backend-dev-2.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrowserHelp, createHelpResume } from "../../src/domain/browser-state.js";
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

describe("D130 the tracker", () => {
  const mk = () => { const calls: Array<[string, string, string, boolean]> = []; const t = createHelpResume({ resume: (a, c, x, tn) => calls.push([a, c, x, tn]) }); return { t, calls }; };

  it("the turn ended: the owner's release resumes with the request in the line and the owner's note", () => {
    const { t, calls } = mk();
    t.opened("a1", { conversationId: "c1", why: "2-step code", tainted: false });
    t.ownerReleased("a1", "done");
    expect(calls).toEqual([["a1", "c1", "The owner handed your browser back; carry on with: 2-step code\nTheir note: done", false]]);
  });
  it("a tainted request has no reason in the line and keeps its taint", () => {
    const { t, calls } = mk();
    t.opened("a1", { conversationId: "c1", tainted: true });
    t.ownerReleased("a1");
    expect(calls).toEqual([["a1", "c1", "The owner handed your browser back; carry on with what you were doing", true]]);
  });
  it("a wait in flight gets the note itself: no line, no wake", () => {
    const { t, calls } = mk();
    t.opened("a1", { conversationId: "c1", why: "x", tainted: false });
    t.waitStart("a1"); t.ownerReleased("a1", "n"); t.waitEnd("a1");
    expect(calls).toEqual([]);
  });
  it("only once: a second release, or none open, does nothing", () => {
    const { t, calls } = mk();
    t.ownerReleased("a1");
    t.opened("a1", { conversationId: "c1", why: "x", tainted: false });
    t.ownerReleased("a1"); t.ownerReleased("a1");
    expect(calls).toHaveLength(1);
  });
  it("the sidecar clearing help by itself drops the entry: no wake, now or later", () => {
    const { t, calls } = mk();
    t.opened("a1", { conversationId: "c1", why: "x", tainted: false });
    t.clearedBySidecar("a1"); t.ownerReleased("a1");
    expect(calls).toEqual([]);
  });
  it("a poll seeing help clear during the owner's own release is not the sidecar's", () => {
    const { t, calls } = mk();
    t.opened("a1", { conversationId: "c1", why: "x", tainted: false });
    t.releasing("a1", true); t.clearedBySidecar("a1"); t.releasing("a1", false); t.ownerReleased("a1");
    expect(calls).toHaveLength(1);
  });
  it("createBrowserHelp records the request on the first call, with taint, and counts its waits", async () => {
    const { t, calls } = mk();
    let held: (() => void) | undefined;
    const help = createBrowserHelp({
      hasBrowser: () => true, agentName: () => "Ada", agentTainted: () => false, today: () => "2026-12-16", tellOwner: () => undefined, audit: () => undefined, noteState: () => undefined, track: t,
      control: async (_a, c) => c["cmd"] === "state" ? { running: true, control: { holder: "agent", since: 1, pending: false } } as never
        : c["cmd"] === "wait" ? await new Promise((r) => { held = () => r({ control: { holder: "agent", pending: false } }); }) : { ok: true } as never,
    });
    const p = help({ agentId: "a1", conversationId: "c1", tainted: true } as never, "my secret reason");
    await new Promise((r) => setTimeout(r, 20));
    t.ownerReleased("a1"); // mid-wait
    expect(calls).toEqual([]);
    held?.(); await p;
    t.opened("a1", { conversationId: "c1", tainted: true }); t.ownerReleased("a1");
    expect(calls[0]![2]).not.toContain("my secret reason");
  });
});

// #955 [automapal-orcie-fe-4]: the owner's Dismiss. The agent is told the owner declined, never that the work is done.
describe("#955 the owner declines", () => {
  const mk = () => { const calls: Array<[string, string, string, boolean]> = []; const t = createHelpResume({ resume: (a, c, x, tn) => calls.push([a, c, x, tn]) }); return { t, calls }; };

  it("the turn ended: the agent is woken with the decline line, the request named, its taint kept; once only", () => {
    const { t, calls } = mk();
    t.opened("a1", { conversationId: "c1", why: "2-step code", tainted: false });
    t.declining("a1"); t.ownerDeclined("a1", true);
    expect(calls).toEqual([["a1", "c1", "The owner declined your request for help in your browser with: 2-step code. They did not do it. Don't ask again for this; carry on without it, or tell them what you couldn't finish.", false]]);
    expect(calls[0]![2]).not.toMatch(/handed|done|carry on with:/);
    t.ownerDeclined("a1", true); t.ownerReleased("a1");
    expect(calls).toHaveLength(1);
    expect(t.takeDeclined("a1")).toBe(false); // no mark left for a later wait
  });
  it("a tainted request has no reason in the line", () => {
    const { t, calls } = mk();
    t.opened("a1", { conversationId: "c1", tainted: true });
    t.declining("a1"); t.ownerDeclined("a1", true);
    expect(calls).toEqual([["a1", "c1", "The owner declined your request for help in your browser. They did not do it. Don't ask again for this; carry on without it, or tell them what you couldn't finish.", true]]);
  });
  it("a wait in flight reads the decline once, and nobody is woken (not even by a later release)", () => {
    const { t, calls } = mk();
    t.opened("a1", { conversationId: "c1", why: "x", tainted: false });
    t.waitStart("a1"); t.declining("a1"); t.ownerDeclined("a1", true); t.waitEnd("a1");
    expect(t.takeDeclined("a1")).toBe(true);
    expect(t.takeDeclined("a1")).toBe(false);
    t.ownerReleased("a1");
    expect(calls).toEqual([]);
  });
  it("the sidecar didn't answer: no wake, no mark, the request stays open", () => {
    const { t, calls } = mk();
    t.opened("a1", { conversationId: "c1", why: "x", tainted: false });
    t.waitStart("a1"); t.declining("a1"); t.ownerDeclined("a1", false); t.waitEnd("a1");
    expect(t.takeDeclined("a1")).toBe(false);
    expect(calls).toEqual([]);
    t.ownerReleased("a1");
    expect(calls).toHaveLength(1);
  });
  it("a new request clears an old mark", () => {
    const { t } = mk();
    t.waitStart("a1"); t.declining("a1"); t.ownerDeclined("a1", true); t.waitEnd("a1");
    t.opened("a1", { conversationId: "c1", tainted: false });
    expect(t.takeDeclined("a1")).toBe(false);
  });
  it("createBrowserHelp: the wait the Dismiss wakes returns the decline, not the hand-back", async () => {
    const { t, calls } = mk();
    let held: (() => void) | undefined;
    const help = createBrowserHelp({
      hasBrowser: () => true, agentName: () => "Ada", agentTainted: () => false, today: () => "2026-12-16", tellOwner: () => undefined, audit: () => undefined, noteState: () => undefined, track: t,
      control: async (_a, c) => c["cmd"] === "state" ? { running: true, control: { holder: "agent", since: 1, pending: false } } as never
        : c["cmd"] === "wait" ? await new Promise((r) => { held = () => r({ holder: "agent", pending: false }); }) : { ok: true } as never,
    });
    const p = help({ agentId: "a1", conversationId: "c1" } as never, "sign in");
    await new Promise((r) => setTimeout(r, 20));
    t.declining("a1"); t.ownerDeclined("a1", true); held?.();
    const out = await p;
    expect(out).toBe("The owner declined your request for help in your browser. They did not do it. Don't ask again for this; carry on without it, or tell them what you couldn't finish.");
    expect(calls).toEqual([]);
  });
});

describe("D130 the router", () => {
  let dir: string; let store: Store; let router: Router; let fake: FakeProvider; let closers: Array<{ close(): void }>; let mkRouter: (extra: Record<string, unknown>) => Router; let delivery: ReturnType<typeof openSqliteDelivery>;
  const clock = { now: () => new Date(Date.UTC(2026, 11, 16, 9, 0, 0)) };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "orcie-d130-")); store = openSqliteStore(dir, clock, "w");
    const memory = openSqliteMemory(dir, "w"), sessions = openSqliteSessions(dir, "w"), audit = openSqliteAudit(dir, "w"), turns = openSqliteTurns(dir, "w"); delivery = openSqliteDelivery(dir, "w");
    fake = new FakeProvider(); const providers = createProviderRegistry(); providers.register(fake);
    const tools = createToolHandlers(memory, clock, (a, c, t, taint) => router.post(a, c, t, taint));
    router = createRouter({ store, delivery, memory, sessions, providers, clock, toolsFor: (ctx) => tools(ctx), audit, turns, onError: () => {} });
    mkRouter = (extra) => createRouter({ store, delivery, memory, sessions, providers, clock, toolsFor: (ctx) => tools(ctx), audit, turns, ...extra, onError: () => {} });
    closers = [memory, sessions, audit, turns, delivery];
  });
  afterEach(() => { for (const h of closers) h.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });

  for (const tainted of [false, true]) {
    it(`resumeWith ${tainted ? "tainted" : "untainted"}: the line is posted, the agent runs, and its reply is ${tainted ? "tainted" : "not tainted"}`, async () => {
      const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
      fake.script([{ text: "carrying on", tools: [] }]);
      router.resumeWith(a.id, a.dmId, "The owner handed your browser back; carry on with what you were doing", tainted);
      await router.idle();
      const ms = store.messages(a.dmId, {})!;
      expect(ms.some((m) => m.senderRole === "system" && m.text.startsWith("The owner handed your browser back"))).toBe(true);
      expect(fake.turns.at(-1)!.prompt).toContain("The owner handed your browser back");
      expect(ms.find((m) => m.text === "carrying on")?.tainted === true).toBe(tainted);
    });
  }
  it("the agent reads the line: it is among its unseen messages, with the turn's input holding it", async () => {
    const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    router.resumeWith(a.id, a.dmId, "The owner handed your browser back; carry on with what you were doing", true);
    expect(delivery.unseen(a.id, a.dmId, 10).map((m) => [m.text.slice(0, 20), m.tainted])).toEqual([["The owner handed you", true]]);
    expect(delivery.unseenTail!(a.id, a.dmId, 10).messages).toHaveLength(1);
    await router.idle();
    expect(fake.turns.at(-1)!.prompt).toContain("carry on with what you were doing");
  });
  it("a paused Orcie writes no line and wakes nobody", async () => {
    const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    const paused = mkRouter({ control: { paused: () => true } });
    paused.resumeWith(a.id, a.dmId, "x", false);
    await router.idle();
    expect(fake.turns).toHaveLength(0);
    expect(store.messages(a.dmId, {})!.some((m) => m.senderRole === "system")).toBe(false);
  });
  it("an agent that is not in the conversation is not woken", async () => {
    const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    const b = store.createAgent({ name: "Bo", providerId: "fake", model: "m" });
    router.resumeWith(a.id, b.dmId, "x", false);
    await router.idle();
    expect(fake.turns).toHaveLength(0);
    expect(store.messages(b.dmId, {})!.some((m) => m.senderRole === "system" && m.text === "x")).toBe(false);
  });
});
