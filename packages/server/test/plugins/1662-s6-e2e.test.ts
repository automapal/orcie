// #1662 slice 6 [automapal-orcie-fe-2]: the §0 loop end to end with a fake vendor (docs/design/d1662-chat-channels.md §0, §7, §8, §9).
// A real `definePlugin` plugin runs in-process behind the real plugin host; the store, router, channel store and channel replies are
// the real ones. The fake vendor is a map of groups to the messages the plugin wrote there.
//
// What runs today (on PR 1741): the reply reaches the group, revoke takes effect in under 5 s, and discuss refuses a plugin write tool
// while execute runs it. The guest line is seeded the way `channel.deliver` will post it; the cases that need the deliver handler and
// the pairing route are `test.todo` until #1662 slice 2 / PR 1732 lands.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, test } from "vitest";
import { definePlugin, type ChannelReply, type PluginEndpoint } from "@orcie/plugin-sdk";
import { createRouter, GUEST_TOOLS_OFF, type Router, type RouterConnectors } from "../../src/domain/conversation-router.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { createToolHandlers } from "../../src/domain/agent-tools.js";
import { createNotifier } from "../../src/domain/notifications.js";
import { createPluginHost, type InstalledPlugin } from "../../src/domain/plugin-host.js";
import { createChannelReplies, type ChannelReplies } from "../../src/domain/channel-replies.js";
import type { McpToolWho } from "@orcie/contract";
import { whoAllows } from "../../src/domain/mcp-permissions.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { openSqliteMemory } from "../../src/adapters/sqlite-memory.js";
import { openSqliteSessions } from "../../src/adapters/sqlite-sessions.js";
import { openSqliteAudit } from "../../src/adapters/sqlite-audit.js";
import { openSqliteDelivery } from "../../src/adapters/sqlite-delivery.js";
import { openSqliteTurns } from "../../src/adapters/sqlite-turns.js";
import { openSqlitePlugins } from "../../src/adapters/sqlite-plugins.js";
import { openSqliteChannels } from "../../src/adapters/sqlite-channels.js";
import { openSqliteNotificationPrefs } from "../../src/adapters/sqlite-notification-prefs.js";
import type { ChannelGrant, PluginProcess } from "../../src/ports.js";

const PID = "acme-chat";
const TODO = "#1662 slice 2 / PR 1732";
let dir = "";
let n = 0;
const clock = { now: () => new Date(Date.UTC(2026, 11, 29, 9, 0, n++)) };

/** The fake vendor: what the plugin wrote to each group, a repeat key written once (the vendor side of §5's `key`). */
class FakeVendor {
  readonly groups = new Map<string, Array<{ id: string; text: string; replyTo: string; key: string }>>();
  private next = 1;
  post(group: string, text: string, replyTo: string, key: string) {
    const g = this.groups.get(group) ?? [];
    if (g.some((m) => m.key === key)) return;
    g.push({ id: `v-${100 + this.next++}`, text, replyTo, key });
    this.groups.set(group, g);
  }
  in(group: string) { return this.groups.get(group) ?? []; }
}

/** A generic chat plugin, as a vendor's would be: replies go to the vendor, `save_note` is a write tool. */
function chatPlugin(vendor: FakeVendor) {
  const seen = { replies: [] as ChannelReply[], unbound: [] as string[], notes: [] as unknown[] };
  let gate: Promise<void> | undefined;
  let open = () => {};
  const plugin = definePlugin({
    tools: {
      save_note: {
        label: "write", description: "Saves a note", inputSchema: { type: "object" },
        run: async (input) => { seen.notes.push(input); return { text: "saved" }; },
      },
    },
    channels: {
      groups: {
        onReply: async (msg) => {
          if (gate !== undefined && msg.group === "G2") await gate;
          seen.replies.push(msg);
          vendor.post(msg.group, msg.text, msg.replyTo, msg.key);
        },
        onUnbound: async (b) => { seen.unbound.push(b.bindingRef); },
      },
    },
  });
  /** Holds G2's replies in the plugin until the returned release is called. */
  const hold = () => { gate = new Promise((ok) => { open = ok; }); return () => { gate = undefined; open(); }; };
  return { plugin, seen, hold };
}

