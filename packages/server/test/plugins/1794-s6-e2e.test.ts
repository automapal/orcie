// #1794 slice 6 [automapal-orcie-fe-2]: the §0 file loop end to end with a fake vendor (docs/design/d1794-channel-files.md §0, §3,
// §4, §6, §7, §8, §10.3, §10.6). It reuses the #1662 slice 6 harness (1662-s6-e2e.test.ts): a real `definePlugin` plugin runs
// in-process behind the real plugin host, and the host's `channel.*`, `hook.verify` and `fetch` calls go to the real chat channels,
// the real channel replies and the real plugin fetcher. The fetcher's pinned request is the only network stand-in: it goes to the
// fake vendor's file host. Two plugins run in the same build: acme-chat (files.acme.example, `k-<n>` keys, a multipart POST out) and
// chat-relay-two (files.relay.example, `blob:` keys, one `bodyFile` PUT out), each bound to its own room (§10.3: no core change).
//
// Stacked on slice 2 (#1832), with slices 3 (#1835) and 4 (#1833) merged in: channel-files-in is wired as server.ts wires it (the
// binding's settings, ref and manifest from the chat channels, `filesRevoked` on revoke), and the owner's settings go through the
// real `patch`. server.ts still gives files out `settings: () => undefined`, so here files out reads the same binding settings
// (§0: in on, out off). The plugin uses the SDK's `onFileGet` / `saveFile` and returns its per-file results from `onReply`. A made-up
// `saveTo` or fileRef is refused before the network.
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { definePlugin, type ChannelReply, type Orcie, type PluginEndpoint } from "@orcie/plugin-sdk";
import type { PluginChannelDeliverFile, PluginChannelReplyFile, PluginChatChannelEntry, PluginFetchPart } from "@orcie/contract";
import { createRouter, type Router, type RouterConnectors } from "../../src/domain/conversation-router.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { createToolHandlers } from "../../src/domain/agent-tools.js";
import { createNotifier } from "../../src/domain/notifications.js";
import { createPluginHost, type InstalledPlugin } from "../../src/domain/plugin-host.js";
import { createPluginChatChannels } from "../../src/domain/plugin-chat-channels.js";
import { createChannelReplies, type ChannelReplies } from "../../src/domain/channel-replies.js";
import { createChannelFilesIn } from "../../src/domain/channel-files-in.js";
import { createChannelFilesOut } from "../../src/domain/channel-files-out.js";
import { pluginFetcher } from "../../src/adapters/plugin-fetch.js";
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
import type { PluginProcess } from "../../src/ports.js";

/** Each skipped case names the slice that unlocks it; flip the flag when that slice is merged into this branch. */
const SLICE2 = true; // be-4: inbound files, quarantine, the §4.2 checks, held let-in / delete
const SLICE3 = true; // be: outbound files (§6.1 checks, rate), revoke (§7)
const SLICE4 = true; // be-3: the SDK's channel.file_get handler and reply files on onReply
const itIf = (on: boolean) => (on ? it : it.skip);

const PID = "acme-chat";
const PID2 = "chat-relay-two";
/** The bot secret the owner pastes into each binding; the vendor sends it on every event. */
const TOKEN = "bot-token-for-tests-0123456789";
const MB = 1024 * 1024;
let dir = "";
let n = 0;
const clock = { now: () => new Date(Date.UTC(2026, 11, 31, 9, 0, n++)) };

/** Bytes as the vendor's file host serves them; core detects the type from these, not from the claimed contentType (§4.2 step 4). */
const BYTES = {
  png: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(2040, 1)]),
  pdf: Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(4000, 0x20), Buffer.from("\n%%EOF\n")]),
  zip: Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(1020, 0)]),
  big: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(11 * MB, 2)]),
  note: Buffer.from("Opening hours: 9 to 5.\n"),
} as const;

/** One event as the fake vendor sends it to the binding's hook address. */
interface VendorEvent {
  readonly event: string; readonly id: string; readonly tenant: string; readonly group: string;
  readonly thread?: string; readonly from: string; readonly name: string; readonly text: string;
  readonly files?: readonly PluginChannelDeliverFile[];
}

/** How one plugin talks to its vendor's file host (§10.3: two shapes, one core path). */
interface Shape {
  readonly pid: string;
  readonly host: string;
  /** The vendor's own handle for a file, as the plugin passes it on `channel.deliver`. */
  key(i: number): string;
  /** Where the plugin downloads a file by its key. */
  fileUrl(key: string): string;
  /** The upload the plugin makes for one reply file. */
  upload(group: string, f: PluginChannelReplyFile): { url: string; method: string; bodyFile: string } | { url: string; method: string; multipart: PluginFetchPart[] };
}
const ACME: Shape = {
  pid: PID, host: "files.acme.example", key: (i) => `k-${i}`,
  fileUrl: (k) => `https://files.acme.example/files/${encodeURIComponent(k)}`,
  upload: (g, f) => ({ url: `https://files.acme.example/upload`, method: "POST",
    multipart: [{ name: "group", value: g }, { name: "file", fileRef: f.fileRef, filename: f.name }] }),
};
const RELAY: Shape = {
  pid: PID2, host: "files.relay.example", key: (i) => `blob:${String(i).padStart(8, "0")}-relay`,
  fileUrl: (k) => `https://files.relay.example/v2/blobs/${encodeURIComponent(k)}/content`,
  upload: (g, f) => ({ url: `https://files.relay.example/v2/rooms/${encodeURIComponent(g)}/blobs/${encodeURIComponent(f.name)}`, method: "PUT", bodyFile: f.fileRef }),
};

