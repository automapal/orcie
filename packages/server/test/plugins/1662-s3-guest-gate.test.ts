// #1662 slice 3 §8 (acceptance 6): a turn with a chat guest's line is a guest turn. In discuss (the default, and any binding not set
// to execute by an owner) it is tainted, gets no connector or plugin tools and no use_approval, and its prompt says tools are off;
// in execute a plugin tool runs, with the guest's binding asked about as a person of its own.
// Author: [automapal-orcie-be].
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRouter, GUEST_TOOLS_OFF, GUEST_TOOLS_OFF_NOTE, type Router, type RouterConnectors } from "../../src/domain/conversation-router.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { createToolHandlers } from "../../src/domain/agent-tools.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { openSqliteMemory } from "../../src/adapters/sqlite-memory.js";
import { openSqliteSessions } from "../../src/adapters/sqlite-sessions.js";
import { openSqliteAudit } from "../../src/adapters/sqlite-audit.js";
import { openSqliteDelivery } from "../../src/adapters/sqlite-delivery.js";
import { openSqliteTurns } from "../../src/adapters/sqlite-turns.js";

let dir: string; let n = 0;
const clock = { now: () => new Date(Date.UTC(2026, 11, 29, 9, 0, n++)) };

function world() {
  const store = openSqliteStore(dir, clock, "w"), memory = openSqliteMemory(dir, "w"), sessions = openSqliteSessions(dir, "w");
  const delivery = openSqliteDelivery(dir, "w"), audit = openSqliteAudit(dir, "w"), turns = openSqliteTurns(dir, "w");
  const claude = new FakeProvider("claude");
  const providers = createProviderRegistry(); providers.register(claude);
  const asked: string[][] = [], called: string[] = [];
  const grants = new Map<string, "discuss" | "execute">();
  // "notes" is a plugin (its tools may run in a tainted turn, §10.2 with the guest as a member); "mail" is an owner's connector
  // (never in a tainted turn, so not even in execute).
  const connectors: RouterConnectors = {
    offered: () => [{ server: "notes", tools: [{ name: "write", inputSchema: { type: "object" } }] }, { server: "mail", tools: [{ name: "send", inputSchema: { type: "object" } }] }],
    ticked: () => true,
    isPlugin: (s) => s === "notes",
    plugin: (_a, s, tool, _args, turn) => { if (s !== "notes") return undefined; asked.push([...turn.senders].sort()); called.push(tool); return Promise.resolve("done"); },
    allowed: () => undefined,
    call: async (_a, _s, tool) => { called.push(tool); return "done"; },
  };
  let router!: Router;
  const tools = createToolHandlers(memory, clock, (a, c, t, taint) => router.post(a, c, t, taint));
  router = createRouter({ store, delivery, memory, sessions, providers, clock, toolsFor: (ctx) => tools(ctx), audit, turns, connectors,
    channelGrant: (_c, b) => grants.get(b), onError: () => {} });
  const close = () => { for (const h of [memory, sessions, delivery, audit, turns] as Array<{ close(): void }>) h.close(); store.close(); };
  return { store, router, claude, audit, asked, called, grants, close };
}
let w: ReturnType<typeof world>;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-1662g-")); n = 0; w = world(); });
afterEach(() => { w.close(); rmSync(dir, { recursive: true, force: true }); });

function room() {
  const ada = w.store.createAgent({ name: "Ada", providerId: "claude", model: "m" });
  const r = w.store.createRoom({ title: "Support", agentIds: [ada.id] });
  if (r === "no-agent") throw new Error("no room");
  return { ada, roomId: r.id };
}
/** A chat guest's "@Ada write it" through binding `b`, after which Ada calls `tool`; the turn and that tool's result. */
async function guestAsks(roomId: string, adaId: string, b: string, tool: string) {
  w.claude.script([{ text: "ok", tools: [{ name: tool, args: {} }] }]);
  w.store.append({ conversationId: roomId, senderId: `channel:${b}:u1`, senderName: "Sam", senderRole: "guest", text: "@Ada write it", tainted: true, channel: { bindingId: b } });
  w.router.onMessage(roomId, { senderId: `channel:${b}:u1`, senderRole: "guest", text: "@Ada write it", wakeOnly: adaId });
  await w.router.idle();
  const t = w.claude.turns.filter((x) => x.agentId === adaId).at(-1)!;
  expect(t.prompt).toContain("@Ada write it");
  return { t, r: t.toolResults.find((x) => x.name === tool)! };
}
const refusals = () => w.audit.recent(50).filter((e) => (e.detail ?? "").includes("guest_discuss"));

describe("#1662 §8: the discuss/execute gate", () => {
  it("discuss (no grant read): no plugin tool, the prompt says tools are off, the refusal is audited", async () => {
    const { ada, roomId } = room();
    const { t, r } = await guestAsks(roomId, ada.id, "b1", "mcp__notes__write");
    expect(t.prompt).toContain(GUEST_TOOLS_OFF_NOTE);
    expect(r.ok).toBe(false);
    expect(r.out).toContain(GUEST_TOOLS_OFF);
    expect(w.called).toEqual([]);
    expect(refusals().length).toBe(1);
  });

  it("discuss refuses use_approval", async () => {
    const { ada, roomId } = room();
    w.grants.set("b1", "discuss");
    const { r } = await guestAsks(roomId, ada.id, "b1", "use_approval");
    expect(r.ok).toBe(false);
    expect(r.out).toContain(GUEST_TOOLS_OFF);
  });

  it("execute: the plugin tool runs, the guest's binding is asked about, and the prompt carries no tools-off note", async () => {
    const { ada, roomId } = room();
    w.grants.set("b1", "execute");
    const { t, r } = await guestAsks(roomId, ada.id, "b1", "mcp__notes__write");
    expect(t.prompt).not.toContain(GUEST_TOOLS_OFF_NOTE);
    expect(r.ok).toBe(true);
    expect(w.called).toEqual(["write"]);
    expect(w.asked).toEqual([["guest:channel:b1"]]);
    expect(refusals()).toEqual([]);
  });

  it("execute: an owner's connector stays refused, since the turn is still tainted", async () => {
    const { ada, roomId } = room();
    w.grants.set("b1", "execute");
    const { r } = await guestAsks(roomId, ada.id, "b1", "mcp__mail__send");
    expect(w.store.messages(roomId, {})!.filter((m) => m.senderRole === "agent").at(-1)!.tainted).toBe(true);
    expect(r.ok).toBe(false);
    expect(r.out).toContain("untrusted input");
    expect(w.called).toEqual([]);
  });

  it("discuss: an owner's connector is refused as guest_discuss too", async () => {
    const { ada, roomId } = room();
    const { r } = await guestAsks(roomId, ada.id, "b1", "mcp__mail__send");
    expect(r.out).toContain(GUEST_TOOLS_OFF);
    expect(w.audit.recent(50).map((e) => e.detail)).toContain("mail.send: refused guest_discuss");
  });

  it("a binding moved back to discuss is read again at the next turn", async () => {
    const { ada, roomId } = room();
    w.grants.set("b1", "execute");
    expect((await guestAsks(roomId, ada.id, "b1", "mcp__notes__write")).r.ok).toBe(true);
    w.grants.set("b1", "discuss");
    expect((await guestAsks(roomId, ada.id, "b1", "mcp__notes__write")).r.ok).toBe(false);
    expect(w.called).toEqual(["write"]);
  });
});