/** The container stand-in: the SDK plugin's endpoint behind the host's line protocol. */
function inProcess(plugin: ReturnType<typeof chatPlugin>["plugin"]): PluginProcess {
  let out: (c: string) => void = () => {};
  let exit: (c: number | null) => void = () => {};
  let end: PluginEndpoint | undefined;
  return {
    write(line: string) {
      end ??= plugin.connect({ send: (m) => { queueMicrotask(() => out(`${JSON.stringify(m)}\n`)); } });
      const msg: unknown = JSON.parse(line);
      queueMicrotask(() => end!.receive(msg));
    },
    onStdout(cb) { out = cb; },
    onStderr() {},
    onExit(cb) { exit = cb; },
    kill() { exit(null); },
  } as PluginProcess;
}

const until = async (ok: () => boolean, ms = 4000) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
};

function world() {
  const store = openSqliteStore(dir, clock, "w"), memory = openSqliteMemory(dir, "w"), sessions = openSqliteSessions(dir, "w");
  const delivery = openSqliteDelivery(dir, "w"), audit = openSqliteAudit(dir, "w"), turns = openSqliteTurns(dir, "w");
  const channels = openSqliteChannels(dir, "w");
  const prefs = openSqliteNotificationPrefs(dir, "w");
  const claude = new FakeProvider("claude");
  const providers = createProviderRegistry(); providers.register(claude);
  const vendor = new FakeVendor();
  const chat = chatPlugin(vendor);
  const host = createPluginHost({
    notifier: createNotifier({ prefs, audit, now: clock.now }), prefs, store: openSqlitePlugins(dir, "w"), audit, now: clock.now,
    serverKey: { load: () => Buffer.alloc(32, 7) }, processes: () => inProcess(chat.plugin),
  });
  const installed: InstalledPlugin = {
    pluginId: PID, packageDir: `/srv/plugins/${PID}`, entry: "index.js", name: "Acme Chat",
    grants: { ports: { hooks: [{ path: "events" }], channels: [{ id: "groups", label: "Chat groups", hook: "events" }] }, net: [], secrets: [], people: [] },
    tools: [{ name: "save_note", label: "write", description: "Saves a note", inputSchema: { type: "object" } }],
  };
  // The owner's tick on save_note: who may trigger it (§10.2 defaults a write tool to owners).
  const who: { save_note: McpToolWho } = { save_note: "owners" };
  const toolCalls: string[] = [];
  // connectors.plugin as the server wires it (server.ts pluginToolCall): who, then taint, then the real plugin host.
  const connectors: RouterConnectors = {
    offered: () => [{ server: PID, tools: [{ name: "save_note", inputSchema: { type: "object" } }] }],
    ticked: () => true,
    isPlugin: (s) => s === PID,
    allowed: () => undefined,
    call: async () => { throw new Error("not a connector"); },
    plugin: (agentId, server, tool, args, t) => {
      if (server !== PID) return undefined;
      return (async () => {
        if (!t.senders.every(() => whoAllows(who[tool as "save_note"], { owner: false }))) throw new Error("not allowed for member");
        t.taint();
        toolCalls.push(tool);
        const o = await host.callTool(PID, tool, (args ?? {}) as Record<string, unknown>, { agentId, conversationId: t.conversationId, ...(t.threadSeq !== undefined ? { threadSeq: t.threadSeq } : {}) }) as { text?: string; error?: { code: string } };
        if (typeof o.text !== "string") throw new Error(o.error?.code ?? "error");
        return o.text;
      })();
    },
  };
  let router!: Router;
  const tools = createToolHandlers(memory, clock, (a, c, t, taint) => router.post(a, c, t, taint));
  router = createRouter({ store, delivery, memory, sessions, providers, clock, toolsFor: (ctx) => tools(ctx), audit, turns, connectors,
    channelGrant: (_c, b) => channels.get(PID, b)?.grant, onError: () => {} });
  const replies: ChannelReplies = createChannelReplies({
    channels, host, audit, now: () => clock.now().getTime(), redact: (s) => s, mark: () => {},
  });
  // The server's message hook: an agent's post goes to the replies, in the thread of the line it answers. The router posts the answer
  // to a top-level guest line top-level too (no parentSeq), so here the first answer after a guest wake is taken as in that guest
  // line's thread. Slice 2's deliver handler decides how the real hook maps it; this stands in for it until PR 1732.
  const woke = new Map<string, number>();
  const off = store.onEvent((_id, json) => {
    const e = JSON.parse(json) as { type?: string; message?: { conversationId: string; seq: number; senderId: string; senderRole: string; text: string; parentSeq?: number } };
    const m = e.type === "message" ? e.message : undefined;
    if (m?.senderRole !== "agent") return;
    const threadSeq = m.parentSeq ?? woke.get(m.conversationId) ?? m.seq;
    woke.delete(m.conversationId);
    queueMicrotask(() => replies.agentPosted({ conversationId: m.conversationId, seq: m.seq, threadSeq, agentId: m.senderId, text: m.text }));
  });
  const close = () => { off(); for (const h of [memory, sessions, delivery, audit, turns, prefs] as unknown as Array<{ close(): void }>) h.close?.(); store.close(); };
  return { store, router, claude, audit, channels, host, installed, replies, vendor, chat, who, toolCalls, woke, close };
}

