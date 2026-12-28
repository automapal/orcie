// #1601 slice 2 [automapal-orcie-be-2]: a plugin's `messages.post` (docs/design/plugin-agent-ports.md §3): a target per entry, who a
// post is from, threads by threadRef, idempotency keys, the per-plugin limits and the audit. A fake process stands in for the container
// and fake rooms for the store; the server-level wiring (route, tainted storage, room delete) is in 1601-messages-post-server.test.ts.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLUGIN_AGENT_LIMITS } from "@orcie/contract";
import { createNotifier } from "../../src/domain/notifications.js";
import { createPluginHost, type InstalledPlugin, type PluginMessagesDeps } from "../../src/domain/plugin-host.js";
import { openSqlitePlugins } from "../../src/adapters/sqlite-plugins.js";
import { openSqliteNotificationPrefs } from "../../src/adapters/sqlite-notification-prefs.js";
import type { AuditEvent, PluginProcess, PluginProcessSpec } from "../../src/ports.js";

type Msg = Record<string, unknown> & { result?: Record<string, unknown>; error?: { data?: Record<string, unknown> & { code?: string } } };

/** A plugin that registers its `messages` entries on initialize, then says ready. */
class FakePlugin implements PluginProcess {
  private out?: (c: string) => void;
  private exit?: (c: number | null) => void;
  private next = 1;
  private waiting = new Map<number, (m: Msg) => void>();
  constructor(readonly spec: PluginProcessSpec, private readonly entries: string[]) {}
  write(line: string) {
    const m = JSON.parse(line) as Msg;
    if (typeof m.method === "string") {
      this.send({ jsonrpc: "2.0", id: m.id, result: {} });
      if (m.method === "initialize") void (async () => {
        for (const id of this.entries) await this.call("register", { port: "messages", id });
        await this.call("ready", {});
      })();
    } else this.waiting.get(m.id as number)?.(m);
  }
  private send(m: object) { this.out?.(`${JSON.stringify(m)}\n`); }
  call(method: string, params: unknown): Promise<Msg> {
    const id = this.next++;
    return new Promise((ok) => { this.waiting.set(id, ok); this.send({ jsonrpc: "2.0", id, method, params }); });
  }
  onStdout(cb: (c: string) => void) { this.out = cb; }
  onStderr() {}
  onExit(cb: (c: number | null) => void) { this.exit = cb; }
  kill() { this.exit?.(null); }
}

