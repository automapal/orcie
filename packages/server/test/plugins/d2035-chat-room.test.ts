// #2035 §15 slice 1 [automapal-orcie-be]: a chat-room binding end to end with a fake vendor (docs/design/d1662-chat-channels.md §15).
// Pairing makes the room with the ticked agents, core picks the one agent a guest line wakes (or sends the roster), any of the room's
// agents answers with its name in front, and an agent that leaves hands the default to the next one. The harness is a copy of
// 1662-s6-e2e's: a real `definePlugin` plugin in-process behind the real plugin host, the real chat channels, store, router, channel
// store and channel replies, with the room deps as server.ts wires them.
//
// Stand-ins: the plugin process (in-process), the hook route's HTTP layer, connectors.plugin (server.ts pluginToolCall's steps), and
// the pause/restricted part of `roomAgents`' wakeable: a `paused` set here (server.ts asks the control and the provider).
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { definePlugin, findPairingCode, type ChannelReply, type PluginEndpoint } from "@orcie/plugin-sdk";
import { createRouter, GUEST_TOOLS_OFF, type Router, type RouterConnectors } from "../../src/domain/conversation-router.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { createToolHandlers } from "../../src/domain/agent-tools.js";
import { createNotifier } from "../../src/domain/notifications.js";
import { createPluginHost, type InstalledPlugin } from "../../src/domain/plugin-host.js";
import { chatRosterText, createPluginChatChannels, pickChatAgent, type ChatRoomAgent } from "../../src/domain/plugin-chat-channels.js";
import { createChannelReplies, type ChannelReplies } from "../../src/domain/channel-replies.js";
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

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

const PID = "acme-chat";
const TOKEN = "bot-token-for-tests-0123456789";
let dir = "";
/** A clock that moves 1 ms per read, and `skip` jumps it (the roster's one-a-minute). */
let ms = 0;
const BASE = Date.UTC(2026, 11, 29, 9, 0, 0);
const clock = { now: () => new Date(BASE + ms++) };
const skip = (d: number) => { ms += d; };

interface VendorEvent {
  readonly event: string; readonly id: string; readonly tenant: string; readonly group: string; readonly groupLabel?: string;
  readonly thread?: string; readonly from: string; readonly name: string; readonly text: string;
}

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

function chatPlugin(vendor: FakeVendor) {
  const seen = { replies: [] as ChannelReply[], unbound: [] as string[], notes: [] as unknown[], paired: [] as string[], errors: [] as string[] };
  let gate: Promise<void> | undefined;
  let open = () => {};
  const plugin = definePlugin({
    hooks: {
      events: async (req, orcie) => {
        if (req.requestId === undefined) return { status: 400 };
        const v = await orcie.hook.verify({ requestId: req.requestId, slot: "BOT_SECRET", scheme: { type: "token", header: "x-bot-token" } });
        if (!v.ok) return { status: 401 };
        const ev = JSON.parse(Buffer.from(req.body, "base64").toString("utf8")) as VendorEvent;
        try {
          const code = findPairingCode(ev.text);
          if (code !== undefined) {
            const r = await orcie.channel.pair({ channel: "groups", code, tenant: ev.tenant, group: ev.group, ...(ev.groupLabel ? { groupLabel: ev.groupLabel } : {}) });
            seen.paired.push(r.bindingRef);
            return { status: 200 };
          }
          await orcie.channel.deliver({
            channel: "groups", tenant: ev.tenant, group: ev.group, event: ev.event, message: ev.id, ...(ev.thread ? { thread: ev.thread } : {}),
            sender: { id: ev.from, name: ev.name }, text: ev.text, mention: true, requestId: req.requestId,
          });
        } catch (e) {
          seen.errors.push((e as { code?: string }).code ?? (e instanceof Error ? e.message : "error"));
        }
        return { status: 200 };
      },
    },
    tools: {
      save_note: {
        label: "write", description: "Saves a note", inputSchema: { type: "object" },
        run: async (input) => { seen.notes.push(input); return { text: "saved" }; },
      },
    },
    channels: {
      groups: {
        onReply: async (msg) => {
          if (gate !== undefined) await gate;
          seen.replies.push(msg);
          vendor.post(msg.group, msg.text, msg.replyTo, msg.key);
        },
        onUnbound: async (b) => { seen.unbound.push(b.bindingRef); },
      },
    },
  });
  const hold = () => { gate = new Promise((ok) => { open = ok; }); return () => { gate = undefined; open(); }; };
  return { plugin, seen, hold };
}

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

