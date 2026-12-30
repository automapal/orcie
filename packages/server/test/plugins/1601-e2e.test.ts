// #1601 slice 5 [automapal-orcie-be-2]: the e2e of docs/design/plugin-agent-ports.md §8 item 5. A signed test plugin with
// hooks, messages, notify and sign-in goes through the §0 loop on the real server (the vendor calls the hook, the plugin posts
// into the room, the agent's turn wakes tainted and replies), then is removed: nothing in §5's Remove column is left, while the
// room's history and the audit stay. The second case adds the tool step (§0 step 4, §4): the woken turn answers through
// `mcp__acme-chat__send_reply` without asking, and remove takes the tool from the agent and denies its pending approval.
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { encodeSignatureFile, signPackage } from "@orcie/plugin-sdk";
import type { PluginToolDecl } from "@orcie/contract";
import { openSqliteMcpConnectors } from "../../src/adapters/sqlite-mcp-connectors.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import type { PluginProcess, PluginProcessSpec } from "../../src/ports.js";

// ---- a tiny ustar writer (as in 1440-s6) ----
const enc = new TextEncoder();
function header(name: string, size: number, type = "0"): Uint8Array {
  const h = new Uint8Array(512);
  const put = (off: number, s: string) => h.set(enc.encode(s), off);
  const oct = (n: number, len: number) => n.toString(8).padStart(len - 1, "0");
  put(0, name); put(100, oct(0o600, 8)); put(108, oct(0, 8)); put(116, oct(0, 8)); put(124, oct(size, 12)); put(136, oct(0, 12));
  h[156] = type.charCodeAt(0); put(257, "ustar"); put(263, "00");
  for (let i = 148; i < 156; i++) h[i] = 0x20;
  let sum = 0; for (const x of h) sum += x;
  put(148, `${oct(sum, 7)}\0`);
  return h;
}
function tar(files: Array<[string, string | null]>): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const [name, data] of files) {
    if (data === null) { parts.push(header(name, 0, "5")); continue; }
    const b = enc.encode(data);
    parts.push(header(name, b.length));
    const padded = new Uint8Array(Math.ceil(b.length / 512) * 512); padded.set(b); parts.push(padded);
  }
  parts.push(new Uint8Array(1024));
  return Buffer.concat(parts);
}
const SEND: PluginToolDecl = { name: "send_reply", label: "write", description: "Replies in the thread", inputSchema: { type: "object" } };
const manifestOf = (tools: PluginToolDecl[] = []) => ({
  id: "acme-chat", name: "Acme Chat", version: "1.0.0", author: "Acme", orcieApi: "^1", entry: "dist/main.js", runtime: "node20",
  ports: {
    signin: [{ id: "main", label: "Acme" }], notify: [{ id: "dm", label: "Acme DM" }], hooks: [{ path: "inbound" }],
    messages: [{ id: "chat", label: "Acme chat", as: ["self"] }],
  },
  net: ["login.acme.example"], people: ["link"], ...(tools.length ? { tools } : {}),
});
const pkg = (tools: PluginToolDecl[] = []) => tar([["orcie-plugin.json", JSON.stringify(manifestOf(tools))], ["dist/", null], ["dist/main.js", "// 1.0.0\n"]]);

type Msg = Record<string, unknown> & { result?: Record<string, unknown>; error?: { data?: { code?: string } } };
/**
 * The test plugin: registers every port on initialize, then ready. A `hook.request` whose body is `{"text": …}` posts that text
 * with `messages.post` (in the thread it was given, when it has one) and answers 202 with the post's seq; `signin.begin` answers
 * an https URL of its own; its tools (when it has some) are registered too, and `tool.call` answers `{text: "sent"}`, kept in `calls`.
 */
