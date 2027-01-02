// #1662 acceptance audit [automapal-orcie-be-2]: one test per open box of issue 1662's acceptance list, on main as it stands. A box
// main meets is a plain test; a box it misses is `it.fails` with its reason. The harness is 1662-s6-e2e.test.ts's (a real
// definePlugin plugin in-process behind the real plugin host, the real chat channels, store, router and channel replies, and a
// fake vendor), widened so each binding can have its own agent, room, bot token and creator.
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

interface Bound { bindingId: string; key: string; token: string; roomId: string; agentId: string }
/** The plugin running, tenant T1, and one binding per entry bound by hand to its group. Each binding's agent and room are made by
 *  name if new, and each binding has its own bot token and creator. No `grant` sends none, so the server default (discuss) applies. */
async function setup(bindings: Array<{ name: string; group: string; agent?: string; room?: string; grant?: ChannelGrant; token?: string; by?: string }>) {
  const agents = new Map<string, string>(), rooms = new Map<string, string>();
  for (const x of bindings) {
    const an = x.agent ?? "Ada", rn = x.room ?? "Support";
    if (!agents.has(an)) agents.set(an, w.store.createAgent({ name: an, providerId: "claude", model: "m" }).id);
    if (!rooms.has(rn)) {
      const r = w.store.createRoom({ title: rn, agentIds: [agents.get(an)!] });
      if (r === "no-agent") throw new Error("no room");
      rooms.set(rn, r.id);
    }
  }
  w.host.add(w.installed);
  await until(() => w.host.status?.(PID) === "running");
  w.ch.setTenants(PID, ["T1"], "owner");
  const b: Record<string, Bound> = {};
  for (const x of bindings) {
    const roomId = rooms.get(x.room ?? "Support")!, agentId = agents.get(x.agent ?? "Ada")!, token = x.token ?? TOKEN;
    const made = w.ch.create(PID, {
      channelId: "groups", ...(x.grant ? { grant: x.grant } : {}), senders: "all", groupLabel: `Group ${x.group}`, conversationId: roomId, agentId,
      tenant: "T1", group: x.group, secrets: { BOT_SECRET: token },
    }, x.by ?? "owner");
    b[x.name] = { bindingId: made.binding.bindingId, key: made.binding.hookAddress?.split("/").at(-1) ?? "", token, roomId, agentId };
  }
  return b;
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
/** A guest's message in a group, through its binding's hook with its bot token, then the router left to settle. */
async function say(bd: Bound, group: string, text: string, o: Partial<VendorEvent> = {}) {
  evN += 1;
  const ev: VendorEvent = { event: `e-${evN}`, id: `v-${evN}`, tenant: "T1", group, from: "u1", name: "Sam", text, ...o };
  const status = await hook(bd.key, ev, bd.token);
  await w.router.idle();
  return { ev, status };
}
const agentLines = (roomId: string) => w.store.messages(roomId, {})!.filter((m) => m.senderRole === "agent");
const guestLines = (roomId: string) => w.store.messages(roomId, {})!.filter((m) => m.senderRole === "guest");
const auditOf = (kind: string) => w.audit.recent(200).filter((e) => e.kind === kind).map((e) => e.detail ?? "");
const TOOL = `mcp__${PID}__save_note`;

describe("#1662 acceptance audit", () => {
  it("1. two bots from two employees reach two groups, rooms and agents with no cross-traffic", async () => {
    const b = await setup([
      { name: "a", group: "GA", agent: "Ada", room: "Sales", token: "bot-token-a-0123456789abcdef", by: "employee-a" },
      { name: "b", group: "GB", agent: "Bea", room: "Support", token: "bot-token-b-0123456789abcdef", by: "employee-b" },
    ]);
    const A = b.a!, B = b.b!;
    expect(w.channels.get(PID, A.bindingId)?.createdBy).toBe("employee-a");
    expect(w.channels.get(PID, B.bindingId)?.createdBy).toBe("employee-b");
    w.claude.script([{ text: "Ada here." }]);
    await say(A, "GA", "@Ada hello");
    w.claude.script([{ text: "Bea here." }]);
    await say(B, "GB", "@Bea hello");
    await until(() => w.vendor.in("GA").length === 1 && w.vendor.in("GB").length === 1);
    expect(guestLines(A.roomId).map((m) => m.text)).toEqual(["@Ada hello"]);
    expect(guestLines(B.roomId).map((m) => m.text)).toEqual(["@Bea hello"]);
    expect(agentLines(A.roomId).map((m) => m.senderId)).toEqual([A.agentId]);
    expect(agentLines(B.roomId).map((m) => m.senderId)).toEqual([B.agentId]);
    expect(w.claude.turns.map((t) => t.agentId)).toEqual([A.agentId, B.agentId]);
    expect(w.vendor.in("GA").map((m) => m.text)).toEqual(["Ada here."]);
    expect(w.vendor.in("GB").map((m) => m.text)).toEqual(["Bea here."]);
    // Bot A's token does not open bot B's hook, and bot A's hook does not deliver bot B's group.
    expect((await say({ ...B, token: A.token }, "GB", "@Bea crossing"))).toMatchObject({ status: 401 });
    await say(A, "GB", "@Bea crossing");
    expect(w.chat.seen.errors).toContain("wrong_binding");
    await new Promise((r) => setTimeout(r, 20));
    expect(guestLines(B.roomId)).toHaveLength(1);
    expect(guestLines(A.roomId)).toHaveLength(1);
    expect(w.claude.turns).toHaveLength(2);
  });

  it("2. a guest @-mention lands in the bound room labelled with channel, group and sender, and is answered in that group as a reply", async () => {
    const b = await setup([{ name: "one", group: "G1" }, { name: "two", group: "G2" }]);
    w.claude.script([{ text: "Forty euros." }]);
    const { ev } = await say(b.one!, "G1", "@Ada what is the price?");
    const g = guestLines(b.one!.roomId);
    expect(g).toHaveLength(1);
    expect(g[0]).toMatchObject({ senderRole: "guest", tainted: true, senderName: "Sam (guest · Acme Chat · Group G1)" });
    expect((g[0] as { channel?: unknown }).channel).toMatchObject({ bindingId: b.one!.bindingId, groupLabel: "Group G1", entryLabel: "Chat groups" });
    const answer = agentLines(b.one!.roomId).at(-1)!;
    expect(answer.parentSeq).toBe(g[0]!.seq);
    await until(() => w.vendor.in("G1").length === 1);
    expect(w.vendor.in("G1")[0]).toMatchObject({ text: "Forty euros.", replyTo: ev.id });
    expect(w.vendor.in("G2")).toEqual([]);
  });

  it("3. a wrong tenant, an unbound group and a blocked sender are each refused and audited", async () => {
    const b = await setup([{ name: "one", group: "G1" }]);
    const bd = b.one!, bid = bd.bindingId;
    await say(bd, "G1", "@Ada hi", { tenant: "T9" });
    await say(bd, "G9", "@Ada hi");
    w.ch.addSender(PID, bid, { rule: "block", label: "Spammer", senderId: "u666" }, "owner");
    await say(bd, "G1", "@Ada buy now", { from: "u666", name: "Spam" });
    expect(w.chat.seen.errors).toEqual(["wrong_tenant", "unbound_group", "sender_blocked"]);
    const refused = auditOf("channel.refused");
    expect(refused.some((d) => d.startsWith(`${PID} - wrong_tenant`))).toBe(true);
    expect(refused.some((d) => d.startsWith(`${PID} - unbound_group`))).toBe(true);
    expect(refused.some((d) => d.startsWith(`${PID} ${bid} sender_blocked`) && d.includes("s:"))).toBe(true);
    expect(guestLines(bd.roomId)).toEqual([]);
    expect(w.claude.turns).toEqual([]);
    // The block is the sender's alone: another guest in the same group still gets through.
    w.claude.script([{ text: "Hello." }]);
    await say(bd, "G1", "@Ada hi", { from: "u2", name: "Kim" });
    expect(guestLines(bd.roomId)).toHaveLength(1);
  });

  it("4. a duplicate vendor event creates one message", async () => {
    const b = await setup([{ name: "one", group: "G1" }]);
    w.claude.script([{ text: "Once." }, { text: "Twice?" }]);
    const first = await say(b.one!, "G1", "@Ada ping");
    expect(await hook(b.one!.key, first.ev)).toBe(200);
    // The same vendor message under a new event id is the same message too (§5 keys on event and message).
    expect(await hook(b.one!.key, { ...first.ev, event: "e-redelivered" })).toBe(200);
    await w.router.idle();
    expect(guestLines(b.one!.roomId)).toHaveLength(1);
    expect(w.claude.turns).toHaveLength(1);
    expect(w.chat.seen.delivered.slice(1).every((d) => d.duplicate === true && d.seq === w.chat.seen.delivered[0]!.seq)).toBe(true);
    expect(auditOf("channel.duplicate").length).toBeGreaterThan(0);
  });

  it("5. revoking a binding stops delivery within 5 s", async () => {
    const b = await setup([{ name: "one", group: "G1" }]);
    const bd = b.one!;
    w.claude.script([{ text: "Before." }]);
    await say(bd, "G1", "@Ada before");
    await until(() => w.vendor.in("G1").length === 1);
    const t0 = Date.now();
    await w.ch.revoke(PID, bd.bindingId, "owner");
    w.replies.revoke(PID, bd.bindingId, "owner");
    expect(w.channels.get(PID, bd.bindingId)?.state).toBe("revoked");
    // Inbound: the hook address is gone at once.
    expect((await say(bd, "G1", "@Ada after")).status).toBe(404);
    // Outbound: an agent line in the room after revoke never reaches the group.
    w.claude.script([{ text: "Late." }]);
    w.router.onMessage(bd.roomId, { senderId: "owner", senderRole: "owner", text: "@Ada say more" });
    await w.router.idle();
    await until(() => w.chat.seen.unbound.includes(w.host.bindingRef(PID, bd.bindingId)));
    expect(Date.now() - t0).toBeLessThan(5000);
    await new Promise((r) => setTimeout(r, 20));
    expect(guestLines(bd.roomId).map((m) => m.text)).toEqual(["@Ada before"]);
    expect(w.vendor.in("G1").map((m) => m.text)).toEqual(["Before."]);
  });

  it("6. a guest cannot trigger an execute-level tool unless the binding grants it, and the default is off", async () => {
    // #1662 §8 [automapal-orcie-be-2]: a create with no grant is discuss, so a binding is never execute unless the owner names it.
    // Mutation note: defaulting a missing grant to "execute" fails this box; refusing it again (400) fails boxes 1-4 and 6.
    const ada = w.store.createAgent({ name: "Zed", providerId: "claude", model: "m" });
    const r = w.store.createRoom({ title: "Other", agentIds: [ada.id] });
    if (r === "no-agent") throw new Error("no room");
    const b = await setup([{ name: "one", group: "G1" }]);
    const none = w.ch.create(PID, { channelId: "groups", senders: "all", groupLabel: "No grant", conversationId: r.id, agentId: ada.id, tenant: "T1", group: "G5" }, "owner");
    expect(none.binding.grant).toBe("discuss");
    expect(w.channels.get(PID, none.binding.bindingId)?.grant).toBe("discuss");
    expect(() => w.ch.create(PID, { channelId: "groups", grant: "all", senders: "all", groupLabel: "Bad grant", conversationId: r.id, agentId: ada.id, tenant: "T1", group: "G6" }, "owner"))
      .toThrow(expect.objectContaining({ code: "bad_params" }));
    const bd = b.one!; // made with no grant (setup omits it), so the refusal below is the default's
    expect(w.channels.get(PID, bd.bindingId)?.grant).toBe("discuss");
    w.who.save_note = "owners_and_members";
    w.claude.script([{ text: "Not here.", tools: [{ name: TOOL, args: { text: "x" } }] }]);
    await say(bd, "G1", "@Ada save a note");
    expect(w.claude.turns.at(-1)!.toolResults.find((x) => x.name === TOOL)).toMatchObject({ ok: false, out: GUEST_TOOLS_OFF });
    expect(w.chat.seen.notes).toEqual([]);
    w.ch.patch(PID, bd.bindingId, { grant: "execute" }, "owner");
    w.claude.script([{ text: "Saved.", tools: [{ name: TOOL, args: { text: "x" } }] }]);
    await say(bd, "G1", "@Ada save a note");
    expect(w.claude.turns.at(-1)!.toolResults.find((x) => x.name === TOOL)).toMatchObject({ ok: true });
    expect(w.chat.seen.notes).toEqual([{ text: "x" }]);
  });
});