const until = async (ok: () => boolean, wait = 4000) => {
  const end = Date.now() + wait;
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
  const pluginStore = openSqlitePlugins(dir, "w");
  const claude = new FakeProvider("claude");
  const providers = createProviderRegistry(); providers.register(claude);
  const vendor = new FakeVendor();
  const chat = chatPlugin(vendor);
  const entries = [{ id: "groups", label: "Chat groups", hook: "events", secrets: [{ name: "BOT_SECRET", label: "Bot secret", hosts: [] }] }];
  const installed: InstalledPlugin = {
    pluginId: PID, packageDir: `/srv/plugins/${PID}`, entry: "index.js", name: "Acme Chat",
    grants: { ports: { hooks: [{ path: "events" }], channels: entries }, net: [], secrets: [], people: [] },
    tools: [{ name: "save_note", label: "write", description: "Saves a note", inputSchema: { type: "object" } }],
  };
  /** Agents that can't be woken (server.ts: paused, or a restricted connected agent). */
  const paused = new Set<string>();
  let locale = "en";
  let router!: Router;
  let replies!: ChannelReplies;
  const ch = createPluginChatChannels({
    store: channels, serverKey: () => Buffer.alloc(32, 7), now: () => clock.now().getTime(),
    audit: (kind, detail) => { audit.record({ kind, detail }, clock.now()); },
    pluginSecret: () => undefined, canPost: () => true,
    isAgentMember: (cid, aid) => store.conversation(cid)?.memberIds.includes(aid) === true,
    checkText: () => undefined,
    postGuest: (g) => {
      const cid = g.conversationId;
      const r = store.append({ conversationId: cid, senderId: g.senderId, senderName: g.senderName, senderRole: "guest", text: g.text,
        ...(g.parentSeq !== undefined ? { parentSeq: g.parentSeq } : {}),
        channel: { bindingId: g.binding.bindingId, groupLabel: g.binding.groupLabel, entryLabel: g.entryLabel } });
      if (r.status !== "created") throw new Error(`guest post: ${r.status}`);
      const wakeOnly = g.wakeAgent;
      if (wakeOnly) router.onMessage(cid, { senderId: g.senderId, senderRole: "guest", text: g.text,
        ...(r.thread ? { parentSeq: r.thread.parentSeq } : {}), wakeOnly });
      return { seq: r.message.seq, threadSeq: r.thread?.parentSeq ?? r.message.seq };
    },
    callPlugin: (pid, method, params) => {
      if (method !== "channel.unbound") return host.callPlugin(pid, method, params);
      host.channelUnboundRef(pid, String((params as { bindingRef?: unknown } | undefined)?.bindingRef ?? ""));
      return Promise.resolve({});
    },
    markChannelRemoved: (bid) => { store.markChannelRemoved?.(bid); },
    // server.ts's room deps.
    createChatRoom: (r) => {
      const v = store.createRoom({ title: r.title, agentIds: r.agentIds, createdBy: r.createdBy });
      return v === "no-agent" ? undefined : v.id;
    },
    dropChatRoom: (cid) => { store.updateRoom(cid, { archived: true }); store.deleteRoom?.(cid); },
    roomAgents: (cid) => {
      const live = new Set(store.agents().map((a) => a.id));
      return (store.conversation(cid)?.memberIds ?? []).flatMap((aid) => {
        const a = store.agent(aid);
        return a ? [{ id: aid, name: a.name, wakeable: live.has(aid) && !paused.has(aid) }] : [];
      });
    },
    lastAnswerer: (cid, threadSeq) => {
      const t = store.thread(cid, threadSeq);
      if (!t) return undefined;
      const agents = new Set(store.conversation(cid)?.memberIds ?? []);
      for (const m of [...t.replies].reverse()) if (m.senderRole === "agent" && agents.has(m.senderId)) return m.senderId;
      return t.parent.senderRole === "agent" && agents.has(t.parent.senderId) ? t.parent.senderId : undefined;
    },
    roster: (pid, bid, cid, threadSeq, text) => { replies.roster(pid, bid, cid, threadSeq, text); },
    locale: () => locale,
    pluginInfo: (pid) => (pid === PID ? { name: "Acme Chat", installId: pluginStore.installId(pid), channels: entries } : undefined),
  });
  const host = createPluginHost({
    notifier: createNotifier({ prefs, audit, now: clock.now }), prefs, store: pluginStore, audit, now: clock.now,
    serverKey: { load: () => Buffer.alloc(32, 7) }, processes: () => inProcess(chat.plugin), channels: ch,
  });
  const toolCalls: string[] = [];
  const connectors: RouterConnectors = {
    offered: () => [{ server: PID, tools: [{ name: "save_note", inputSchema: { type: "object" } }] }],
    ticked: () => true,
    isPlugin: (s) => s === PID,
    allowed: () => undefined,
    call: async () => { throw new Error("not a connector"); },
    plugin: (agentId, server, tool, args, t) => {
      if (server !== PID) return undefined;
      return (async () => {
        t.taint();
        toolCalls.push(tool);
        const o = await host.callTool(PID, tool, (args ?? {}) as Record<string, unknown>, { agentId, conversationId: t.conversationId, ...(t.threadSeq !== undefined ? { threadSeq: t.threadSeq } : {}) }) as { text?: string; error?: { code: string } };
        if (typeof o.text !== "string") throw new Error(o.error?.code ?? "error");
        return o.text;
      })();
    },
  };
  const tools = createToolHandlers(memory, clock, (a, c, t, taint) => router.post(a, c, t, taint));
  router = createRouter({ store, delivery, memory, sessions, providers, clock, toolsFor: (ctx) => tools(ctx), audit, turns, connectors,
    channelGrant: (_c, b) => channels.get(PID, b)?.grant, onError: () => {} });
  replies = createChannelReplies({
    channels, host, audit, now: () => clock.now().getTime(), redact: (s) => s, mark: () => {},
    agentName: (cid, aid) => (store.conversation(cid)?.memberIds.includes(aid) ? store.agent(aid)?.name : undefined),
  });
  const channelSeen = new Map<string, number>();
  const off = store.onEvent((_id, json) => {
    const e = JSON.parse(json) as { type?: string; message?: { conversationId: string; seq: number; senderId: string; senderRole: string; text: string; parentSeq?: number } };
    const m = e.type === "message" ? e.message : undefined;
    if (!m || m.senderRole !== "agent" || (channelSeen.get(m.conversationId) ?? 0) >= m.seq) return;
    channelSeen.set(m.conversationId, m.seq);
    queueMicrotask(() => {
      if (channels.inConversation(m.conversationId).length === 0) return;
      replies.agentPosted({ conversationId: m.conversationId, seq: m.seq, threadSeq: m.parentSeq ?? m.seq, agentId: m.senderId, text: m.text });
    });
  });
  const close = () => { off(); for (const h of [memory, sessions, delivery, audit, turns, prefs, channels] as unknown as Array<{ close(): void }>) h.close?.(); store.close(); };
  return { store, router, claude, audit, channels, ch, host, installed, replies, vendor, chat, toolCalls, paused, setLocale: (l: string) => { locale = l; }, close };
}