class FakePlugin implements PluginProcess {
  private out?: (c: string) => void;
  private exit?: (c: number | null) => void;
  private next = 1;
  private waiting = new Map<number, (m: Msg) => void>();
  thread: string | undefined;
  killed = false;
  readonly calls: Array<Record<string, unknown>> = [];
  constructor(readonly spec: PluginProcessSpec, private readonly tools: string[] = []) {}
  write(line: string) {
    const m = JSON.parse(line) as Msg;
    if (typeof m.method !== "string") { this.waiting.get(m.id as number)?.(m); return; }
    const params = (m.params ?? {}) as Record<string, unknown>;
    if (m.method === "hook.request") {
      void (async () => {
        const { text } = JSON.parse(Buffer.from(String(params.body), "base64").toString("utf8")) as { text: string };
        const r = await this.call("messages.post", { entry: "chat", text, ...(this.thread ? { thread: this.thread } : {}) });
        this.thread ??= r.result?.thread as string | undefined;
        this.send({ jsonrpc: "2.0", id: m.id, result: { status: 202, body: Buffer.from(JSON.stringify({ seq: r.result?.seq ?? null, error: r.error?.data?.code ?? null })).toString("base64") } });
      })();
      return;
    }
    if (m.method === "tool.call") this.calls.push(params);
    this.send({ jsonrpc: "2.0", id: m.id, result: m.method === "signin.begin" ? { url: "https://login.acme.example/auth" } : m.method === "tool.call" ? { text: "sent" } : {} });
    if (m.method === "initialize") void (async () => {
      await this.call("register", { port: "signin", id: "main", label: "Acme" });
      await this.call("register", { port: "notify", id: "dm", label: "Acme DM" });
      await this.call("register", { port: "hooks", path: "inbound" });
      await this.call("register", { port: "messages", id: "chat" });
      for (const name of this.tools) await this.call("register", { port: "tools", name });
      await this.call("ready", {});
    })();
  }
  private send(m: object) { this.out?.(`${JSON.stringify(m)}\n`); }
  call(method: string, params: unknown): Promise<Msg> {
    const id = this.next++;
    return new Promise((ok) => { this.waiting.set(id, ok); this.send({ jsonrpc: "2.0", id, method, params }); });
  }
  onStdout(cb: (c: string) => void) { this.out = cb; }
  onStderr() {}
  onExit(cb: (c: number | null) => void) { this.exit = cb; }
  kill() { this.killed = true; this.exit?.(null); }
}

const dirs: string[] = [];
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

