// #1662 slice 6 [automapal-orcie-fe-2]: the §0 loop end to end with a fake vendor (docs/design/d1662-chat-channels.md §0, §3, §5, §7,
// §8, §9). A real `definePlugin` plugin runs in-process behind the real plugin host, and the host's `channel.*` and `hook.verify` calls
// go to the real chat channels (slice 2), wired as server.ts wires them. The same goes for the store, the router, the channel store and
// the channel replies. Vendor events come in the way plugin-routes passes a keyed hook: lookup, openRequest, then `hook.request`. The
// plugin verifies each one with its binding's secret before it pairs or delivers. The fake vendor maps each group to the messages the
// plugin wrote there.
//
// Stand-ins: the plugin process (in-process, not a container), the HTTP layer of the hook route, and connectors.plugin, a copy of
// server.ts pluginToolCall's who/taint/callTool steps. pluginToolCall is a closure inside startServer.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { definePlugin, findPairingCode, type ChannelReply, type PluginEndpoint } from "@orcie/plugin-sdk";
import { createRouter, GUEST_TOOLS_OFF, type Router, type RouterConnectors } from "../../src/domain/conversation-router.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { createToolHandlers } from "../../src/domain/agent-tools.js";
import { createNotifier } from "../../src/domain/notifications.js";
import { createPluginHost, type InstalledPlugin } from "../../src/domain/plugin-host.js";
import { createPluginChatChannels } from "../../src/domain/plugin-chat-channels.js";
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
/** The bot secret the owner pastes into each binding; the vendor sends it on every event. */
const TOKEN = "bot-token-for-tests-0123456789";
let dir = "";
let n = 0;
const clock = { now: () => new Date(Date.UTC(2026, 11, 29, 9, 0, n++)) };

/** One event as the fake vendor sends it to the binding's hook address. */
interface VendorEvent {
  readonly event: string; readonly id: string; readonly tenant: string; readonly group: string; readonly groupLabel?: string;
  readonly thread?: string; readonly from: string; readonly name: string; readonly text: string;
}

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

/** A generic chat plugin, as a vendor's would be: its hook verifies, then pairs or delivers; replies go to the vendor; `save_note`
 *  is a write tool. */