/** The fake vendor: groups' messages (a repeat key written once), the files it serves by key, and every request its file hosts saw. */
class FakeVendor {
  readonly groups = new Map<string, Array<{ id: string; text: string; replyTo: string; key: string }>>();
  readonly files = new Map<string, Buffer>();
  readonly requests: Array<{ host: string; method: string; path: string; bytes: number }> = [];
  readonly uploads: Array<{ host: string; method: string; path: string; body: Buffer }> = [];
  /** A download held open after its first chunk, for revoke mid-download (§7). */
  stall?: { key: string; started: boolean; aborted: boolean };
  private next = 1;
  post(group: string, text: string, replyTo: string, key: string) {
    const g = this.groups.get(group) ?? [];
    if (g.some((m) => m.key === key)) return;
    g.push({ id: `v-${100 + this.next++}`, text, replyTo, key });
    this.groups.set(group, g);
  }
  in(group: string) { return this.groups.get(group) ?? []; }
  /** The file hosts' HTTP side, behind the real fetcher's pinned request. */
  async http(u: URL, init: { method?: string; body?: Uint8Array | ArrayBuffer | string; signal?: AbortSignal }): Promise<Response> {
    const method = init.method ?? "GET";
    const body = init.body === undefined ? Buffer.alloc(0) : typeof init.body === "string" ? Buffer.from(init.body) : Buffer.from(init.body as Uint8Array);
    this.requests.push({ host: u.hostname, method, path: u.pathname, bytes: body.length });
    if (method === "GET") {
      const m = /^\/(?:files\/([^/]+)|v2\/blobs\/([^/]+)\/content)$/.exec(u.pathname);
      const key = m ? decodeURIComponent(m[1] ?? m[2] ?? "") : "";
      const bytes = this.files.get(key);
      if (!bytes) return new Response("not found", { status: 404 });
      if (this.stall?.key === key) {
        const st = this.stall;
        const stream = new ReadableStream<Uint8Array>({
          start(c) { st.started = true; c.enqueue(new Uint8Array(bytes.subarray(0, 64 * 1024))); init.signal?.addEventListener("abort", () => { st.aborted = true; c.error(new Error("aborted")); }); },
        });
        return new Response(stream, { status: 200, headers: { "content-type": "application/octet-stream" } });
      }
      return new Response(new Uint8Array(bytes), { status: 200, headers: { "content-type": "application/octet-stream", "content-length": String(bytes.length) } });
    }
    this.uploads.push({ host: u.hostname, method, path: u.pathname, body });
    return new Response(`{"id":"up-${this.uploads.length}"}`, { status: 200, headers: { "content-type": "application/json" } });
  }
}