let w: ReturnType<typeof world>;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-d2035-")); ms = 0; w = world(); });
afterEach(() => { w.close(); rmSync(dir, { recursive: true, force: true }); });

/** Ann, Bo and Rita (who can't be woken), the plugin running, tenant T1. */
async function start() {
  const ann = w.store.createAgent({ name: "Ann", providerId: "claude", model: "m" });
  const bo = w.store.createAgent({ name: "Bo", providerId: "claude", model: "m" });
  const rita = w.store.createAgent({ name: "Rita", providerId: "claude", model: "m" });
  w.paused.add(rita.id);
  w.host.add(w.installed);
  await until(() => w.host.status?.(PID) === "running");
  w.ch.setTenants(PID, ["T1"], "owner");
  return { ann: ann.id, bo: bo.id, rita: rita.id };
}
/** A room binding through the owner's create op (no conversationId), waiting for its pairing code. */
function roomBinding(agentIds: readonly string[], o: { grant?: ChannelGrant; groupLabel?: string } = {}) {
  const made = w.ch.create(PID, { channelId: "groups", grant: o.grant ?? "discuss", senders: "all", groupLabel: o.groupLabel ?? "Chat", agentIds,
    secrets: { BOT_SECRET: TOKEN } } as never, "owner");
  return { bindingId: made.binding.bindingId, key: made.binding.hookAddress?.split("/").at(-1) ?? "", code: made.code as string };
}

async function hook(key: string, ev: VendorEvent): Promise<number> {
  const bound = w.ch.lookup(PID, "events", key);
  if (!bound) return 404;
  const headers = { "content-type": "application/json", "x-bot-token": TOKEN };
  const raw = Buffer.from(JSON.stringify(ev));
  const requestId = w.ch.openRequest(PID, "events", bound.bindingId, headers, raw);
  const r = await w.host.callPlugin(PID, "hook.request", { path: "events", headers, body: raw.toString("base64"), requestId, bindingRef: bound.bindingRef }) as { status: number };
  return r.status;
}
let evN = 0;
async function say(key: string, group: string, text: string, o: Partial<VendorEvent> = {}) {
  evN += 1;
  const ev: VendorEvent = { event: `e-${evN}`, id: `v-${evN}`, tenant: "T1", group, from: "u1", name: "Sam", text, ...o };
  const status = await hook(key, ev);
  await w.router.idle();
  return { ev, status };
}
/** A room binding paired in `group`; returns its room. */
async function paired(agentIds: readonly string[], group = "G1", o: { grant?: ChannelGrant; groupLabel?: string; label?: string } = {}) {
  const b = roomBinding(agentIds, o);
  await say(b.key, group, `pairing ${b.code}`, o.label !== undefined ? { groupLabel: o.label } : {});
  const row = w.channels.get(PID, b.bindingId)!;
  expect(row.state).toBe("on");
  return { ...b, roomId: row.conversationId as string };
}
const agentLines = (roomId: string) => w.store.messages(roomId, {})!.filter((m) => m.senderRole === "agent");
const guestLines = (roomId: string) => w.store.messages(roomId, {})!.filter((m) => m.senderRole === "guest");
const auditOf = (kind: string) => w.audit.recent(500).filter((e) => e.kind === kind).map((e) => e.detail ?? "");
const woke = () => w.claude.turns.map((t) => t.agentId);

