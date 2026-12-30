// #1662 slice 3 [automapal-orcie-be]: the discuss / execute gate (docs/design/d1662-chat-channels.md §8, acceptance 6). A turn with a
// chat guest's line is tainted and never relaxed. In discuss (the default) it gets no connector or plugin tools, no use_approval and,
// for a host agent, no tool at all. In execute the guest line counts as a member trigger, and the turn stays tainted.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRouter, GUEST_TOOLS_OFF, GUEST_TOOLS_OFF_NOTE, type Router } from "../../src/domain/conversation-router.js";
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
import type { AuditLog, Store } from "../../src/ports.js";

let dir: string;
const clock = { now: () => new Date(Date.UTC(2026, 11, 29, 9)) };
let store: Store; let router: Router; let fake: FakeProvider; let host: FakeProvider; let audit: AuditLog; let closers: Array<{ close(): void }>;
let grants: Record<string, "discuss" | "execute">;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "orcie-1662gate-"));
  grants = {};
  store = openSqliteStore(dir, clock, "w");
  const memory = openSqliteMemory(dir, "w"), sessions = openSqliteSessions(dir, "w"), turns = openSqliteTurns(dir, "w");
  const delivery = openSqliteDelivery(dir, "w"), reminders = openSqliteReminders(dir, "w");
  audit = openSqliteAudit(dir, "w");
  fake = new FakeProvider(); host = new FakeProvider("host");
  const providers = createProviderRegistry(); providers.register(fake); providers.register(host);
  const tools = createToolHandlers(memory, clock, (a, c, t, taint) => router.post(a, c, t, taint), undefined, reminders, undefined, undefined, undefined, undefined, undefined, (a, m, c) => router.stillWorking(a, m, c));
  router = createRouter({ store, delivery, memory, sessions, providers, clock, toolsFor: (ctx) => tools(ctx), audit, turns, reminders, onError: () => {},
    relaxed: () => true, channelGrant: (_cid, bindingId) => grants[bindingId] });
  closers = [memory, sessions, audit as unknown as { close(): void }, turns, delivery, reminders];
});
afterEach(() => { for (const h of closers) h.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });

const guest = async (cid: string, agentId: string, bindingId: string, text: string) => {
  store.append({ conversationId: cid, senderId: "guest:teams:u1", senderName: "Pat (Teams)", senderRole: "guest", text, channel: { bindingId } });
  router.onMessage(cid, { senderId: "guest:teams:u1", senderRole: "guest", text, wakeOnly: agentId });
  await router.idle();
};
const refusals = () => audit.recent(100).filter((e) => e.kind === "tool.refused").map((e) => e.detail);

describe("#1662 §8 discuss (the default)", () => {
  it("a guest's turn is tainted, not relaxed, has the note, no connector tools and no use_approval", async () => {
    const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    fake.script([{ text: "ok", tools: [{ name: "use_approval", args: { id: "x" } }, { name: "remember", args: { text: "a note" } }] }]);
    await guest(a.dmId, a.id, "b1", "what is the price?");
    const t = fake.turns.at(-1)!;
    expect(t.relaxed).not.toBe(true);
    expect(t.prompt).toContain(GUEST_TOOLS_OFF_NOTE);
    expect(t.connectorTools ?? { tools: [] }).toMatchObject({ tools: [] });
    expect(t.toolResults[0]).toMatchObject({ name: "use_approval", ok: false, out: GUEST_TOOLS_OFF });
    expect(refusals()).toContain("use_approval: guest_discuss");
  });

  it("a host agent's every tool is off", async () => {
    const h = store.createAgent({ name: "Mac", providerId: "host", model: "m" });
    host.script([{ text: "ok", tools: [{ name: "Bash", args: { command: "ls" } }, { name: "remember", args: { text: "x" } }] }]);
    await guest(h.dmId, h.id, "b1", "list the files");
    const t = host.turns.at(-1)!;
    expect(t.toolResults.map((r) => [r.name, r.ok, r.out])).toEqual([["Bash", false, GUEST_TOOLS_OFF], ["remember", false, GUEST_TOOLS_OFF]]);
    expect(refusals().filter((x) => x?.endsWith("guest_discuss")).length).toBe(2);
  });

  it("a member's line in the same batch does not lift it", async () => {
    const h = store.createAgent({ name: "Mac", providerId: "host", model: "m" });
    grants = { b1: "discuss" };
    store.append({ conversationId: h.dmId, senderId: "owner", senderName: "Owner", senderRole: "owner", text: "please do it" });
    host.script([{ text: "ok", tools: [{ name: "Bash", args: { command: "ls" } }] }]);
    await guest(h.dmId, h.id, "b1", "list the files");
    expect(host.turns.at(-1)!.prompt).toContain(GUEST_TOOLS_OFF_NOTE);
    expect(host.turns.at(-1)!.toolResults[0]).toMatchObject({ ok: false, out: GUEST_TOOLS_OFF });
  });

  it("a member-only turn is unchanged", async () => {
    const h = store.createAgent({ name: "Mac", providerId: "host", model: "m" });
    store.append({ conversationId: h.dmId, senderId: "owner", senderName: "Owner", senderRole: "owner", text: "list the files" });
    host.script([{ text: "ok", tools: [{ name: "Bash", args: { command: "ls" } }] }]);
    router.onMessage(h.dmId, { senderId: "owner", senderRole: "owner", text: "list the files" });
    await router.idle();
    expect(host.turns.at(-1)!.prompt).not.toContain(GUEST_TOOLS_OFF_NOTE);
    expect(host.turns.at(-1)!.toolResults[0]?.out).not.toBe(GUEST_TOOLS_OFF);
    expect(refusals()).toEqual([]);
  });
});

describe("#1662 §8 execute", () => {
  it("lets a host agent's tools run, with no note, and keeps the turn tainted and not relaxed", async () => {
    const h = store.createAgent({ name: "Mac", providerId: "host", model: "m" });
    grants = { b1: "execute" };
    host.script([{ text: "ok", tools: [{ name: "Bash", args: { command: "ls" } }] }]);
    await guest(h.dmId, h.id, "b1", "list the files");
    const t = host.turns.at(-1)!;
    expect(t.prompt).not.toContain(GUEST_TOOLS_OFF_NOTE);
    expect(t.toolResults[0]?.out).not.toBe(GUEST_TOOLS_OFF);
    expect(t.relaxed).not.toBe(true);
    expect(refusals().filter((x) => x?.endsWith("guest_discuss"))).toEqual([]);
    const reply = store.messages(h.dmId, {})!.filter((m) => m.senderRole === "agent").at(-1)!;
    expect(reply.tainted).toBe(true);
  });

  it("one guest line from a discuss binding keeps the whole turn in discuss", async () => {
    const h = store.createAgent({ name: "Mac", providerId: "host", model: "m" });
    grants = { b1: "execute", b2: "discuss" };
    store.append({ conversationId: h.dmId, senderId: "guest:teams:u2", senderName: "Sam (Teams)", senderRole: "guest", text: "and me", channel: { bindingId: "b2" } });
    host.script([{ text: "ok", tools: [{ name: "Bash", args: { command: "ls" } }] }]);
    await guest(h.dmId, h.id, "b1", "list the files");
    expect(host.turns.at(-1)!.toolResults[0]).toMatchObject({ ok: false, out: GUEST_TOOLS_OFF });
  });
});