let w: ReturnType<typeof world>;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-1662e2e-")); n = 0; w = world(); });
afterEach(() => { w.close(); rmSync(dir, { recursive: true, force: true }); });

/** A room with Ada, the plugin running, and a binding per group (what pairing makes, §3.2). */
async function setup(bindings: Array<{ id: string; group: string; grant?: ChannelGrant }>) {
  const ada = w.store.createAgent({ name: "Ada", providerId: "claude", model: "m" });
  const r = w.store.createRoom({ title: "Support", agentIds: [ada.id] });
  if (r === "no-agent") throw new Error("no room");
  for (const b of bindings) {
    expect(w.channels.create({
      bindingId: b.id, pluginId: PID, channelId: "groups", tenant: "T1", group: b.group, groupLabel: `Group ${b.group}`, conversationId: r.id,
      agentId: ada.id, grant: b.grant ?? "discuss", senders: "all", state: "on", createdBy: "owner", createdAt: clock.now().getTime(), hasHookKey: false,
    })).toBe("ok");
  }
  w.host.add(w.installed);
  await until(() => w.host.bindingScope(PID) === undefined && w.host.status?.(PID) !== "starting");
  return { ada, roomId: r.id };
}

/** What `channel.deliver` does for a new top-level vendor message (§6.2): a guest line, its route, and a wake for the bound agent. */
async function guest(roomId: string, agentId: string, bindingId: string, group: string, vendorMsg: string, text: string): Promise<number> {
  const r = w.store.append({ conversationId: roomId, senderId: `channel:${bindingId}:u1`, senderName: "Sam", senderRole: "guest", text, tainted: true, channel: { bindingId } });
  if (r.status !== "created") throw new Error(r.status);
  const seq = r.message.seq;
  w.channels.addRoute(bindingId, seq, group, vendorMsg, vendorMsg);
  w.woke.set(roomId, seq);
  w.router.onMessage(roomId, { senderId: `channel:${bindingId}:u1`, senderRole: "guest", text, parentSeq: seq, wakeOnly: agentId });
  await w.router.idle();
  return seq;
}
const agentLines = (roomId: string) => w.store.messages(roomId, {})!.filter((m) => m.senderRole === "agent");
const replyAudit = () => w.audit.recent(200).filter((e) => e.kind === "channel.reply").map((e) => e.detail ?? "");