type Who = { cookie: string; csrf: string };
const j = async (r: Response) => (await r.json()) as any;
const call = (who: Who, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
  method, headers: { cookie: who.cookie, "x-csrf-token": who.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
const hook = (text: string) => fetch(`${srv!.url}/plugins/acme-chat/hook/inbound`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });

describe("#1601 slice 5: the §0 loop end to end, then remove", () => {
  it("hook -> post -> tainted agent turn -> reply; remove leaves nothing of §5's Remove column but the history and audit", async () => {
    const dataDir = tmp("orcie-1601e2e-"), keyDir = tmp("orcie-1601e2e-key-");
    const claude = new FakeProvider("claude");
    const providers = createProviderRegistry(); providers.register(claude);
    const procs: FakePlugin[] = [];
    srv = await startServer({
      port: 0, dataDir, testLogin: true, providers, hrProviderId: "claude", serverKeyPath: join(keyDir, "automapal-orcie", "server.key"),
      plugins: { processes: (spec) => { const p = new FakePlugin(spec); procs.push(p); return p; } },
    });
    const o = await ownerSession(srv.url, dataDir, true);

    // 1. Install: a signed upload, approved with the second step.
    const bytes = pkg();
    const { privateKey } = generateKeyPairSync("ed25519");
    const fd = new FormData();
    fd.append("file", new Blob([bytes as Uint8Array<ArrayBuffer>]), "plugin.tgz");
    fd.append("sig", new Blob([Buffer.from(encodeSignatureFile(signPackage({ id: "acme-chat", version: "1.0.0", bytes, privateKey })))]), "plugin.sig");
    const up = await fetch(`${srv.url}/api/plugins/packages`, { method: "POST", headers: { cookie: o.cookie, "x-csrf-token": o.csrf }, body: fd });
    expect([200, 201]).toContain(up.status);
    expect((await call(o, "POST", "/api/plugins/acme-chat/approve", { pendingId: (await j(up)).pendingId })).status).toBe(200);
    const plugin = procs.at(-1)!;
    // Every port is live once the run is ready: the hook answers (no target yet), the channel and sign-in are there.
    let first: Response | undefined;
    for (let i = 0; i < 100; i++) { first = await hook("too early"); if (first.status !== 404) break; await new Promise((r) => setTimeout(r, 20)); }
    expect(first!.status).toBe(202);
    expect(await j(first!)).toEqual({ seq: null, error: "no_target" });
    const channels = async () => ((await j(await call(o, "GET", "/api/me/notifications"))).channels as Array<{ id: string }>).map((c) => c.id);
    expect(await channels()).toContain("acme-chat--dm");
    // A plugin's sign-in source starts off (#1632); the owner turns it on.
    expect((await call(o, "PUT", "/api/settings/signin/acme-chat--main", { enabled: true })).status).toBe(200);
    const signin = () => fetch(`${srv!.url}/plugins/acme-chat/signin/start?entry=main`, { redirect: "manual" });
    expect((await signin()).headers.get("location")).toBe("https://login.acme.example/auth");

    // The room, with one agent, is the chat entry's target.
    const ada = (await j(await call(o, "POST", "/api/agents", { name: "Ada", providerId: "claude" }))).id as string;
    const room = (await j(await call(o, "POST", "/api/rooms", { title: "Support", agentIds: [ada] }))).id as string;
    expect((await call(o, "PUT", "/api/plugins/acme-chat/messages/chat/target", { target: { conversationId: room } })).status).toBe(200);
    await srv.idle();
    const before = claude.turnCount;

    // 2-3. The vendor calls the hook; the plugin posts into the room; the agent wakes on it and its turn is tainted.
    claude.script([{ text: "On it: resetting your password." }], ada);
    const h = await hook("Customer 42: I can't log in");
    expect(h.status).toBe(202);
    const posted = (await j(h)).seq as number;
    expect(posted).toEqual(expect.any(Number));
    await srv.idle();
    expect(claude.turnCount).toBe(before + 1);
    const turn = claude.turns.at(-1)!;
    expect(turn.agentId).toBe(ada);
    expect(turn.prompt).toContain("Customer 42: I can't log in");
    const msgs = async () => (await j(await call(o, "GET", `/api/conversations/${room}/messages`))).messages as any[];
    const after = await msgs();
    const post = after.find((m) => m.seq === posted)!;
    expect(post).toMatchObject({ text: "Customer 42: I can't log in", senderRole: "member", tainted: true, viaPlugin: "acme-chat", viaPluginName: "Acme Chat" });
    const reply = after.find((m) => m.senderId === ada && m.text === "On it: resetting your password.")!;
    // The reply was written in a turn the plugin's text tainted, so it is tainted too, and it answers in the post's thread or room.
    expect(reply).toMatchObject({ tainted: true });
    // A second hook call from the same conversation lands in the plugin's thread: the first post is its top line.
    expect(post.parentSeq).toBeUndefined();
    expect(plugin.thread).toMatch(new RegExp(`^${posted}\\.`));
    const h2 = await hook("Customer 42: thanks");
    expect(h2.status).toBe(202);
    const posted2 = (await j(h2)).seq as number;
    await srv.idle();
    expect((await msgs()).filter((m) => m.viaPlugin === "acme-chat").map((m) => m.text)).toEqual(["Customer 42: I can't log in", "Customer 42: thanks"]);
    expect((await msgs()).find((m) => m.seq === posted2)).toMatchObject({ text: "Customer 42: thanks", parentSeq: posted });

    // 5. Remove (two-step): the run is stopped and every row of §5's Remove column is gone.
    const half = await ownerSession(srv.url, dataDir, false);
    expect((await call(half, "DELETE", "/api/plugins/acme-chat")).status).toBe(403);
    expect((await call(o, "DELETE", "/api/plugins/acme-chat")).status).toBe(204);
    expect(plugin.killed).toBe(true);
    expect(((await j(await call(o, "GET", "/api/plugins"))).plugins as any[]).map((p) => p.id)).not.toContain("acme-chat");
    expect((await hook("after remove")).status).toBe(404);
    expect((await signin()).status).toBe(404);
    expect(await channels()).not.toContain("acme-chat--dm");
    expect((await call(o, "PUT", "/api/plugins/acme-chat/messages/chat/target", { target: { conversationId: room } })).status).toBe(404);
    // The plugin's old process can no longer post: its session is gone with the run.
    const ghost = await Promise.race([plugin.call("messages.post", { entry: "chat", text: "ghost" }), new Promise<Msg>((r) => setTimeout(() => r({}), 200))]);
    expect(ghost.result).toBeUndefined();

    // History stays: the room's lines (the plugin's posts and the agent's reply) and the audit.
    const kept = await msgs();
    expect(kept.filter((m) => m.viaPlugin === "acme-chat").map((m) => m.text)).toEqual(["Customer 42: I can't log in", "Customer 42: thanks"]);
    expect(kept.some((m) => m.text === "ghost" || m.text === "after remove")).toBe(false);
    expect(kept.find((m) => m.seq === reply.seq)).toMatchObject({ text: reply.text });
    const audit = (await j(await call(o, "GET", "/api/plugins/acme-chat/audit"))).lines as Array<{ kind: string; detail: string }>;
    const kinds = audit.map((l) => l.kind);
    expect(kinds).toEqual(expect.arrayContaining(["plugin.target", "plugin.message", "plugin.removed"]));
    expect(audit.find((l) => l.kind === "plugin.removed")!.detail).toMatch(/^acme-chat 1\.0\.0 .* ticks 0 targets 1$/);
    expect(audit.filter((l) => l.kind === "plugin.message").every((l) => !l.detail.includes("Customer 42"))).toBe(true);

    // A fresh install of the same id starts with no target: none of the old one's targets, threads or keys come back.
    const bytes2 = pkg();
    const fd2 = new FormData();
    fd2.append("file", new Blob([bytes2 as Uint8Array<ArrayBuffer>]), "plugin.tgz");
    fd2.append("sig", new Blob([Buffer.from(encodeSignatureFile(signPackage({ id: "acme-chat", version: "1.0.0", bytes: bytes2, privateKey })))]), "plugin.sig");
    const up2 = await fetch(`${srv.url}/api/plugins/packages`, { method: "POST", headers: { cookie: o.cookie, "x-csrf-token": o.csrf }, body: fd2 });
    expect((await call(o, "POST", "/api/plugins/acme-chat/approve", { pendingId: (await j(up2)).pendingId })).status).toBe(200);
    const again = procs.at(-1)!;
    expect(again).not.toBe(plugin);
    expect((((await j(await call(o, "GET", "/api/plugins"))).plugins as any[]).find((p) => p.id === "acme-chat").targets ?? [])).toEqual([]);
    let againHook: Response | undefined;
    for (let i = 0; i < 100; i++) { againHook = await hook("again"); if (againHook.status !== 404) break; await new Promise((res) => setTimeout(res, 20)); }
    // The loop must end on the new run's hook, not on running out of tries with the route still 404.
    expect(againHook!.status).toBe(202);
    expect(await j(againHook!)).toEqual({ seq: null, error: "no_target" });
    expect((await again.call("messages.post", { entry: "chat", text: "x", thread: plugin.thread })).error?.data?.code).toBe("no_target");
  });

  it("the woken turn answers through the plugin's send_reply tool without asking; remove takes the tool from the agent and denies its pending approval", async () => {
    const dataDir = tmp("orcie-1601e2e-"), keyDir = tmp("orcie-1601e2e-key-"), home = tmp("orcie-1601e2e-home-");
    const claudeJson = join(home, ".claude.json");
    writeFileSync(claudeJson, JSON.stringify({ mcpServers: {} }));
    const claude = new FakeProvider("claude");
    const providers = createProviderRegistry(); providers.register(claude);
    const procs: FakePlugin[] = [];
    srv = await startServer({
      port: 0, dataDir, testLogin: true, providers, hrProviderId: "claude", serverKeyPath: join(keyDir, "automapal-orcie", "server.key"), mcpClaudeJson: claudeJson,
      plugins: { processes: (spec) => { const p = new FakePlugin(spec, ["send_reply"]); procs.push(p); return p; } },
    });
    const o = await ownerSession(srv.url, dataDir, true);
    const bytes = pkg([SEND]);
    const { privateKey } = generateKeyPairSync("ed25519");
    const fd = new FormData();
    fd.append("file", new Blob([bytes as Uint8Array<ArrayBuffer>]), "plugin.tgz");
    fd.append("sig", new Blob([Buffer.from(encodeSignatureFile(signPackage({ id: "acme-chat", version: "1.0.0", bytes, privateKey })))]), "plugin.sig");
    const up = await fetch(`${srv.url}/api/plugins/packages`, { method: "POST", headers: { cookie: o.cookie, "x-csrf-token": o.csrf }, body: fd });
    expect((await call(o, "POST", "/api/plugins/acme-chat/approve", { pendingId: (await j(up)).pendingId })).status).toBe(200);
    let first: Response | undefined;
    for (let i = 0; i < 100; i++) { first = await hook("too early"); if (first.status !== 404) break; await new Promise((r) => setTimeout(r, 20)); }
    expect(first!.status).toBe(202);
    const plugin = procs.at(-1)!;
    const ada = (await j(await call(o, "POST", "/api/agents", { name: "Ada", providerId: "claude" }))).id as string;
    const room = (await j(await call(o, "POST", "/api/rooms", { title: "Support", agentIds: [ada] }))).id as string;
    expect((await call(o, "PUT", "/api/plugins/acme-chat/messages/chat/target", { target: { conversationId: room } })).status).toBe(200);
    // The owner ticks send_reply on Ada with "Answer its own messages".
    expect((await call(o, "PUT", `/api/agents/${ada}/mcp-connectors`, { connectors: [{ server: "acme-chat", tools: [{ name: "send_reply", ownReplies: true }] }] })).status).toBe(200);
    const stored = () => { const db = openSqliteMcpConnectors(dataDir); try { return db.agent(ada); } finally { db.close(); } };
    expect(stored()).toEqual([expect.objectContaining({ server: "acme-chat", tools: ["send_reply"] })]);
    await srv.idle();
    const audits = async (kind: string) => ((await j(await call(o, "GET", `/api/audit?kind=${kind}`))).entries as Array<{ detail: string }>).map((e) => e.detail);
    const results = (marker: string) => claude.turns.filter((x) => x.agentId === ada && x.prompt.includes(marker)).at(-1)?.toolResults.filter((r) => r.name === "mcp__acme-chat__send_reply");

    // 2-4. The vendor calls the hook, the plugin posts, Ada wakes on it and answers through send_reply in the post's thread, unasked.
    claude.script([{ text: "ok", tools: [{ name: "mcp__acme-chat__send_reply", args: { text: "Resetting your password." } }] }], ada);
    const h = await hook("Customer 7: reset please");
    expect(h.status).toBe(202);
    await srv.idle();
    expect(results("Customer 7: reset please")).toEqual([expect.objectContaining({ ok: true, out: "sent" })]);
    expect(plugin.calls).toEqual([{ name: "send_reply", input: { text: "Resetting your password." }, call: { agent: expect.any(String), thread: plugin.thread } }]);
    expect(plugin.thread).toMatch(new RegExp(`^${(await j(h)).seq}\\.`));
    expect((await audits("plugin.tool.called")).at(0)).toMatch(new RegExp(`^acme-chat\\.send_reply ${ada} ${room} ok \\d+ as reply$`));
    const open = async () => (await j(await call(o, "GET", "/api/requests?state=open"))).requests as Array<Record<string, any>>;
    expect(await open()).toEqual([]);

    // An owner turn's call still asks: it waits for an approval.
    claude.script([{ text: "ok", tools: [{ name: "mcp__acme-chat__send_reply", args: { text: "x" } }] }], ada);
    expect((await call(o, "POST", `/api/conversations/${room}/messages`, { text: "@Ada tell them", clientMessageId: "m1" })).status).toBe(201);
    await srv.idle();
    expect(results("@Ada tell them")).toEqual([expect.objectContaining({ ok: false, out: expect.stringMatching(/waiting for owner approval #\d+/) })]);
    const reqs = await open();
    expect(reqs).toEqual([expect.objectContaining({ kind: "approval", agentId: ada, action: expect.stringMatching(/^mcp acme-chat\.send_reply /) })]);

    // 5. Remove: the pending approval is denied, Ada no longer has the tool, and the audit counts the tick and the target.
    expect((await call(o, "DELETE", "/api/plugins/acme-chat")).status).toBe(204);
    expect(await open()).toEqual([]);
    expect(await audits("request.answered")).toContain(`#${reqs[0]!.id} approval denied: plugin disabled`);
    expect(stored()).toEqual([]);
    expect(await audits("connector.removed")).toContain("acme-chat: plugin removed");
    expect((await audits("plugin.removed"))).toEqual([expect.stringMatching(/^acme-chat 1\.0\.0 \S+ ticks 1 targets 1$/)]);
    // A later turn that tries the tool is not offered it, and the plugin is not called again.
    claude.script([{ text: "ok", tools: [{ name: "mcp__acme-chat__send_reply", args: { text: "late" } }] }], ada);
    expect((await call(o, "POST", `/api/conversations/${room}/messages`, { text: "@Ada after remove", clientMessageId: "m2" })).status).toBe(201);
    await srv.idle();
    expect(results("@Ada after remove")).toEqual([expect.objectContaining({ ok: false })]);
    expect(plugin.calls).toHaveLength(1);
  });
});