let dir = "";
beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); });
afterEach(() => { vi.useRealTimers(); if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

const ROOM = "c-room", OTHER = "c-other";
type Posted = Parameters<PluginMessagesDeps["post"]>[0];

function setup(opts: { register?: string[]; people?: string[]; asMember?: boolean; name?: string } = {}) {
  dir = mkdtempSync(join(tmpdir(), "orcie-1601post-"));
  const prefs = openSqliteNotificationPrefs(dir, "w1");
  const lines: string[] = [];
  const audit = { record: (e: AuditEvent) => { if (e.kind.startsWith("plugin.message")) lines.push(`${e.kind} ${e.detail}`); }, recent: () => [] } as never;
  let clock = Date.parse("2026-12-28T10:00:00Z");
  const now = () => new Date(clock);
  const store = openSqlitePlugins(dir, "w1");
  // The fake rooms: ROOM and OTHER are rooms; "p-member" may post in ROOM only, "p-guest" nowhere.
  const posted: Posted[] = [];
  const tops = new Set<string>();
  const messages: PluginMessagesDeps = {
    canPost: (cid, pid) => [ROOM, OTHER].includes(cid) && (pid === undefined || (pid === "p-member" && cid === ROOM)),
    isThread: (cid, seq) => tops.has(`${cid}#${seq}`),
    checkText: (t) => (t.includes("sk-test-FAKE") ? "holds_secret" : undefined),
    personIds: () => ["p-member", "p-guest"],
    post: (m) => {
      posted.push(m);
      const seq = posted.length;
      if (m.parentSeq === undefined) tops.add(`${m.conversationId}#${seq}`);
      return seq;
    },
  };
  const procs: FakePlugin[] = [];
  const host = createPluginHost({
    notifier: createNotifier({ prefs, audit, now }), prefs, store, audit, now, serverKey: { load: () => Buffer.alloc(32, 7) }, messages,
    processes: (spec) => { const p = new FakePlugin(spec, opts.register ?? ["alerts"]); procs.push(p); return p; },
  });
  const plugin: InstalledPlugin = {
    pluginId: "acme-chat", packageDir: "/srv/plugins/acme-chat", entry: "index.js", name: opts.name ?? "Acme  Chat",
    grants: {
      ports: { messages: [{ id: "alerts", label: "Alerts", as: ["self", "member"] }, { id: "quiet", label: "Quiet", as: ["self"] }] },
      net: [], secrets: [], people: (opts.people ?? ["link"]) as never,
    },
  };
  host.add(plugin);
  const post = async (params: Record<string, unknown>) => {
    const m = await procs.at(-1)!.call("messages.post", params);
    return m.error ? { code: m.error.data?.code, ...(m.error.data?.retryAfterMs !== undefined ? { retryAfterMs: m.error.data.retryAfterMs } : {}) } : m.result;
  };
  const target = (entry = "alerts", t: { conversationId: string; parentSeq?: number; asMember?: boolean } = { conversationId: ROOM }) =>
    store.setTarget("acme-chat", entry, { conversationId: t.conversationId, ...(t.parentSeq !== undefined ? { parentSeq: t.parentSeq } : {}), asMember: t.asMember ?? opts.asMember ?? true });
  const tick = (ms: number) => { clock += ms; };
  return { host, store, post, target, posted, lines, tick, plugin };
}

describe("#1601 slice 2: messages.post (§3)", () => {
  it("refuses an entry not granted or not registered, and one with no target, auditing the code but not the plugin's string", async () => {
    const s = setup({ register: ["alerts"] });
    await settle();
    expect(await s.post({ entry: "made-up", text: "hi" })).toEqual({ code: "not_granted" });
    expect(await s.post({ entry: "quiet", text: "hi" })).toEqual({ code: "not_granted" }); // granted, never registered
    expect(await s.post({ entry: "alerts", text: "hi" })).toEqual({ code: "no_target" });
    // A target the rooms no longer take (a mirror, a DM, gone) is no target either.
    s.target("alerts", { conversationId: "c-mirror" });
    expect(await s.post({ entry: "alerts", text: "hi" })).toEqual({ code: "no_target" });
    expect(s.lines).toEqual([
      "plugin.message acme-chat ? refused not_granted", "plugin.message acme-chat quiet refused not_granted",
      "plugin.message acme-chat alerts refused no_target", "plugin.message acme-chat alerts refused no_target",
    ]);
    expect(await s.post({ entry: "alerts", text: "  " })).toEqual({ code: "bad_params" });
    expect(await s.post({ entry: "alerts", text: "hi", key: "" })).toEqual({ code: "bad_key" });
    expect(await s.post({ entry: "alerts", text: "hi", key: "k".repeat(PLUGIN_AGENT_LIMITS.postKeyChars + 1) })).toEqual({ code: "bad_key" });
    expect(s.posted).toEqual([]);
  });

  it("checks the text like a member's post: too_long past 8000 characters, holds_secret by the member check", async () => {
    const s = setup();
    await settle();
    s.target();
    expect(PLUGIN_AGENT_LIMITS.postTextChars).toBe(8000);
    expect(await s.post({ entry: "alerts", text: "x".repeat(8001) })).toEqual({ code: "too_long" });
    expect(await s.post({ entry: "alerts", text: "key sk-test-FAKE here" })).toEqual({ code: "holds_secret" });
    expect(s.lines).toEqual(["plugin.message acme-chat alerts refused too_long", "plugin.message acme-chat alerts refused holds_secret"]);
    expect(await s.post({ entry: "alerts", text: "x".repeat(8000) })).toMatchObject({ seq: 1 });
  });

  it("posts as itself: plugin:<id>:<install prefix>, named by the manifest, marked viaPlugin, and audited without the text", async () => {
    const s = setup();
    await settle();
    s.target();
    const r = await s.post({ entry: "alerts", text: "build green" });
    expect(r).toMatchObject({ seq: 1, thread: expect.stringMatching(/^1\.[A-Za-z0-9_-]+$/) });
    expect(s.posted).toEqual([{
      conversationId: ROOM, text: "build green", senderId: `plugin:acme-chat:${s.store.installId("acme-chat").slice(0, 8)}`,
      senderName: "Acme Chat", viaPlugin: "acme-chat", viaPluginName: "Acme Chat",
    }]);
    expect(s.lines).toEqual([`plugin.message acme-chat alerts ${ROOM} ok as self`]);
  });

  it("posts as a linked person who may post in the room; refuses not_linked, not_member, and an entry or target without as-member", async () => {
    const s = setup({ register: ["alerts", "quiet"] });
    await settle();
    s.target();
    const member = s.host.personRef("acme-chat", "p-member"), guest = s.host.personRef("acme-chat", "p-guest");
    expect(await s.post({ entry: "alerts", text: "hi", as: member })).toEqual({ code: "not_linked" });
    s.store.setLink("acme-chat", "dm", member);
    s.store.setLink("acme-chat", "dm", guest);
    expect(await s.post({ entry: "alerts", text: "hi", as: "not-a-ref" })).toEqual({ code: "not_linked" });
    expect(await s.post({ entry: "alerts", text: "hi", as: guest })).toEqual({ code: "not_member" });
    expect(await s.post({ entry: "alerts", text: "hi", as: member })).toMatchObject({ seq: 1 });
    expect(s.posted[0]).toMatchObject({ senderId: "p-member", personId: "p-member", viaPlugin: "acme-chat" });
    expect(s.lines.at(-1)).toBe(`plugin.message acme-chat alerts ${ROOM} ok as p-member`);
    expect(s.lines.join("\n")).not.toContain(member);
    // The entry must allow "member", the target must have been set with as-member, and the plugin must hold people: link.
    s.target("quiet");
    expect(await s.post({ entry: "quiet", text: "hi", as: member })).toEqual({ code: "not_granted" }); // "quiet" is self only
    s.target("alerts", { conversationId: ROOM, asMember: false });
    expect(await s.post({ entry: "alerts", text: "hi", as: member })).toEqual({ code: "not_granted" });
  });

  it("an install without people: link can't post as anyone", async () => {
    const s = setup({ people: [] });
    await settle();
    s.target();
    const member = s.host.personRef("acme-chat", "p-member");
    s.store.setLink("acme-chat", "dm", member);
    expect(await s.post({ entry: "alerts", text: "hi", as: member })).toEqual({ code: "not_granted" });
  });

  it("answers a threadRef that replies into the thread; one for another thread, another room or made up is bad_thread", async () => {
    const s = setup();
    await settle();
    s.target();
    const first = (await s.post({ entry: "alerts", text: "deploy started" })) as { thread: string; seq: number };
    const reply = (await s.post({ entry: "alerts", text: "deploy done", thread: first.thread })) as { thread: string; seq: number };
    expect(reply).toEqual({ thread: first.thread, seq: 2 });
    expect(s.posted[1]).toMatchObject({ parentSeq: 1 });
    expect(await s.post({ entry: "alerts", text: "x", thread: "1.forged" })).toEqual({ code: "bad_thread" });
    expect(await s.post({ entry: "alerts", text: "x", thread: "nope" })).toEqual({ code: "bad_thread" });
    expect(await s.post({ entry: "alerts", text: "x", thread: `2${first.thread.slice(1)}` })).toEqual({ code: "bad_thread" });
    // The same ref after the target moves to another room doesn't reach the first room.
    s.target("alerts", { conversationId: OTHER });
    expect(await s.post({ entry: "alerts", text: "x", thread: first.thread })).toEqual({ code: "bad_thread" });
    // A target that is a thread: every post goes into it, and only that thread's ref is taken.
    s.target("alerts", { conversationId: ROOM, parentSeq: 1 });
    expect(await s.post({ entry: "alerts", text: "in thread" })).toEqual({ thread: first.thread, seq: 3 });
    expect(s.posted[2]).toMatchObject({ parentSeq: 1 });
    expect(await s.post({ entry: "alerts", text: "again", thread: first.thread })).toEqual({ thread: first.thread, seq: 4 });
  });

  it("a key answers its first post again without posting, for 24 hours", async () => {
    const s = setup();
    await settle();
    s.target();
    const a = await s.post({ entry: "alerts", text: "once", key: "evt-1" });
    expect(await s.post({ entry: "alerts", text: "once", key: "evt-1" })).toEqual(a);
    expect(s.posted).toHaveLength(1);
    expect(s.lines.at(-1)).toBe("plugin.message acme-chat alerts duplicate");
    s.tick(PLUGIN_AGENT_LIMITS.postKeyTtlMs + 1);
    expect(await s.post({ entry: "alerts", text: "once", key: "evt-1" })).toMatchObject({ seq: 2 });
  });

  it("limits 10 a minute in one thread and 30 a minute in all, with retryAfterMs, auditing the first refusal and then the count", async () => {
    const s = setup();
    await settle();
    s.target();
    const first = (await s.post({ entry: "alerts", text: "t0" })) as { thread: string };
    for (let i = 1; i < 10; i++) expect(await s.post({ entry: "alerts", text: `t${i}`, thread: first.thread })).toMatchObject({ seq: i + 1 });
    s.tick(1000);
    expect(await s.post({ entry: "alerts", text: "over", thread: first.thread })).toEqual({ code: "rate_limited", retryAfterMs: 59_000 });
    expect(s.lines.at(-1)).toBe("plugin.message.limited acme-chat alerts 1");
    // New threads still go, up to 30 posts in the minute.
    for (let i = 10; i < 30; i++) expect(await s.post({ entry: "alerts", text: `n${i}` })).toMatchObject({ seq: i + 1 });
    expect(await s.post({ entry: "alerts", text: "over" })).toEqual({ code: "rate_limited", retryAfterMs: 59_000 });
    expect(await s.post({ entry: "alerts", text: "over" })).toMatchObject({ code: "rate_limited" });
    const limited = s.lines.filter((l) => l.startsWith("plugin.message.limited"));
    expect(limited).toEqual(["plugin.message.limited acme-chat alerts 1"]);
    expect(s.lines.filter((l) => l.includes("refused rate_limited"))).toEqual([]);
    // After the minute, the count of that minute's refusals is audited on the next call, and posts go again.
    s.tick(60_000);
    expect(await s.post({ entry: "alerts", text: "later" })).toMatchObject({ seq: 31 });
    expect(s.lines.filter((l) => l.startsWith("plugin.message.limited"))).toEqual(["plugin.message.limited acme-chat alerts 1", "plugin.message.limited acme-chat alerts 3"]);
    expect(s.posted).toHaveLength(31);
  });

  it("remove drops the install's targets, threads and keys", async () => {
    const s = setup();
    await settle();
    s.target();
    const r = (await s.post({ entry: "alerts", text: "a", key: "k1" })) as { seq: number };
    expect(s.store.hasThread("acme-chat", ROOM, r.seq)).toBe(true);
    s.host.remove("acme-chat");
    expect(s.store.targets("acme-chat").size).toBe(0);
    expect(s.store.hasThread("acme-chat", ROOM, r.seq)).toBe(false);
    expect(s.store.keyGet("acme-chat", "k1", Date.parse("2026-12-28T10:00:00Z"), PLUGIN_AGENT_LIMITS.postKeyTtlMs)).toBeUndefined();
  });

  it("without the rooms wired, messages.post answers not_implemented", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-1601post-"));
    const prefs = openSqliteNotificationPrefs(dir, "w1");
    const audit = { record: () => {}, recent: () => [] } as never;
    const now = () => new Date();
    const procs: FakePlugin[] = [];
    const host = createPluginHost({
      notifier: createNotifier({ prefs, audit, now }), prefs, store: openSqlitePlugins(dir, "w1"), audit, now,
      serverKey: { load: () => Buffer.alloc(32, 7) }, processes: (spec) => { const p = new FakePlugin(spec, []); procs.push(p); return p; },
    });
    host.add({ pluginId: "acme-chat", packageDir: "/p", entry: "index.js", grants: { ports: {}, net: [], secrets: [], people: [] } });
    await settle();
    const m = await procs[0]!.call("messages.post", { entry: "alerts", text: "hi" });
    expect(m.error?.data?.code).toBe("not_implemented");
  });
});