describe("#1662 §0 loop with a fake vendor", () => {
  it("the agent's reply reaches the same group, as a reply to the guest's vendor message", async () => {
    const { ada, roomId } = await setup([{ id: "b1", group: "G1" }, { id: "b2", group: "G2" }]);
    w.claude.script([{ text: "The price is 40 euros." }]);
    const seq = await guest(roomId, ada.id, "b1", "G1", "v-1", "@Ada what is the price?");
    const answer = agentLines(roomId).at(-1)!;
    expect(answer.seq).toBeGreaterThan(seq);
    await until(() => w.vendor.in("G1").length === 1);
    expect(w.vendor.in("G1")[0]).toMatchObject({ text: "The price is 40 euros.", replyTo: "v-1", key: String(answer.seq) });
    expect(w.vendor.in("G2")).toEqual([]);
    expect(w.chat.seen.replies[0]).toMatchObject({ bindingRef: w.host.bindingRef(PID, "b1"), channel: "groups", group: "G1" });
    await until(() => replyAudit().includes(`${PID} b1 ${roomId} ${answer.seq} ok`));
  });

  it("revoke takes effect in under 5 s: a reply waiting in line is dropped, later ones never go, the plugin is told", async () => {
    const { ada, roomId } = await setup([{ id: "b1", group: "G1" }, { id: "b2", group: "G2" }]);
    const release = w.chat.hold();
    // G2's answer is held in the plugin, so G1's answer waits in the host's line behind it (one reply per plugin at a time).
    w.claude.script([{ text: "Answer for G2." }]);
    await guest(roomId, ada.id, "b2", "G2", "v-2", "@Ada hello from G2");
    await until(() => w.host.bindingScope(PID)?.bindingId === "b2");
    w.claude.script([{ text: "Answer for G1." }]);
    await guest(roomId, ada.id, "b1", "G1", "v-1", "@Ada hello from G1");
    const g1Answer = agentLines(roomId).at(-1)!;
    await until(() => w.replies.pending("b1") === 1);

    const t0 = Date.now();
    expect(w.replies.revoke(PID, "b1", "owner")).toBe(true);
    expect(w.channels.get(PID, "b1")?.state).toBe("revoked");
    expect(w.replies.pending("b1")).toBe(0);
    await until(() => w.chat.seen.unbound.includes(w.host.bindingRef(PID, "b1")));
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(w.replies.revoke(PID, "b1", "owner")).toBe(false);

    release();
    await until(() => w.vendor.in("G2").length === 1);
    await new Promise((r) => setTimeout(r, 20));
    expect(w.vendor.in("G1")).toEqual([]);
    expect(replyAudit()).toContain(`${PID} b1 ${roomId} ${g1Answer.seq} dropped revoked`);

    // An answer in b1's thread after revoke never goes; b2 still works.
    w.claude.script([{ text: "Late answer." }]);
    w.router.onMessage(roomId, { senderId: "owner", senderRole: "owner", text: "@Ada say more" });
    await w.router.idle();
    w.claude.script([{ text: "Second G2 answer." }]);
    await guest(roomId, ada.id, "b2", "G2", "v-3", "@Ada again from G2");
    await until(() => w.vendor.in("G2").length === 2);
    expect(w.vendor.in("G1")).toEqual([]);
    expect(w.chat.seen.replies.every((r) => r.group === "G2")).toBe(true);
  });

  it("discuss refuses the plugin's write tool before the plugin is asked; execute runs it and the turn stays tainted", async () => {
    const { ada, roomId } = await setup([{ id: "b1", group: "G1" }]);
    w.who.save_note = "owners_and_members";
    w.claude.script([{ text: "I can't save that here.", tools: [{ name: `mcp__${PID}__save_note`, args: { text: "call Sam" } }] }]);
    await guest(roomId, ada.id, "b1", "G1", "v-1", "@Ada save a note");
    let t = w.claude.turns.filter((x) => x.agentId === ada.id).at(-1)!;
    expect(t.toolResults.find((x) => x.name === `mcp__${PID}__save_note`)).toMatchObject({ ok: false, out: GUEST_TOOLS_OFF });
    expect(w.toolCalls).toEqual([]);
    expect(w.chat.seen.notes).toEqual([]);

    w.channels.update("b1", { grant: "execute" });
    expect(w.channels.get(PID, "b1")?.grant).toBe("execute");
    w.claude.script([{ text: "Saved.", tools: [{ name: `mcp__${PID}__save_note`, args: { text: "call Sam" } }] }]);
    await guest(roomId, ada.id, "b1", "G1", "v-2", "@Ada save a note");
    t = w.claude.turns.filter((x) => x.agentId === ada.id).at(-1)!;
    expect(t.toolResults.find((x) => x.name === `mcp__${PID}__save_note`)).toMatchObject({ ok: true });
    expect(w.chat.seen.notes).toEqual([{ text: "call Sam" }]);
    expect(t.relaxed).not.toBe(true);
    expect(agentLines(roomId).at(-1)!.tainted).toBe(true);
    await until(() => w.vendor.in("G1").some((m) => m.text === "Saved."));

    // Execute does not lift the owner's who: a tool ticked for owners only still refuses a guest.
    w.who.save_note = "owners";
    w.claude.script([{ text: "No.", tools: [{ name: `mcp__${PID}__save_note`, args: { text: "again" } }] }]);
    await guest(roomId, ada.id, "b1", "G1", "v-3", "@Ada save another");
    t = w.claude.turns.filter((x) => x.agentId === ada.id).at(-1)!;
    expect(t.toolResults.find((x) => x.name === `mcp__${PID}__save_note`)).toMatchObject({ ok: false });
    expect(w.chat.seen.notes).toHaveLength(1);
  });

  test.todo(`two paired bindings, each through its own pairing code, keep their groups apart (${TODO})`);
  test.todo(`a guest question delivered by the plugin's hook is answered in the same group thread (${TODO})`);
  test.todo(`a delivery for the wrong tenant is refused and posts nothing (${TODO})`);
  test.todo(`a duplicate vendor event posts once and wakes once (${TODO})`);
});
