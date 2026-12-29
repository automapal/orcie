// #1601 slice 2 [automapal-orcie-be-3]: the plugin host's side of a plugin tool (docs/design/plugin-agent-ports.md §4.3, §4.5):
// `register {port:"tools"}` only for a manifest tool, `tool.call {name, input, call:{agent, person?, thread?}}` to a live run that
// registered it, `thread` only for a thread the install started, and the send_reply guards (not_origin, reply_limited).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PLUGIN_AGENT_LIMITS } from "@orcie/contract";
import { createNotifier } from "../../src/domain/notifications.js";
import { createPluginHost, type InstalledPlugin, type PluginMessagesDeps } from "../../src/domain/plugin-host.js";
import { PluginRpcError } from "../../src/domain/plugin-rpc.js";
import { openSqlitePlugins } from "../../src/adapters/sqlite-plugins.js";
import { openSqliteNotificationPrefs } from "../../src/adapters/sqlite-notification-prefs.js";
import type { PluginProcess, PluginProcessSpec } from "../../src/ports.js";

type Msg = Record<string, unknown> & { result?: Record<string, unknown>; error?: { data?: { code?: string } } };

/** Registers `alerts` and its tools on initialize, then says ready; answers `tool.call` with `{text:"sent"}` and keeps the params. */
class FakePlugin implements PluginProcess {
  private out?: (c: string) => void;
  private exit?: (c: number | null) => void;
  private next = 1;
  private waiting = new Map<number, (m: Msg) => void>();
  readonly calls: Array<Record<string, unknown>> = [];
  readonly registered: Array<string | undefined> = [];
  constructor(readonly spec: PluginProcessSpec, private readonly tools: string[]) {}
  write(line: string) {
    const m = JSON.parse(line) as Msg;
    if (typeof m.method === "string") {
      if (m.method === "tool.call") this.calls.push(m.params as Record<string, unknown>);
      this.send({ jsonrpc: "2.0", id: m.id, result: m.method === "tool.call" ? { text: "sent" } : {} });
      if (m.method === "initialize") void (async () => {
        await this.call("register", { port: "messages", id: "alerts" });
        for (const name of this.tools) this.registered.push((await this.call("register", { port: "tools", name })).error?.data?.code);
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
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
const settle = async () => { for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r)); };
const ROOM = "c-room";

function setup(tools = ["send_reply", "made_up"]) {
  dir = mkdtempSync(join(tmpdir(), "orcie-1601tools-"));
  const prefs = openSqliteNotificationPrefs(dir, "w1");
  const audit = { record: () => {}, recent: () => [] } as never;
  let clock = Date.parse("2026-12-28T10:00:00Z");
  const now = () => new Date(clock);
  const store = openSqlitePlugins(dir, "w1");
  let seqs = 0;
  const messages: PluginMessagesDeps = {
    canPost: (cid) => cid === ROOM, isThread: () => true, checkText: () => undefined, personIds: () => [],
    post: () => ++seqs,
  };
  const procs: FakePlugin[] = [];
  const host = createPluginHost({
    notifier: createNotifier({ prefs, audit, now }), prefs, store, audit, now, serverKey: { load: () => Buffer.alloc(32, 7) }, messages,
    processes: (spec) => { const p = new FakePlugin(spec, tools); procs.push(p); return p; },
  });
  const plugin: InstalledPlugin = {
    pluginId: "acme-chat", packageDir: "/srv/plugins/acme-chat", entry: "index.js", name: "Acme Chat",
    grants: { ports: { messages: [{ id: "alerts", label: "Alerts", as: ["self"] }] }, net: [], secrets: [], people: [] as never },
    tools: [{ name: "send_reply", label: "write", description: "Replies in the thread", inputSchema: { type: "object" } },
      { name: "unregistered", label: "read", description: "Never registered", inputSchema: { type: "object" } }],
  };
  host.add(plugin);
  store.setTarget("acme-chat", "alerts", { conversationId: ROOM, asMember: false });
  const post = async () => (await procs.at(-1)!.call("messages.post", { entry: "alerts", text: "build red" })).result as { seq: number; thread: string };
  const code = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return e instanceof PluginRpcError ? e.code : String(e); } };
  return { host, procs, post, code, tick: (ms: number) => { clock += ms; } };
}

describe("#1601 slice 2: plugin tools in the host (§4.3, §4.5)", () => {
  it("takes a tools register only for a manifest tool, and calls only a registered one on a live run", async () => {
    const s = setup();
    await settle();
    expect(s.procs[0]!.registered).toEqual([undefined, "not_granted"]);
    expect(await s.code(s.host.callTool("acme-chat", "unregistered", {}, { agentId: "a-1" }))).toBe("stopped");
    expect(await s.code(s.host.callTool("acme-chat", "made_up", {}, { agentId: "a-1" }))).toBe("stopped");
    expect(await s.code(s.host.callTool("nope", "send_reply", {}, { agentId: "a-1" }))).toBe("stopped");
    expect(await s.host.callTool("acme-chat", "send_reply", { text: "hi" }, { agentId: "a-1" })).toEqual({ text: "sent" });
    const c = s.procs[0]!.calls;
    expect(c).toHaveLength(1);
    expect(c[0]).toEqual({ name: "send_reply", input: { text: "hi" }, call: { agent: expect.stringMatching(/^[A-Za-z0-9_-]{20,}$/) } });
    expect(JSON.stringify(c[0])).not.toContain("a-1"); // the agent is a ref, never its id
    s.host.disable("acme-chat");
    expect(await s.code(s.host.callTool("acme-chat", "send_reply", {}, { agentId: "a-1" }))).toBe("stopped");
  });

  it("sends `thread` only for a thread the install started, as the post's own `${seq}.<ref>`", async () => {
    const s = setup();
    await settle();
    const p = await s.post();
    await s.host.callTool("acme-chat", "send_reply", {}, { agentId: "a-1", conversationId: ROOM, threadSeq: p.seq });
    await s.host.callTool("acme-chat", "send_reply", {}, { agentId: "a-1", conversationId: ROOM, threadSeq: p.seq + 50 });
    await s.host.callTool("acme-chat", "send_reply", {}, { agentId: "a-1", conversationId: "c-elsewhere", threadSeq: p.seq });
    const c = s.procs[0]!.calls.map((x) => (x.call as { thread?: string }).thread);
    expect(c).toEqual([p.thread, undefined, undefined]);
    expect(p.thread).toMatch(new RegExp(`^${p.seq}\\.`));
  });

  it("a reply (the own-replies tick): not_origin outside its own thread; 5 a thread in 10 minutes, then reply_limited", async () => {
    const s = setup();
    await settle();
    const p = await s.post();
    const reply = (seq: number) => s.code(s.host.callTool("acme-chat", "send_reply", {}, { agentId: "a-1", conversationId: ROOM, threadSeq: seq, reply: true }));
    expect(await reply(p.seq + 50)).toBe("not_origin");
    expect(await s.code(s.host.callTool("acme-chat", "send_reply", {}, { agentId: "a-1", reply: true }))).toBe("not_origin");
    expect(PLUGIN_AGENT_LIMITS.repliesPerThread).toBe(5);
    for (let i = 0; i < 5; i++) expect(await reply(p.seq)).toBe("ok");
    expect(await reply(p.seq)).toBe("reply_limited");
    // Another of its threads has its own window.
    const q = await s.post();
    expect(await reply(q.seq)).toBe("ok");
    s.tick(PLUGIN_AGENT_LIMITS.replyWindowMs);
    expect(await reply(p.seq)).toBe("ok");
    expect(s.procs[0]!.calls).toHaveLength(7); // the refused ones never reached the plugin
  });

  it("caps replies at 200 a day across threads", async () => {
    const s = setup();
    await settle();
    expect(PLUGIN_AGENT_LIMITS.repliesPerDay).toBe(200);
    let n = 0;
    for (let t = 0; t < 40; t++) {
      s.tick(3_000); // under the 30 posts a minute
      const p = await s.post();
      for (let i = 0; i < 5; i++) if (await s.code(s.host.callTool("acme-chat", "send_reply", {}, { agentId: "a-1", conversationId: ROOM, threadSeq: p.seq, reply: true })) === "ok") n++;
    }
    expect(n).toBe(200);
    const p = await s.post();
    expect(await s.code(s.host.callTool("acme-chat", "send_reply", {}, { agentId: "a-1", conversationId: ROOM, threadSeq: p.seq, reply: true }))).toBe("reply_limited");
    s.tick(86_400_000);
    expect(await s.code(s.host.callTool("acme-chat", "send_reply", {}, { agentId: "a-1", conversationId: ROOM, threadSeq: p.seq, reply: true }))).toBe("ok");
  });
});