function chatPlugin(vendor: FakeVendor) {
  const seen = {
    replies: [] as ChannelReply[], unbound: [] as string[], notes: [] as unknown[], paired: [] as string[],
    delivered: [] as Array<{ seq: number; thread: string; duplicate?: true }>, errors: [] as string[], verifyFails: [] as string[],
  };
  let gate: Promise<void> | undefined;
  let open = () => {};
  const plugin = definePlugin({
    hooks: {
      events: async (req, orcie) => {
        if (req.requestId === undefined) return { status: 400 };
        const v = await orcie.hook.verify({ requestId: req.requestId, slot: "BOT_SECRET", scheme: { type: "token", header: "x-bot-token" } });
        if (!v.ok) { seen.verifyFails.push(v.code); return { status: 401 }; }
        const ev = JSON.parse(Buffer.from(req.body, "base64").toString("utf8")) as VendorEvent;
        try {
          const code = findPairingCode(ev.text);
          if (code !== undefined) {
            const r = await orcie.channel.pair({ channel: "groups", code, tenant: ev.tenant, group: ev.group, ...(ev.groupLabel ? { groupLabel: ev.groupLabel } : {}) });
            seen.paired.push(r.bindingRef);
            return { status: 200 };
          }
          seen.delivered.push(await orcie.channel.deliver({
            channel: "groups", tenant: ev.tenant, group: ev.group, event: ev.event, message: ev.id, ...(ev.thread ? { thread: ev.thread } : {}),
            sender: { id: ev.from, name: ev.name }, text: ev.text, mention: true, requestId: req.requestId,
          }));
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
  let router!: Router;
  // The chat channels with server.ts's deps (server.ts createPluginChatChannels): a guest line is appended and wakes only the bound
  // agent; `channel.unbound` goes through the host's reply line.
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
      if (g.wakeAgent) router.onMessage(cid, { senderId: g.senderId, senderRole: "guest", text: g.text,
        ...(r.thread ? { parentSeq: r.thread.parentSeq } : {}), wakeOnly: g.wakeAgent });
      return { seq: r.message.seq, threadSeq: r.thread?.parentSeq ?? r.message.seq };
    },
    callPlugin: (pid, method, params) => {
      if (method !== "channel.unbound") return host.callPlugin(pid, method, params);
      host.channelUnboundRef(pid, String((params as { bindingRef?: unknown } | undefined)?.bindingRef ?? ""));
      return Promise.resolve({});
    },
    markChannelRemoved: (bid) => { store.markChannelRemoved?.(bid); },
    pluginInfo: (pid) => (pid === PID ? { name: "Acme Chat", installId: pluginStore.installId(pid), channels: entries } : undefined),
  });
  const host = createPluginHost({
    notifier: createNotifier({ prefs, audit, now: clock.now }), prefs, store: pluginStore, audit, now: clock.now,
    serverKey: { load: () => Buffer.alloc(32, 7) }, processes: () => inProcess(chat.plugin), channels: ch,
  });
  // The owner's tick on save_note: who may trigger it (§10.2 defaults a write tool to owners).
  const who: { save_note: McpToolWho } = { save_note: "owners" };
  const toolCalls: string[] = [];
  // Stand-in for connectors.plugin (server.ts pluginToolCall): who, then taint, then the real plugin host.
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
  const tools = createToolHandlers(memory, clock, (a, c, t, taint) => router.post(a, c, t, taint));
  router = createRouter({ store, delivery, memory, sessions, providers, clock, toolsFor: (ctx) => tools(ctx), audit, turns, connectors,
    channelGrant: (_c, b) => channels.get(PID, b)?.grant, onError: () => {} });
  const replies: ChannelReplies = createChannelReplies({
    channels, host, audit, now: () => clock.now().getTime(), redact: (s) => s, mark: () => {},
  });
  // server.ts's channel reply hook as it stands: an agent's new line answers the thread it is in (parentSeq ?? its own seq).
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
  const close = () => { off(); for (const h of [memory, sessions, delivery, audit, turns, prefs] as unknown as Array<{ close(): void }>) h.close?.(); store.close(); };
  return { store, router, claude, audit, channels, ch, host, installed, replies, vendor, chat, who, toolCalls, close };
}

let w: ReturnType<typeof world>;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-1662e2e-")); n = 0; w = world(); });
afterEach(() => { w.close(); rmSync(dir, { recursive: true, force: true }); });

interface Bound { bindingId: string; key: string; code?: string }
/** A room with Ada, the plugin running, tenant T1, and one binding per entry through the owner's create op: bound by hand to its
 *  group, or `pair: true` for a pairing code (§3.1, §3.2). Each binding gets the bot token as its BOT_SECRET. */
async function setup(bindings: Array<{ name: string; group: string; grant?: ChannelGrant; pair?: boolean }>) {
  const ada = w.store.createAgent({ name: "Ada", providerId: "claude", model: "m" });
  const r = w.store.createRoom({ title: "Support", agentIds: [ada.id] });
  if (r === "no-agent") throw new Error("no room");
  w.host.add(w.installed);
  await until(() => w.host.status?.(PID) === "running");
  w.ch.setTenants(PID, ["T1"], "owner");
  const b: Record<string, Bound> = {};
  for (const x of bindings) {
    const made = w.ch.create(PID, {
      channelId: "groups", grant: x.grant ?? "discuss", senders: "all", groupLabel: `Group ${x.group}`, conversationId: r.id, agentId: ada.id,
      ...(x.pair ? {} : { tenant: "T1", group: x.group }), secrets: { BOT_SECRET: TOKEN },
    }, "owner");
    const key = made.binding.hookAddress?.split("/").at(-1) ?? "";
    b[x.name] = { bindingId: made.binding.bindingId, key, ...(made.code !== undefined ? { code: made.code } : {}) };
  }
  return { ada, roomId: r.id, b };
}

/** A vendor event to a binding's hook address, as plugin-routes passes it (§3.4); the plugin's status, or 404 before it wakes. */
async function hook(key: string, ev: VendorEvent, token = TOKEN): Promise<number> {
  const bound = w.ch.lookup(PID, "events", key);
  if (!bound) return 404;
  const headers = { "content-type": "application/json", "x-bot-token": token };
  const raw = Buffer.from(JSON.stringify(ev));
  const requestId = w.ch.openRequest(PID, "events", bound.bindingId, headers, raw);
  const r = await w.host.callPlugin(PID, "hook.request", { path: "events", headers, body: raw.toString("base64"), requestId, bindingRef: bound.bindingRef }) as { status: number };
  return r.status;
}
let evN = 0;
/** A guest's message in a group: delivered through the hook, then the router left to settle. */
async function say(key: string, group: string, text: string, o: Partial<VendorEvent> = {}) {
  evN += 1;
  const ev: VendorEvent = { event: `e-${evN}`, id: `v-${evN}`, tenant: "T1", group, from: "u1", name: "Sam", text, ...o };
  const status = await hook(key, ev);
  await w.router.idle();
  return { ev, status };
}
const agentLines = (roomId: string) => w.store.messages(roomId, {})!.filter((m) => m.senderRole === "agent");
const guestLines = (roomId: string) => w.store.messages(roomId, {})!.filter((m) => m.senderRole === "guest");
const auditOf = (kind: string) => w.audit.recent(200).filter((e) => e.kind === kind).map((e) => e.detail ?? "");

describe("#1662 §0 loop with a fake vendor", () => {
  it("two paired bindings, each through its own pairing code, keep their groups apart", async () => {
    const { ada, roomId, b } = await setup([{ name: "one", group: "G1", pair: true }, { name: "two", group: "G2", pair: true }]);
    expect(b.one!.code).toBeDefined();
    expect(b.two!.code).toBeDefined();
    // Until it is paired, a group message to a pairing binding is not delivered.
    expect((await say(b.one!.key, "G1", "@Ada hello")).status).toBe(200);
    expect(w.chat.seen.errors).toEqual(["unbound_group"]);
    // Each code is posted in its own group, to its own binding's hook address.
    await say(b.one!.key, "G1", `pairing ${b.one!.code}`, { groupLabel: "Sales" });
    await say(b.two!.key, "G2", `pairing ${b.two!.code}`, { groupLabel: "Support" });
    expect(w.chat.seen.paired).toEqual([w.host.bindingRef(PID, b.one!.bindingId), w.host.bindingRef(PID, b.two!.bindingId)]);
    expect(w.channels.get(PID, b.one!.bindingId)).toMatchObject({ state: "on", tenant: "T1", group: "G1" });
    expect(w.channels.get(PID, b.two!.bindingId)).toMatchObject({ state: "on", tenant: "T1", group: "G2" });
    // A used code does not pair again.
    await say(b.two!.key, "G3", `pairing ${b.two!.code}`);
    expect(w.chat.seen.errors).toContain("bad_code");

    w.claude.script([{ text: "Hi G1." }]);
    await say(b.one!.key, "G1", "@Ada hello from G1");
    w.claude.script([{ text: "Hi G2." }]);
    await say(b.two!.key, "G2", "@Ada hello from G2");
    await until(() => w.vendor.in("G1").length === 1 && w.vendor.in("G2").length === 1);
    expect(w.vendor.in("G1").map((m) => m.text)).toEqual(["Hi G1."]);
    expect(w.vendor.in("G2").map((m) => m.text)).toEqual(["Hi G2."]);
    expect(w.vendor.in("G3")).toEqual([]);
    // A binding's key does not deliver another binding's group: the request was verified for b.one.
    await say(b.one!.key, "G2", "@Ada crossing over");
    expect(w.chat.seen.errors).toContain("wrong_binding");
    expect(guestLines(roomId).map((m) => m.text)).toEqual(["@Ada hello from G1", "@Ada hello from G2"]);
    expect(agentLines(roomId).every((m) => m.senderId === ada.id)).toBe(true);
  });

  it("a guest question delivered by the plugin's hook is answered in the same group thread", async () => {
    const { roomId, b } = await setup([{ name: "one", group: "G1" }, { name: "two", group: "G2" }]);
    w.claude.script([{ text: "The price is 40 euros." }]);
    const { ev, status } = await say(b.one!.key, "G1", "@Ada what is the price?");
    expect(status).toBe(200);
    const g = guestLines(roomId);
    expect(g).toHaveLength(1);
    expect(g[0]).toMatchObject({ tainted: true, senderName: "Sam (guest · Acme Chat · Group G1)" });
    expect(w.chat.seen.delivered[0]).toMatchObject({ seq: g[0]!.seq });
    const answer = agentLines(roomId).at(-1)!;
    expect(answer.text).toBe("The price is 40 euros.");
    // §0 step 4: the answer is in the guest line's thread, where its route is.
    expect(answer.parentSeq).toBe(g[0]!.seq);
    await until(() => w.vendor.in("G1").length === 1);
    expect(w.vendor.in("G1")[0]).toMatchObject({ text: "The price is 40 euros.", replyTo: ev.id, key: String(answer.seq) });
    expect(w.vendor.in("G2")).toEqual([]);
    expect(w.chat.seen.replies[0]).toMatchObject({ bindingRef: w.host.bindingRef(PID, b.one!.bindingId), channel: "groups", group: "G1" });
    await until(() => auditOf("channel.reply").includes(`${PID} ${b.one!.bindingId} ${roomId} ${answer.seq} ok`));

    // A follow-up in the vendor thread continues the room thread, and is answered there too.
    w.claude.script([{ text: "Delivery is free." }]);
    const next = await say(b.one!.key, "G1", "@Ada and delivery?", { thread: ev.id });
    expect(guestLines(roomId).at(-1)!.parentSeq).toBe(g[0]!.seq);
    expect(agentLines(roomId).at(-1)!.parentSeq).toBe(g[0]!.seq);
    await until(() => w.vendor.in("G1").length === 2);
    // §7.2: replyTo is the thread's last message, the one that asked.
    expect(w.vendor.in("G1")[1]).toMatchObject({ text: "Delivery is free.", replyTo: next.ev.id });
  });

  it("a delivery for the wrong tenant, or with a wrong bot token, is refused and posts nothing", async () => {
    const { roomId, b } = await setup([{ name: "one", group: "G1" }]);
    await say(b.one!.key, "G1", "@Ada hello", { tenant: "T9" });
    expect(w.chat.seen.errors).toEqual(["wrong_tenant"]);
    expect(auditOf("channel.refused").some((d) => d.startsWith(`${PID} - wrong_tenant`))).toBe(true);
    expect(await hook(b.one!.key, { event: "e-x", id: "v-x", tenant: "T1", group: "G1", from: "u1", name: "Sam", text: "@Ada hi" }, "not-the-token")).toBe(401);
    expect(w.chat.seen.verifyFails).toEqual(["bad_signature"]);
    expect(await hook("A".repeat(22), { event: "e-y", id: "v-y", tenant: "T1", group: "G1", from: "u1", name: "Sam", text: "@Ada hi" })).toBe(404);
    await w.router.idle();
    expect(guestLines(roomId)).toEqual([]);
    expect(w.claude.turns).toEqual([]);
    expect(w.vendor.in("G1")).toEqual([]);
  });

  it("a duplicate vendor event posts once and wakes once", async () => {
    const { roomId, b } = await setup([{ name: "one", group: "G1" }]);
    w.claude.script([{ text: "Once." }, { text: "Twice?" }]);
    const first = await say(b.one!.key, "G1", "@Ada ping");
    await hook(b.one!.key, first.ev);
    await w.router.idle();
    expect(guestLines(roomId)).toHaveLength(1);
    expect(w.claude.turns).toHaveLength(1);
    expect(w.chat.seen.delivered).toHaveLength(2);
    expect(w.chat.seen.delivered[1]).toMatchObject({ seq: w.chat.seen.delivered[0]!.seq, thread: w.chat.seen.delivered[0]!.thread, duplicate: true });
    expect(auditOf("channel.duplicate").length).toBeGreaterThan(0);
    await until(() => w.vendor.in("G1").length === 1);
    await new Promise((r) => setTimeout(r, 20));
    expect(w.vendor.in("G1").map((m) => m.text)).toEqual(["Once."]);
  });

  it("revoke takes effect in under 5 s: a reply waiting in line is dropped, later ones never go, the plugin is told", async () => {
    const { roomId, b } = await setup([{ name: "one", group: "G1" }, { name: "two", group: "G2" }]);
    const b1 = b.one!.bindingId, b2 = b.two!.bindingId;
    const release = w.chat.hold();
    // G2's answer is held in the plugin, so G1's answer waits in the host's line behind it (one reply per plugin at a time).
    w.claude.script([{ text: "Answer for G2." }]);
    await say(b.two!.key, "G2", "@Ada hello from G2");
    await until(() => w.host.bindingScope(PID)?.bindingId === b2);
    w.claude.script([{ text: "Answer for G1." }]);
    await say(b.one!.key, "G1", "@Ada hello from G1");
    const g1Answer = agentLines(roomId).at(-1)!;
    await until(() => w.replies.pending(b1) === 1);

    // The owner's DELETE as server.ts runs it: the row first (it sends `channel.unbound`), then the replies waiting for it.
    const t0 = Date.now();
    await w.ch.revoke(PID, b1, "owner");
    w.replies.revoke(PID, b1, "owner");
    expect(w.channels.get(PID, b1)?.state).toBe("revoked");
    expect(w.replies.pending(b1)).toBe(0);
    await until(() => w.chat.seen.unbound.includes(w.host.bindingRef(PID, b1)));
    expect(Date.now() - t0).toBeLessThan(5000);
    // Its hook address is gone: 404 before the plugin wakes.
    expect(await hook(b.one!.key, { event: "e-r", id: "v-r", tenant: "T1", group: "G1", from: "u1", name: "Sam", text: "@Ada still there?" })).toBe(404);

    release();
    await until(() => w.vendor.in("G2").length === 1);
    await new Promise((r) => setTimeout(r, 20));
    expect(w.vendor.in("G1")).toEqual([]);
    expect(auditOf("channel.reply")).toContain(`${PID} ${b1} ${roomId} ${g1Answer.seq} dropped revoked`);

    // An answer in the room after revoke never goes to G1; b2 still works.
    w.claude.script([{ text: "Late answer." }]);
    w.router.onMessage(roomId, { senderId: "owner", senderRole: "owner", text: "@Ada say more" });
    await w.router.idle();
    w.claude.script([{ text: "Second G2 answer." }]);
    await say(b.two!.key, "G2", "@Ada again from G2");
    await until(() => w.vendor.in("G2").length === 2);
    expect(w.vendor.in("G1")).toEqual([]);
    expect(w.chat.seen.replies.every((r) => r.group === "G2")).toBe(true);
  });

  it("discuss refuses the plugin's write tool before the plugin is asked; execute runs it and the turn stays tainted", async () => {
    const { ada, roomId, b } = await setup([{ name: "one", group: "G1" }]);
    const b1 = b.one!.bindingId;
    w.who.save_note = "owners_and_members";
    w.claude.script([{ text: "I can't save that here.", tools: [{ name: `mcp__${PID}__save_note`, args: { text: "call Sam" } }] }]);
    await say(b.one!.key, "G1", "@Ada save a note");
    let t = w.claude.turns.filter((x) => x.agentId === ada.id).at(-1)!;
    expect(t.toolResults.find((x) => x.name === `mcp__${PID}__save_note`)).toMatchObject({ ok: false, out: GUEST_TOOLS_OFF });
    expect(w.toolCalls).toEqual([]);
    expect(w.chat.seen.notes).toEqual([]);

    w.ch.patch(PID, b1, { grant: "execute" }, "owner");
    expect(w.channels.get(PID, b1)?.grant).toBe("execute");
    w.claude.script([{ text: "Saved.", tools: [{ name: `mcp__${PID}__save_note`, args: { text: "call Sam" } }] }]);
    await say(b.one!.key, "G1", "@Ada save a note");
    t = w.claude.turns.filter((x) => x.agentId === ada.id).at(-1)!;
    expect(t.toolResults.find((x) => x.name === `mcp__${PID}__save_note`)).toMatchObject({ ok: true });
    expect(w.chat.seen.notes).toEqual([{ text: "call Sam" }]);
    expect(t.relaxed).not.toBe(true);
    expect(agentLines(roomId).at(-1)!.tainted).toBe(true);
    await until(() => w.vendor.in("G1").some((m) => m.text === "Saved."));

    // Execute does not lift the owner's who: a tool ticked for owners only still refuses a guest.
    w.who.save_note = "owners";
    w.claude.script([{ text: "No.", tools: [{ name: `mcp__${PID}__save_note`, args: { text: "again" } }] }]);
    await say(b.one!.key, "G1", "@Ada save another");
    t = w.claude.turns.filter((x) => x.agentId === ada.id).at(-1)!;
    expect(t.toolResults.find((x) => x.name === `mcp__${PID}__save_note`)).toMatchObject({ ok: false });
    expect(w.chat.seen.notes).toHaveLength(1);
  });
});