/** A generic chat plugin of one shape: its hook verifies, then delivers (with files); replies go to the vendor. */
function chatPlugin(vendor: FakeVendor, shape: Shape) {
  const seen = {
    replies: [] as ChannelReply[], delivered: [] as Array<{ seq: number; thread: string }>, errors: [] as string[],
    fetchErrors: [] as string[], fileGets: [] as Array<{ key: string; result: unknown }>, replyFiles: [] as PluginChannelReplyFile[][],
    /** While set, the plugin holds a reply that has files before its uploads (a file out in flight). */
    hold: undefined as Promise<void> | undefined, held: 0,
  };
  /** The connection's `orcie`, kept from the first hook call so the harness's slice 4 stand-in can fetch with it. */
  let api: Orcie | undefined;
  const plugin = definePlugin({
    hooks: {
      events: async (req, orcie) => {
        api = orcie;
        if (req.requestId === undefined) return { status: 400 };
        const v = await orcie.hook.verify({ requestId: req.requestId, slot: "BOT_SECRET", scheme: { type: "token", header: "x-bot-token" } });
        if (!v.ok) return { status: 401 };
        const ev = JSON.parse(Buffer.from(req.body, "base64").toString("utf8")) as VendorEvent;
        try {
          seen.delivered.push(await orcie.channel.deliver({
            channel: "groups", tenant: ev.tenant, group: ev.group, event: ev.event, message: ev.id, ...(ev.thread ? { thread: ev.thread } : {}),
            sender: { id: ev.from, name: ev.name }, text: ev.text, mention: true, requestId: req.requestId,
            ...(ev.files ? { files: [...ev.files] } : {}),
          }));
        } catch (e) {
          seen.errors.push((e as { code?: string }).code ?? (e instanceof Error ? e.message : "error"));
        }
        return { status: 200 };
      },
    },
    channels: {
      groups: {
        onReply: async (msg, orcie) => {
          api ??= orcie;
          seen.replies.push(msg);
          vendor.post(msg.group, msg.text, msg.replyTo, msg.key);
          if (msg.files.length === 0) return;
          if (seen.hold) { seen.held++; await seen.hold; }
          return { files: await sendFiles(msg.group, msg.files) };
        },
        onFileGet: async (req, orcie) => {
          api ??= orcie;
          try {
            await orcie.channel.saveFile(req.saveRef, { url: shape.fileUrl(req.key) });
            seen.fileGets.push({ key: req.key, result: "ok" });
          } catch (e) {
            seen.fileGets.push({ key: req.key, result: (e as { code?: string }).code ?? "error" });
            throw e;
          }
        },
      },
    },
  });
  /** The plugin's reply files: one upload each, its own `{ok}|{error}` (§6.2). */
  const sendFiles = async (group: string, files: readonly PluginChannelReplyFile[]) => {
    seen.replyFiles.push([...files]);
    const out: Array<{ ok: true } | { error: string }> = [];
    for (const f of files) {
      try {
        const u = shape.upload(group, f);
        if ("bodyFile" in u) await api!.channel.uploadFile(f.fileRef, { url: u.url, method: u.method });
        else {
          const r = await api!.fetch({ url: u.url, method: u.method, multipart: [{ name: "group", value: group }, api!.channel.filePart("file", f)] });
          if (r.status >= 300) throw Object.assign(new Error("vendor"), { code: "vendor_refused" });
        }
        out.push({ ok: true });
      } catch (e) { out.push({ error: (e as { code?: string }).code ?? "error" }); }
    }
    return out;
  };
  /** Any fetch from inside the plugin, for the slice 1 guard. */
  const rawFetch = async (req: Parameters<Orcie["fetch"]>[0]) => {
    try { return await api!.fetch(req); } catch (e) { const c = (e as { code?: string }).code ?? "error"; seen.fetchErrors.push(c); return c; }
  };
  return { plugin, seen, rawFetch, shape };
}
type Chat = ReturnType<typeof chatPlugin>;