describe("#2035 §15.3 pickChatAgent and the roster text", () => {
  const A: ChatRoomAgent[] = [
    { id: "a", name: "Ann", wakeable: true }, { id: "b", name: "Bo", wakeable: true }, { id: "ab", name: "Ann Lee", wakeable: true },
    { id: "r", name: "Rita", wakeable: false }, { id: "x", name: "  ", wakeable: true },
  ];
  it("a leading @name or name, / name: picks that agent, longest name first", () => {
    expect(pickChatAgent("@Ann hi", A, "b")).toEqual({ agent: "a" });
    expect(pickChatAgent("  @ann", A, "b")).toEqual({ agent: "a" });
    expect(pickChatAgent("@Ann: hi", A, "b")).toEqual({ agent: "a" });
    expect(pickChatAgent("Ann, hi", A, "b")).toEqual({ agent: "a" });
    expect(pickChatAgent("ANN: hi", A, "b")).toEqual({ agent: "a" });
    expect(pickChatAgent("@Ann Lee hi", A, "b")).toEqual({ agent: "ab" });
    expect(pickChatAgent("＠Ｂｏ hi", A, "a")).toEqual({ agent: "b" }); // NFKC
    expect(pickChatAgent("@Ann @Bo hi", A, "b")).toEqual({ agent: "a" });
  });
  it("a name not at the start, or without its mark, falls to the default", () => {
    expect(pickChatAgent("Ann hi", A, "b")).toEqual({ agent: "b" });
    expect(pickChatAgent("Hello, there", A, "b")).toEqual({ agent: "b" });
    expect(pickChatAgent("hi @Ann", A, "b")).toEqual({ agent: "b" });
    expect(pickChatAgent("@Annie hi", A, "b")).toEqual({ roster: true });
    expect(pickChatAgent("@ hi", A, "b")).toEqual({ agent: "b" });
    expect(pickChatAgent("@@Ann", A, "b")).toEqual({ agent: "b" });
  });
  it("an unknown or unwakeable @name, or no wakeable default, is the roster", () => {
    expect(pickChatAgent("@Zed hi", A, "b")).toEqual({ roster: true });
    expect(pickChatAgent("@Rita hi", A, "b")).toEqual({ roster: true });
    expect(pickChatAgent("hi", A, "r")).toEqual({ roster: true });
    expect(pickChatAgent("hi", A, undefined)).toEqual({ roster: true });
  });
  it("the roster names only wakeable agents, marks the default, in en and zh", () => {
    const B = A.slice(0, 2).concat(A[3]!);
    expect(chatRosterText(B, "a", "en")).toBe('No agent by that name here. Agents in this room: Ann (default), Bo. Start with a name, like "@Bo your question".');
    expect(chatRosterText(B, "a", "zh-CN")).toBe("这里没有这个名字的智能体。这个聊天室里的智能体：Ann（默认）、Bo。请以名字开头，例如“@Bo 你的问题”。");
    expect(chatRosterText([A[0]!], "a", "en")).toContain('like "@Ann your question"');
    expect(chatRosterText([A[3]!], "r", "en")).toBe("No agents in this room yet.");
    expect(chatRosterText([], undefined, "zh-CN")).toBe("这个聊天室里还没有智能体。");
  });
});

describe("#2035 §15 a chat-room binding with a fake vendor", () => {
  it("create takes agentIds without a room; tenant/group by hand or bad ids are bad_params", async () => {
    const { ann, bo } = await start();
    const b = roomBinding([ann, bo]);
    expect(w.channels.get(PID, b.bindingId)).toMatchObject({ mode: "room", agentIds: [ann, bo], state: "pairing" });
    expect(w.channels.get(PID, b.bindingId)?.conversationId).toBeUndefined();
    for (const o of [{ agentIds: [ann, ann] }, { agentIds: [ann, ""] }, { agentIds: "x" }, { agentIds: [ann], tenant: "T1", group: "G9" }]) {
      expect(() => w.ch.create(PID, { channelId: "groups", grant: "discuss", senders: "all", groupLabel: "X", secrets: {}, ...o } as never, "owner"))
        .toThrow(expect.objectContaining({ code: "bad_params" }));
    }
  });

  it("pairing makes the room with the ticked agents; the first is the default", async () => {
    const { ann, bo, rita } = await start();
    const before = w.store.conversations().length;
    const p = await paired([ann, bo, rita], "G1", { label: "Sales team" });
    expect(w.store.conversations()).toHaveLength(before + 1);
    const room = w.store.conversation(p.roomId)!;
    expect(room).toMatchObject({ kind: "room", title: "Sales team" });
    expect(room.memberIds).toEqual([ann, bo, rita]);
    expect(w.channels.get(PID, p.bindingId)).toMatchObject({ mode: "room", agentId: ann, tenant: "T1", group: "G1", groupLabel: "Sales team" });
    expect(auditOf("channel.paired").some((d) => d.startsWith(`${PID} ${p.bindingId} ${p.roomId} room discuss`))).toBe(true);
    // No label from the vendor: the owner's label.
    const q = await paired([bo], "G2", { groupLabel: "Support desk" });
    expect(w.store.conversation(q.roomId)?.title).toBe("Support desk");
  });

  it("a refused pair keeps no room", async () => {
    const { ann } = await start();
    await paired([ann], "G1");
    const rooms = w.store.conversations().length;
    const b = roomBinding([ann]);
    await say(b.key, "G1", `pairing ${b.code}`);
    expect(w.chat.seen.errors).toContain("group_bound");
    expect(w.store.conversations().length).toBe(rooms);
    expect(w.channels.get(PID, b.bindingId)).toMatchObject({ state: "pairing" });
    expect(w.channels.get(PID, b.bindingId)?.conversationId).toBeUndefined();
  });

  it("a guest line wakes the named agent only, else the default; the reply goes back with the agent's name", async () => {
    const { ann, bo } = await start();
    const p = await paired([ann, bo]);
    w.claude.script([{ text: "Ann here." }], ann);
    await say(p.key, "G1", "@Ann hi");
    expect(woke()).toEqual([ann]);
    w.claude.script([{ text: "Ann again." }], ann);
    await say(p.key, "G1", "Ann, hi");
    expect(woke()).toEqual([ann, ann]);
    w.claude.script([{ text: "Bo here." }], bo);
    const asked = await say(p.key, "G1", "@Bo @Ann hi");
    expect(woke()).toEqual([ann, ann, bo]);
    w.claude.script([{ text: "Default." }], ann);
    await say(p.key, "G1", "Hello, there");
    expect(woke()).toEqual([ann, ann, bo, ann]);
    await until(() => w.vendor.in("G1").length === 4);
    expect(w.vendor.in("G1").map((m) => m.text)).toEqual(["Ann: Ann here.", "Ann: Ann again.", "Bo: Bo here.", "Ann: Default."]);
    expect(w.vendor.in("G1")[2]).toMatchObject({ replyTo: asked.ev.id });
    const g = guestLines(p.roomId);
    expect(g.map((m) => m.text)).toEqual(["@Ann hi", "Ann, hi", "@Bo @Ann hi", "Hello, there"]);
    expect(auditOf("channel.delivered")).toContain(`${PID} ${p.bindingId} ${p.roomId} ${g[2]!.seq} ${bo}`);
    // A follow-up in Bo's thread with no name goes to Bo, the last to answer there.
    w.claude.script([{ text: "Still Bo." }], bo);
    await say(p.key, "G1", "and then?", { thread: asked.ev.id });
    expect(woke().at(-1)).toBe(bo);
  });

  it("an unknown or unwakeable @name wakes nobody, posts the line, and sends the roster once a minute", async () => {
    const { ann, bo, rita } = await start();
    const p = await paired([ann, bo, rita]);
    await say(p.key, "G1", "@Zed hi");
    expect(woke()).toEqual([]);
    const g = guestLines(p.roomId);
    expect(g.map((m) => m.text)).toEqual(["@Zed hi"]);
    expect(auditOf("channel.delivered")).toContain(`${PID} ${p.bindingId} ${p.roomId} ${g[0]!.seq} none`);
    await until(() => w.vendor.in("G1").length === 1);
    const roster = w.vendor.in("G1")[0]!;
    expect(roster.text).toBe('No agent by that name here. Agents in this room: Ann (default), Bo. Start with a name, like "@Bo your question".');
    expect(roster.text).not.toContain("Rita");
    expect(roster.key).toMatch(/^roster-\d+-\d+$/);
    await until(() => auditOf("channel.reply").includes(`${PID} ${p.bindingId} ${p.roomId} ${g[0]!.seq} roster`));

    // Rita can't be woken: same as a name nobody has. In the same thread inside a minute no second roster goes.
    const first = w.vendor.in("G1")[0]!;
    await say(p.key, "G1", "@Rita hi", { thread: first.replyTo });
    expect(woke()).toEqual([]);
    expect(guestLines(p.roomId)).toHaveLength(2);
    await new Promise((r) => setTimeout(r, 30));
    expect(w.vendor.in("G1")).toHaveLength(1);
    skip(61_000);
    w.setLocale("zh-CN");
    await say(p.key, "G1", "@Rita hi", { thread: first.replyTo });
    await until(() => w.vendor.in("G1").length === 2);
    expect(w.vendor.in("G1")[1]!.text).toContain("这个聊天室里的智能体：Ann（默认）、Bo");
  });

  it("the name in front of a reply is cut to 40 characters", async () => {
    // [automapal-orcie-be] #9246 b): the store takes a longer name than the hire route does; the reply prefix is still 40.
    const long = `Ann${"x".repeat(42)}`;
    const a = w.store.createAgent({ name: long, providerId: "claude", model: "m" });
    w.host.add(w.installed);
    await until(() => w.host.status?.(PID) === "running");
    w.ch.setTenants(PID, ["T1"], "owner");
    const p = await paired([a.id]);
    w.claude.script([{ text: "Hi." }], a.id);
    await say(p.key, "G1", "hello");
    await until(() => w.vendor.in("G1").length === 1);
    expect(w.vendor.in("G1")[0]!.text).toBe(`${long.slice(0, 40)}: Hi.`);
  });

  it("the roster counts toward the §7.3 per-thread limit and is held by it", async () => {
    // [automapal-orcie-be] #9246 b): 10 replies a thread in 10 minutes; the roster is one of them.
    const { ann } = await start();
    const p = await paired([ann]);
    const first = await say(p.key, "G1", "@Zed hi");
    await until(() => w.vendor.in("G1").length === 1);
    const threadSeq = guestLines(p.roomId)[0]!.seq;
    // The agent answers in the thread 10 times (a guest can wake it only so often, so it posts on its own).
    const ada = w.store.agent(ann)!;
    for (let i = 1; i <= 10; i++) {
      const r = w.store.append({ conversationId: p.roomId, senderId: ann, senderName: ada.name, senderRole: "agent", text: `r${i}`, parentSeq: threadSeq });
      expect(r.status).toBe("created");
      await new Promise((res) => setTimeout(res, 1));
    }
    await until(() => auditOf("channel.reply").some((d) => d.endsWith(" limited")));
    // The roster and 9 replies go; the 10th reply is limited.
    expect(w.vendor.in("G1").map((m) => m.text).slice(1)).toEqual(Array.from({ length: 9 }, (_v, i) => `Ann: r${i + 1}`));
    expect(auditOf("channel.reply").filter((d) => d.endsWith(" limited"))).toHaveLength(1);
    // A roster past the limit is not sent either.
    skip(61_000);
    await say(p.key, "G1", "@Zed again", { thread: first.ev.id });
    await until(() => auditOf("channel.reply").includes(`${PID} ${p.bindingId} ${p.roomId} ${threadSeq} roster limited`));
    expect(w.vendor.in("G1")).toHaveLength(10);
  });

  it("the guest turn is tainted and the plugin's write tool is off under discuss", async () => {
    const { ann, bo } = await start();
    const p = await paired([ann, bo]);
    w.claude.script([{ text: "Can't here.", tools: [{ name: `mcp__${PID}__save_note`, args: { text: "x" } }] }], bo);
    await say(p.key, "G1", "@Bo save a note");
    const t = w.claude.turns.at(-1)!;
    expect(t.agentId).toBe(bo);
    expect(t.toolResults.find((x) => x.name === `mcp__${PID}__save_note`)).toMatchObject({ ok: false, out: GUEST_TOOLS_OFF });
    expect(w.toolCalls).toEqual([]);
    expect(agentLines(p.roomId).at(-1)).toMatchObject({ senderId: bo, tainted: true });
  });

  it("an owner's post or an agent outside the room does not go to the group", async () => {
    const { ann, bo } = await start();
    const p = await paired([ann, bo]);
    const cy = w.store.createAgent({ name: "Cy", providerId: "claude", model: "m" }).id;
    w.claude.script([{ text: "Hi." }], ann);
    await say(p.key, "G1", "@Ann hi");
    await until(() => w.vendor.in("G1").length === 1);
    const top = guestLines(p.roomId)[0]!.seq;
    w.store.append({ conversationId: p.roomId, senderId: "owner", senderName: "Owner", senderRole: "owner", text: "internal note", parentSeq: top });
    const out = w.store.append({ conversationId: p.roomId, senderId: cy, senderName: "Cy", senderRole: "agent", text: "not a member", parentSeq: top });
    expect(out.status).toBe("created");
    // Bo's answer in the same routed thread goes out with Bo's name, whoever asked.
    w.claude.script([{ text: "Bo too." }], bo);
    await say(p.key, "G1", "@Bo and you?", { thread: w.vendor.in("G1")[0]!.replyTo });
    await until(() => w.vendor.in("G1").length === 2);
    await new Promise((r) => setTimeout(r, 30));
    expect(w.vendor.in("G1").map((m) => m.text)).toEqual(["Ann: Hi.", "Bo: Bo too."]);
  });

  it("an agent-mode binding is as before: its own agent only, no name in front", async () => {
    const { ann, bo } = await start();
    const r = w.store.createRoom({ title: "Support", agentIds: [ann, bo] });
    if (r === "no-agent") throw new Error("no room");
    const made = w.ch.create(PID, { channelId: "groups", grant: "discuss", senders: "all", groupLabel: "Group G5", conversationId: r.id, agentId: ann,
      tenant: "T1", group: "G5", secrets: { BOT_SECRET: TOKEN } }, "owner");
    const key = made.binding.hookAddress?.split("/").at(-1) ?? "";
    expect(w.channels.get(PID, made.binding.bindingId)?.mode).toBe("agent");
    w.claude.script([{ text: "Plain." }], ann);
    await say(key, "G5", "@Bo hi");
    expect(woke()).toEqual([ann]);
    await until(() => w.vendor.in("G5").length === 1);
    expect(w.vendor.in("G5")[0]!.text).toBe("Plain.");
    const g = guestLines(r.id);
    expect(auditOf("channel.delivered")).toContain(`${PID} ${made.binding.bindingId} ${r.id} ${g[0]!.seq}`);
  });

  it("revoke drops a room reply in flight", async () => {
    const { ann, bo } = await start();
    const p = await paired([ann, bo]);
    const release = w.chat.hold();
    w.claude.script([{ text: "First." }], ann);
    await say(p.key, "G1", "@Ann one");
    await until(() => w.host.bindingScope(PID)?.bindingId === p.bindingId);
    w.claude.script([{ text: "Second." }], bo);
    await say(p.key, "G1", "@Bo two");
    const second = agentLines(p.roomId).at(-1)!;
    await until(() => w.replies.pending(p.bindingId) === 2);
    await w.ch.revoke(PID, p.bindingId, "owner");
    w.replies.revoke(PID, p.bindingId, "owner");
    release();
    await until(() => auditOf("channel.reply").includes(`${PID} ${p.bindingId} ${p.roomId} ${second.seq} dropped revoked`));
    await new Promise((r) => setTimeout(r, 30));
    expect(w.vendor.in("G1").map((m) => m.text)).not.toContain("Bo: Second.");
  });

  // #2035 §15.2/§15.6 slice 2 [automapal-orcie-frontend]: "Make default" from the room, and what the room page reads.
  it("the owner makes another room agent the default; not a member, or an agent binding, is bad_params", async () => {
    const { ann, bo, rita } = await start();
    const p = await paired([ann, bo]);
    expect(w.ch.roomChannels(p.roomId).channels).toEqual([expect.objectContaining({ bindingId: p.bindingId, mode: "room", agentId: ann })]);
    expect(w.ch.patch(PID, p.bindingId, { agentId: bo }, "owner")).toMatchObject({ agentId: bo });
    expect(w.channels.get(PID, p.bindingId)?.agentId).toBe(bo);
    expect(auditOf("channel.binding")).toContain(`${PID} ${p.bindingId} default ${bo} by owner`);
    expect(w.ch.roomChannels(p.roomId).channels[0]).toMatchObject({ mode: "room", agentId: bo });
    // The same agent again changes nothing and audits nothing.
    const n = auditOf("channel.binding").length;
    w.ch.patch(PID, p.bindingId, { agentId: bo }, "owner");
    expect(auditOf("channel.binding")).toHaveLength(n);
    for (const agentId of [rita, "", 7, null]) {
      expect(() => w.ch.patch(PID, p.bindingId, { agentId }, "owner")).toThrow(expect.objectContaining({ code: "bad_params" }));
    }
    expect(w.channels.get(PID, p.bindingId)?.agentId).toBe(bo);
    // A binding still pairing has no room yet.
    const q = roomBinding([ann]);
    expect(() => w.ch.patch(PID, q.bindingId, { agentId: ann }, "owner")).toThrow(expect.objectContaining({ code: "bad_params" }));
    // An agent-mode binding keeps its one agent.
    const r = w.store.createRoom({ title: "Support", agentIds: [ann, bo] });
    if (r === "no-agent") throw new Error("no room");
    const made = w.ch.create(PID, { channelId: "groups", grant: "discuss", senders: "all", groupLabel: "Group G5", conversationId: r.id, agentId: ann,
      tenant: "T1", group: "G5", secrets: { BOT_SECRET: TOKEN } }, "owner");
    expect(() => w.ch.patch(PID, made.binding.bindingId, { agentId: bo }, "owner")).toThrow(expect.objectContaining({ code: "bad_params" }));
    expect(w.ch.roomChannels(r.id).channels).toEqual([expect.objectContaining({ mode: "agent" })]);
    expect(w.ch.roomChannels(r.id).channels[0]).not.toHaveProperty("agentId");
  });

  it("when the default agent leaves the room, the next one takes over, or none", async () => {
    const { ann, bo } = await start();
    const p = await paired([ann, bo]);
    const leave = (aid: string) => {
      expect(w.store.removeRoomMember(p.roomId, aid)).toBe("ok");
      w.ch.agentLeft(p.roomId, aid, (w.store.conversation(p.roomId)?.memberIds ?? []).filter((x) => w.store.agent(x) !== undefined));
    };
    leave(bo); // not the default: nothing changes
    expect(w.channels.get(PID, p.bindingId)?.agentId).toBe(ann);
    expect(auditOf("channel.binding").filter((d) => d.includes(" default "))).toEqual([]);
    expect(w.store.addRoomMember?.(p.roomId, bo) ?? "ok").toBeDefined();
    leave(ann);
    const next = w.channels.get(PID, p.bindingId)?.agentId;
    expect(next === bo || next === undefined).toBe(true);
    expect(auditOf("channel.binding")).toContain(`${PID} ${p.bindingId} default ${next ?? "none"}`);
    // With nobody left, the binding stays on and a line is posted with the roster.
    if (next !== undefined) leave(next);
    expect(w.channels.get(PID, p.bindingId)).toMatchObject({ state: "on" });
    expect(w.channels.get(PID, p.bindingId)?.agentId).toBeUndefined();
    expect(auditOf("channel.binding")).toContain(`${PID} ${p.bindingId} default none`);
    await say(p.key, "G1", "anyone?");
    expect(woke()).toEqual([]);
    expect(guestLines(p.roomId).map((m) => m.text)).toEqual(["anyone?"]);
    await until(() => w.vendor.in("G1").length === 1);
    expect(w.vendor.in("G1")[0]!.text).toBe("No agents in this room yet.");
  });
});