/** The container stand-in: the SDK plugin's endpoint behind the host's line protocol. */
function inProcess(chat: Chat): PluginProcess {
  let out: (c: string) => void = () => {};
  let exit: (c: number | null) => void = () => {};
  let end: PluginEndpoint | undefined;
  return {
    write(line: string) {
      end ??= chat.plugin.connect({ send: (m) => queueMicrotask(() => out(`${JSON.stringify(m)}\n`)) });
      const msg = JSON.parse(line) as Record<string, unknown>;
      queueMicrotask(() => end!.receive(msg as Parameters<PluginEndpoint["receive"]>[0]));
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

const FILES = { in: true, out: true, maxBytes: 25 * MB } as const;
const entries: PluginChatChannelEntry[] = [{ id: "groups", label: "Chat groups", hook: "events", secrets: [{ name: "BOT_SECRET", label: "Bot secret", hosts: [] }], files: FILES }];

function world() {
  const store = openSqliteStore(dir, clock, "w"), memory = openSqliteMemory(dir, "w"), sessions = openSqliteSessions(dir, "w");
  const delivery = openSqliteDelivery(dir, "w"), audit = openSqliteAudit(dir, "w"), turns = openSqliteTurns(dir, "w");
  const channels = openSqliteChannels(dir, "w");
  const prefs = openSqliteNotificationPrefs(dir, "w");
  const pluginStore = openSqlitePlugins(dir, "w");
  const claude = new FakeProvider("claude");
  const providers = createProviderRegistry(); providers.register(claude);
  const vendor = new FakeVendor();
  const chats: Record<string, Chat> = { [PID]: chatPlugin(vendor, ACME), [PID2]: chatPlugin(vendor, RELAY) };
  const names: Record<string, string> = { [PID]: "Acme Chat", [PID2]: "Chat Relay Two" };
  const installed = (s: Shape): InstalledPlugin => ({
    pluginId: s.pid, packageDir: `/srv/plugins/${s.pid}`, entry: "index.js", name: names[s.pid]!,
    grants: { ports: { hooks: [{ path: "events" }], channels: entries }, net: [s.host], secrets: [], people: [] },
    tools: [],
  });
  let router!: Router;
  const bytes = new Map<string, Buffer>();
  let fileN = 0;
  const isOn = (pid: string, bid: string) => channels.get(pid, bid)?.state === "on";
  const filesIn = createChannelFilesIn({
    // As server.ts wires slice 2.
    settings: (b) => { const v = ch.filesOfBinding(b); return v && { in: v.in, maxBytes: v.maxBytes, letIn: v.letIn }; },
    manifestIn: (pid, cid) => ch.manifestFiles(pid, cid)?.in === true,
    manifestMaxBytes: (pid, cid) => ch.manifestFiles(pid, cid)?.maxBytes,
    bindingRef: (b) => ch.refOf(b) ?? "",
    fileGet: (pid, p) => host.callPlugin(pid, "channel.file_get", p),
    store: (f) => {
      const id = `f-in-${++fileN}`;
      store.addFile({ id, conversationId: f.binding.conversationId ?? "", name: f.name, contentType: f.contentType, size: f.bytes.length, createdAt: clock.now().toISOString(), messageSeq: f.seq });
      bytes.set(id, f.bytes);
      return id;
    },
    on: isOn, audit: (kind, detail) => { audit.record({ kind, detail }, clock.now()); },
    now: () => clock.now().getTime(), quarantineDir: join(dir, "quarantine"), storedBytes: () => store.fileBytes(),
  });
  const filesOut = createChannelFilesOut({
    // server.ts: `() => undefined` until files out is wired; the binding's real settings here.
    settings: (b) => ch.filesOfBinding(b),
    manifestOut: (pid, cid) => ch.manifestFiles(pid, cid)?.out === true,
    manifestMaxBytes: (pid, cid) => ch.manifestFiles(pid, cid)?.maxBytes,
    file: (id) => store.file(id), read: (id) => bytes.get(id), holdsSecret: () => false,
    on: isOn, now: () => clock.now().getTime(), quarantineDir: join(dir, "quarantine"),
  });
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
    pluginInfo: (pid) => (names[pid] ? { name: names[pid]!, installId: pluginStore.installId(pid), channels: entries } : undefined),
    filesIn: (b, k, f, posted) => { filesIn.accept(b, k, f, posted); },
    filesRevoked: (bid) => { filesIn.revoke(bid); },
  });
  // The real plugin fetcher, as server.ts wires it; only the pinned request is the vendor's (no DNS, no sockets).
  const fetcher = pluginFetcher({
    audit, own: new Set<string>(), now: () => clock.now().getTime(), resolve: async () => ["93.184.216.34"], secretValue: () => undefined,
    request: async (_a, u, init) => vendor.http(u, init),
    saveSlot: (pid, ref) => filesIn.saveSlot(pid, ref),
    openFile: (pid, scope, ref) => filesOut.open(pid, scope, ref),
    // As server.ts:1883: the binding the plugin is answering for now.
    bindingScope: (pid) => host.bindingScope(pid),
  });
  const host = createPluginHost({
    notifier: createNotifier({ prefs, audit, now: clock.now }), prefs, store: pluginStore, audit, now: clock.now,
    serverKey: { load: () => Buffer.alloc(32, 7) }, processes: (spec) => inProcess(chats[spec.pluginId]!), channels: ch, fetcher,
  });
  const connectors: RouterConnectors = {
    offered: () => [], ticked: () => true, isPlugin: () => false, allowed: () => undefined,
    call: async () => { throw new Error("not a connector"); }, plugin: () => undefined,
  };
  const tools = createToolHandlers(memory, clock, (a, c, t, taint) => router.post(a, c, t, taint));
  router = createRouter({ store, delivery, memory, sessions, providers, clock, toolsFor: (ctx) => tools(ctx), audit, turns, connectors,
    channelGrant: (_c, b) => channels.get(PID, b)?.grant ?? channels.get(PID2, b)?.grant, onError: () => {} });
  const replies: ChannelReplies = createChannelReplies({
    channels, host, audit, now: () => clock.now().getTime(), redact: (s) => s, mark: () => {},
    files: filesOut, markFile: (cid, seq, fileId, m) => { store.setChannelFileMark?.(cid, seq, fileId, m); },
  });
  // server.ts's channel reply hook: an agent's new line answers the thread it is in. Files on the line go with it once slice 3 lands.
  const channelSeen = new Map<string, number>();
  const off = store.onEvent((_id, json) => {
    const e = JSON.parse(json) as { type?: string; message?: { conversationId: string; seq: number; senderId: string; senderRole: string; text: string; parentSeq?: number } };
    const m = e.type === "message" ? e.message : undefined;
    if (!m || m.senderRole !== "agent" || (channelSeen.get(m.conversationId) ?? 0) >= m.seq) return;
    channelSeen.set(m.conversationId, m.seq);
    queueMicrotask(() => {
      if (channels.inConversation(m.conversationId).length === 0) return;
      // tainted: false: a real turn answering a guest is tainted, and §6.1 refuses its files; see postAgentFile.
      replies.agentPosted({ conversationId: m.conversationId, seq: m.seq, threadSeq: m.parentSeq ?? m.seq, agentId: m.senderId, text: m.text,
        files: store.messageFileIds?.(m.conversationId, m.seq) ?? [], tainted: false });
    });
  });
  const close = () => { off(); for (const h of [memory, sessions, delivery, audit, turns, prefs] as unknown as Array<{ close(): void }>) h.close?.(); store.close(); };
  return { store, router, claude, audit, channels, ch, host, installed, replies, vendor, chats, close, filesIn, filesOut, bytes };
}

let w: ReturnType<typeof world>;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-1794e2e-")); n = 0; evN = 0; w = world(); });
afterEach(() => { w.close(); rmSync(dir, { recursive: true, force: true }); });

interface Bound { pid: string; bindingId: string; key: string; roomId: string; group: string }
/** Ada in two rooms, #support (acme-chat, group G1) and #support-b (chat-relay-two, group R1), both plugins running, tenant T1. */
async function setup() {
  const ada = w.store.createAgent({ name: "Ada", providerId: "claude", model: "m" });
  const a = w.store.createRoom({ title: "support", agentIds: [ada.id] });
  const bRoom = w.store.createRoom({ title: "support-b", agentIds: [ada.id] });
  if (a === "no-agent" || bRoom === "no-agent") throw new Error("no room");
  const bind = async (s: Shape, roomId: string, group: string): Promise<Bound> => {
    w.host.add(w.installed(s));
    await until(() => w.host.status?.(s.pid) === "running");
    w.ch.setTenants(s.pid, ["T1"], "owner");
    const made = w.ch.create(s.pid, {
      channelId: "groups", grant: "discuss", senders: "all", groupLabel: `Group ${group}`, conversationId: roomId, agentId: ada.id,
      tenant: "T1", group, secrets: { BOT_SECRET: TOKEN },
    }, "owner");
    return { pid: s.pid, bindingId: made.binding.bindingId, key: made.binding.hookAddress?.split("/").at(-1) ?? "", roomId, group };
  };
  const acme = await bind(ACME, a.id, "G1");
  const relay = await bind(RELAY, bRoom.id, "R1");
  return { ada, acme, relay };
}

/** A vendor event to a binding's hook address, as plugin-routes passes it (§3.4). */
async function hook(b: Bound, ev: VendorEvent): Promise<number> {
  const bound = w.ch.lookup(b.pid, "events", b.key);
  if (!bound) return 404;
  const headers = { "content-type": "application/json", "x-bot-token": TOKEN };
  const raw = Buffer.from(JSON.stringify(ev));
  const requestId = w.ch.openRequest(b.pid, "events", bound.bindingId, headers, raw);
  const r = await w.host.callPlugin(b.pid, "hook.request", { path: "events", headers, body: raw.toString("base64"), requestId, bindingRef: bound.bindingRef }) as { status: number };
  return r.status;
}
let evN = 0;
/** A guest's message in the binding's group, with files the vendor now serves; then the router left to settle. */
async function say(b: Bound, text: string, files: Array<{ name: string; bytes: Buffer; contentType?: string; size?: number }> = [], o: Partial<VendorEvent> = {}) {
  evN += 1;
  const shape = b.pid === PID ? ACME : RELAY;
  const df = files.map((f, i) => {
    const key = shape.key(evN * 10 + i);
    w.vendor.files.set(key, f.bytes);
    return { key, name: f.name, size: f.size ?? f.bytes.length, ...(f.contentType ? { contentType: f.contentType } : {}) };
  });
  const ev: VendorEvent = { event: `e-${evN}`, id: `v-${evN}`, tenant: "T1", group: b.group, from: "u1", name: "Sam", text, ...(df.length ? { files: df } : {}), ...o };
  const status = await hook(b, ev);
  await w.router.idle();
  return { ev, status, keys: df.map((f) => f.key) };
}
const lines = (roomId: string, role: string) => w.store.messages(roomId, {})!.filter((m) => m.senderRole === role);
/** Oldest first (`recent` is newest first). */
const auditOf = (kind: string) => w.audit.recent(500).filter((e) => e.kind === kind).map((e) => e.detail ?? "").reverse();
/** The binding's inbound file rows, newest guest line's last; the store has no state on a guest line's attachments. */
const rowsOf = (b: Bound) => { const r = w.filesIn.rows(b.bindingId); const seq = r.at(-1)?.seq; return r.filter((x) => x.seq === seq); };
const states = (b: Bound) => rowsOf(b).map((r) => r.state);
/** §8: an audit line never carries a file's name, a URL, a vendor key or a ref. */
function auditClean(names: readonly string[], keys: readonly string[]) {
  const all = w.audit.recent(500).map((e) => `${e.kind} ${e.detail ?? ""}`).join("\n");
  for (const s of [...names, ...keys, "https://"]) expect(all).not.toContain(s);
  // plugin.fetch lines name the host (their format before #1794); no file line does.
  const files = w.audit.recent(500).filter((e) => e.kind.startsWith("channel.file")).map((e) => e.detail ?? "").join("\n");
  for (const s of ["files.acme.example", "files.relay.example"]) expect(files).not.toContain(s);
  expect(all).not.toContain(TOKEN);
}

/** The owner's file ops (§4.3, §9): the settings PATCH is slice 2's. */
const ops = () => ({
  patch(pid: string, bid: string, p: { files: Partial<{ in: boolean; out: boolean; maxBytes: number; letIn: readonly string[] }> }, by: string) {
    w.ch.patch(pid, bid, p, by);
  },
  releaseHeld(_pid: string, bid: string, id: string, action: "let_in" | "deleted", by: string) {
    return action === "let_in" ? w.filesIn.letIn(bid, id, by) : w.filesIn.remove(bid, id, by);
  },
});

describe("#1794 §10.6 harness", () => {
  it("both plugins run in the same build, each answers its own room's group, and the vendor's file host sees nothing", async () => {
    const { ada, acme, relay } = await setup();
    w.claude.script([{ text: "Hi from support." }]);
    await say(acme, "@Ada hello");
    w.claude.script([{ text: "Hi from support-b." }]);
    await say(relay, "@Ada hello there");
    await until(() => w.vendor.in("G1").length === 1 && w.vendor.in("R1").length === 1);
    expect(w.vendor.in("G1").map((m) => m.text)).toEqual(["Hi from support."]);
    expect(w.vendor.in("R1").map((m) => m.text)).toEqual(["Hi from support-b."]);
    expect(lines(acme.roomId, "guest").map((m) => m.text)).toEqual(["@Ada hello"]);
    expect(lines(relay.roomId, "guest").map((m) => m.text)).toEqual(["@Ada hello there"]);
    expect(lines(relay.roomId, "agent").every((m) => m.senderId === ada.id)).toBe(true);
    expect(w.chats[PID]!.seen.replies[0]).toMatchObject({ group: "G1" });
    expect(w.chats[PID2]!.seen.replies[0]).toMatchObject({ group: "R1" });
    expect(w.vendor.requests).toEqual([]);
  });

  it("a made-up saveTo is refused save_used and a made-up fileRef file_scope, before the network", async () => {
    const { acme, relay } = await setup();
    await say(acme, "@Ada wake the plugin");
    await say(relay, "@Ada wake the plugin");
    for (const c of [w.chats[PID]!, w.chats[PID2]!]) {
      const s = c.shape;
      expect(await c.rawFetch({ url: s.fileUrl(s.key(1)), method: "GET", saveTo: "save-made-up" })).toBe("save_used");
      expect(await c.rawFetch(s.upload("G1", { fileRef: "file-made-up", name: "a.png", size: 1, contentType: "image/png" }) as Parameters<Orcie["fetch"]>[0])).toBe("file_scope");
    }
    expect(w.chats[PID]!.seen.fetchErrors).toEqual(["save_used", "file_scope"]);
    expect(w.chats[PID2]!.seen.fetchErrors).toEqual(["save_used", "file_scope"]);
    expect(w.vendor.requests).toEqual([]);
  });

  it("a plain fetch reaches the vendor's file host through the real fetcher, so the stand-in is wired", async () => {
    const { acme } = await setup();
    await say(acme, "@Ada wake the plugin");
    w.vendor.files.set("k-probe", BYTES.note);
    const r = await w.chats[PID]!.rawFetch({ url: ACME.fileUrl("k-probe"), method: "GET" });
    expect(r).toMatchObject({ status: 200, body: BYTES.note.toString("utf8") });
    expect(w.vendor.requests).toEqual([{ host: "files.acme.example", method: "GET", path: "/files/k-probe", bytes: 0 }]);
  });
});

describe("#1794 §0 file loop with the fake vendor (§10.6)", () => {
  itIf(SLICE2)("a photo and a PDF come in: scanning, then fetched into quarantine, checked and ready", async () => {
    const { acme } = await setup();
    w.claude.script([{ text: "Got them." }]);
    const { keys } = await say(acme, "@Ada here is the menu", [
      { name: "photo.png", bytes: BYTES.png, contentType: "image/png" },
      { name: "menu.pdf", bytes: BYTES.pdf, contentType: "application/pdf" },
    ]);
    const g = lines(acme.roomId, "guest").at(-1)!;
    expect(rowsOf(acme).map((r) => [r.name, r.seq])).toEqual([["photo.png", g.seq], ["menu.pdf", g.seq]]);
    await until(() => states(acme).every((s) => s === "ready"));
    const ready = rowsOf(acme);
    expect(ready.map((r) => [r.contentType, r.size])).toEqual([["image/png", BYTES.png.length], ["application/pdf", BYTES.pdf.length]]);
    for (const r of ready) expect(Buffer.compare(w.bytes.get(r.fileId!)!, r.contentType === "image/png" ? BYTES.png : BYTES.pdf)).toBe(0);
    // §3.2: one channel.file_get each, and the plugin's own GET to its vendor.
    expect(w.chats[PID]!.seen.fileGets.map((f) => f.key)).toEqual(keys);
    expect(w.vendor.requests.filter((r) => r.method === "GET").map((r) => r.path)).toEqual(keys.map((k) => `/files/${k}`));
    // §8: file_in ready lines and plugin.fetch save lines, with no names, keys or URLs.
    const fin = auditOf("channel.file_in");
    expect(fin).toHaveLength(2);
    // The two downloads run side by side, so either may settle first.
    fin.sort((x, y) => (x.includes("image/png") ? -1 : 1) - (y.includes("image/png") ? -1 : 1));
    expect(fin[0]).toMatch(new RegExp(`^${PID} ${acme.bindingId} \\S+ ${BYTES.png.length} image/png ready$`));
    expect(fin[1]).toMatch(new RegExp(`^${PID} ${acme.bindingId} \\S+ ${BYTES.pdf.length} application/pdf ready$`));
    expect(auditOf("plugin.fetch").filter((d) => / save \d+/.test(d))).toHaveLength(2);
    auditClean(["photo.png", "menu.pdf"], keys);
  });

  itIf(SLICE2)("an oversized file is refused too_large, deleted from quarantine at once, and the download stops at cap + 1", async () => {
    const { acme } = await setup();
    await say(acme, "@Ada a big one", [{ name: "huge.png", bytes: BYTES.big, contentType: "image/png" }]);
    await until(() => states(acme)[0] === "blocked" || states(acme)[0] === "failed");
    expect(rowsOf(acme)[0]!.fileId).toBeUndefined();
    expect(auditOf("channel.file_in").at(-1)).toMatch(new RegExp(`^${PID} ${acme.bindingId} \\S+ \\d+ \\S+ (blocked|failed) too_large$`));
    // A wrong claimed size is size_mismatch; the true size still never downloads past the binding cap (10 MB) + 1 byte.
    await say(acme, "@Ada a liar", [{ name: "liar.png", bytes: BYTES.big, contentType: "image/png", size: 2000 }]);
    await until(() => (auditOf("channel.file_in").at(-1) ?? "").includes("size_mismatch") || (auditOf("channel.file_in").at(-1) ?? "").includes("too_large"), 8000);
    expect(rowsOf(acme)[0]!.fileId).toBeUndefined();
    const saved = auditOf("plugin.fetch").map((d) => /save (\d+)/.exec(d)?.[1]).filter(Boolean).map(Number);
    expect(saved.every((b) => b <= 10 * MB + 1)).toBe(true);
  });

  itIf(SLICE2)("a zip is held for the owner; Let in moves it to the store as ready, audited with who", async () => {
    const { acme } = await setup();
    await say(acme, "@Ada the archive", [{ name: "files.zip", bytes: BYTES.zip, contentType: "application/zip" }]);
    await until(() => states(acme)[0] === "held");
    const held = rowsOf(acme)[0]!;
    expect(held.fileId).toBeUndefined();
    expect(auditOf("channel.file_in").at(-1)).toMatch(new RegExp(`^${PID} ${acme.bindingId} \\S+ ${BYTES.zip.length} application/zip held$`));
    await ops().releaseHeld(PID, acme.bindingId, held.id!, "let_in", "owner");
    await until(() => states(acme)[0] === "ready");
    expect(Buffer.compare(w.bytes.get(rowsOf(acme)[0]!.fileId!)!, BYTES.zip)).toBe(0);
    expect(auditOf("channel.file_release").at(-1)).toMatch(new RegExp(`^${PID} ${acme.bindingId} ${held.id} let_in`));
    expect(auditOf("channel.file_release").at(-1)).toContain("owner");
  });

  itIf(SLICE3)("a file goes out with files out on (multipart POST), and is refused files_off with it off; the text still goes", async () => {
    const { acme } = await setup();
    w.claude.script([{ text: "Here is the photo back." }]);
    await say(acme, "@Ada send me the photo", [{ name: "photo.png", bytes: BYTES.png, contentType: "image/png" }]);
    await until(() => states(acme)[0] === "ready");
    const file = rowsOf(acme)[0]!.fileId!;
    // Off by default (§2): the reply text goes, the file is refused files_off and marked "not sent".
    await postAgentFile(acme, file);
    await until(() => auditOf("channel.file_out").some((d) => d.endsWith("refused files_off")));
    expect(w.vendor.uploads).toEqual([]);
    // The owner turns files out on; the next share goes as one multipart POST with the file's bytes.
    await ops().patch(PID, acme.bindingId, { files: { out: true } }, "owner");
    await postAgentFile(acme, file);
    await until(() => w.vendor.uploads.length === 1);
    expect(w.vendor.uploads[0]).toMatchObject({ host: "files.acme.example", method: "POST", path: "/upload" });
    expect(w.vendor.uploads[0]!.body.includes(BYTES.png.subarray(0, 8))).toBe(true);
    expect(auditOf("channel.file_out").at(-1)).toMatch(new RegExp(`^${PID} ${acme.bindingId} ${acme.roomId} \\d+ \\S+ ${BYTES.png.length} ok$`));
    expect(auditOf("plugin.fetch").some((d) => / file \d+/.test(d))).toBe(true);
    auditClean(["photo.png"], []);
  });

  itIf(SLICE3)("a file from another room (#support-b) is never offered: refused not_bound_room, nothing uploads", async () => {
    const { acme, relay } = await setup();
    await ops().patch(PID, acme.bindingId, { files: { out: true } }, "owner");
    await say(relay, "@Ada a photo in support-b", [{ name: "b.png", bytes: BYTES.png, contentType: "image/png" }]);
    await until(() => states(relay)[0] === "ready");
    const other = rowsOf(relay)[0]!.fileId!;
    await say(acme, "@Ada hello");
    // A turn can't attach another room's file (the store refuses bad-attachment), so the line names it to the reply directly.
    const guest = lines(acme.roomId, "guest").at(-1)!;
    w.replies.agentPosted({ conversationId: acme.roomId, seq: guest.seq + 1, threadSeq: guest.parentSeq ?? guest.seq,
      agentId: w.store.conversation(acme.roomId)!.memberIds[0]!, text: "Here you go.", files: [other], tainted: false });
    await until(() => auditOf("channel.file_out").some((d) => d.endsWith("refused not_bound_room")));
    expect(w.vendor.uploads).toEqual([]);
    expect(w.chats[PID]!.seen.replyFiles).toEqual([]);
  });

  itIf(SLICE3)("revoke mid-download: the download is cut within 5 s, quarantine emptied, the queued file out dropped revoked", async () => {
    const { acme } = await setup();
    await ops().patch(PID, acme.bindingId, { files: { out: true } }, "owner");
    await say(acme, "@Ada first", [{ name: "photo.png", bytes: BYTES.png, contentType: "image/png" }]);
    await until(() => states(acme)[0] === "ready");
    const file = rowsOf(acme)[0]!.fileId!;
    // A slow download in flight, and a file out queued behind it.
    w.vendor.stall = { key: ACME.key((evN + 1) * 10), started: false, aborted: false };
    void say(acme, "@Ada second", [{ name: "slow.pdf", bytes: Buffer.concat([BYTES.pdf, Buffer.alloc(2 * MB, 1)]), contentType: "application/pdf" }]);
    await until(() => w.vendor.stall!.started);
    // The reply with the file reaches the plugin and waits there, before its upload.
    let release!: () => void;
    w.chats[PID]!.seen.hold = new Promise<void>((r) => { release = r; });
    await postAgentFile(acme, file);
    await until(() => w.chats[PID]!.seen.held === 1);
    await w.ch.revoke(PID, acme.bindingId, "owner");
    w.replies.revoke(PID, acme.bindingId, "owner"); // files in is told by the chat channels' filesRevoked
    await until(() => states(acme)[0] === "failed");
    release();
    expect(auditOf("channel.file_in").at(-1)).toMatch(/ failed revoked$/);
    expect((() => { try { return readdirSync(join(dir, "quarantine")); } catch { return []; } })()).not.toContain(acme.bindingId);
    expect(auditOf("channel.file_out").some((d) => d.endsWith("dropped revoked"))).toBe(true);
    expect(w.vendor.uploads).toEqual([]);
    // §7: the running GET is cut within 5 s. The save slot has no abort signal (plugin-fetch.ts:63) and files-in's revoke
    // (channel-files-in.ts:311) doesn't reach the fetch, so the vendor stream stays open.
    await until(() => w.vendor.stall!.aborted, 5000);
  });

  itIf(SLICE2 && SLICE3)("chat-relay-two bound to #support-b: a photo in and a file out (one bodyFile PUT), same core path", async () => {
    const { relay } = await setup();
    await ops().patch(PID2, relay.bindingId, { files: { out: true } }, "owner");
    w.claude.script([{ text: "Thanks." }]);
    const { keys } = await say(relay, "@Ada a photo", [{ name: "shot.png", bytes: BYTES.png, contentType: "image/png" }]);
    await until(() => states(relay)[0] === "ready");
    expect(w.vendor.requests.filter((r) => r.method === "GET")).toEqual([{ host: "files.relay.example", method: "GET", path: `/v2/blobs/${encodeURIComponent(keys[0]!)}/content`, bytes: 0 }]);
    const file = rowsOf(relay)[0]!.fileId!;
    await postAgentFile(relay, file);
    await until(() => w.vendor.uploads.length === 1);
    expect(w.vendor.uploads[0]).toMatchObject({ host: "files.relay.example", method: "PUT", path: "/v2/rooms/R1/blobs/shot.png" });
    expect(Buffer.compare(w.vendor.uploads[0]!.body, BYTES.png)).toBe(0);
    expect(auditOf("channel.file_in").at(-1)).toMatch(new RegExp(`^${PID2} ${relay.bindingId} \\S+ ${BYTES.png.length} image/png ready$`));
    expect(auditOf("channel.file_out").at(-1)).toMatch(new RegExp(`^${PID2} ${relay.bindingId} ${relay.roomId} \\d+ \\S+ ${BYTES.png.length} ok$`));
    auditClean(["shot.png"], keys);
  });
});

/**
 * A member turn's answer that shares a file in the routed thread (§0 step 5, §6.1): the stored file is copied onto a new agent line
 * in the bound room (`attachmentIds`), and the reply hook takes the line and its file ids to the binding.
 */
async function postAgentFile(b: Bound, fileId: string) {
  const guest = lines(b.roomId, "guest").at(-1)!;
  const ada = w.store.conversation(b.roomId)!.memberIds[0]!;
  const src = w.store.file(fileId)!;
  const id = `f-out-${fileId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  w.store.addFile({ id, conversationId: b.roomId, name: src.name, contentType: src.contentType, size: src.size, createdAt: clock.now().toISOString() });
  w.bytes.set(id, w.bytes.get(fileId)!);
  const r = w.store.append({ conversationId: b.roomId, senderId: ada, senderName: "Ada", senderRole: "agent", text: "Here you go.",
    parentSeq: guest.parentSeq ?? guest.seq, attachmentIds: [id] });
  if (r.status !== "created") throw new Error(`agent post: ${r.status}`);
  await w.router.idle();
}