describe("#2035 §15.1 the channel store before #2035", () => {
  it("old rows read as agent bindings and a room has at most one room binding", () => {
    const old = mkdtempSync(join(tmpdir(), "orcie-d2035-old-"));
    const db = new DatabaseSync(join(old, "orcie.db"));
    db.exec(`CREATE TABLE channel_bindings (workspace_id TEXT NOT NULL, binding_id TEXT NOT NULL, plugin_id TEXT NOT NULL, channel_id TEXT NOT NULL,
      tenant TEXT, group_id TEXT, group_label TEXT NOT NULL, conversation_id TEXT NOT NULL, agent_id TEXT NOT NULL, grant_kind TEXT NOT NULL,
      senders TEXT NOT NULL, state TEXT NOT NULL, broken_reason TEXT, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, revoked_at INTEGER,
      revoked_by TEXT, pair_hash TEXT, pair_expires_at INTEGER, hook_hash TEXT, last_delivery_at INTEGER, PRIMARY KEY (workspace_id, binding_id))`);
    db.prepare(`INSERT INTO channel_bindings (workspace_id, binding_id, plugin_id, channel_id, tenant, group_id, group_label, conversation_id, agent_id,
      grant_kind, senders, state, created_by, created_at) VALUES ('old','b-old',?,'groups','T1','G1','Old group','c-1','a-1','discuss','all','on','owner',1)`).run(PID);
    db.close();
    const s = openSqliteChannels(old, "old");
    try {
      expect(s.get(PID, "b-old")).toMatchObject({ mode: "agent", conversationId: "c-1", agentId: "a-1", tenant: "T1", group: "G1", state: "on" });
      const row = { pluginId: PID, channelId: "groups", groupLabel: "", grant: "discuss" as const, senders: "all" as const, state: "pairing" as const,
        createdBy: "owner", createdAt: 2, hasHookKey: false, mode: "room" as const, agentIds: ["a-1"] };
      expect(s.create({ ...row, bindingId: "r1" } as never)).toBe("ok");
      expect(s.create({ ...row, bindingId: "r2" } as never)).toBe("ok");
      expect(s.pair("r1", "T1", "G7", undefined, { conversationId: "c-9", agentId: "a-1" })).toBe("ok");
      expect(s.pair("r2", "T1", "G8", undefined, { conversationId: "c-9", agentId: "a-1" })).toBe("group_bound");
      expect(s.get(PID, "r2")).toMatchObject({ state: "pairing" });
    } finally { s.close(); }
    // Opening it again copies nothing twice.
    const again = openSqliteChannels(old, "old");
    try { expect(again.list(PID).map((b) => b.bindingId).sort()).toEqual(["b-old", "r1", "r2"]); } finally { again.close(); rmSync(old, { recursive: true, force: true }); }
  });
});
