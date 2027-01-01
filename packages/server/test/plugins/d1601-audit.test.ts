// #1601 acceptance audit [automapal-orcie-fe-2]: one test per acceptance box of issue 1601, on main as it stands. A box main meets
// is a plain test; a box it misses is `it.fails` with its reason in the title. Gaps found: box 5 (no browser e2e drives install ->
// loop -> uninstall; the loop and the "nothing left" check exist only at server level, in 1601-e2e.test.ts). Box 3's example plugin
// lives in automapal/orcie-plugins (plugins/chat-bridge), outside this repo, so it was checked by hand; here the SDK half is run
// with the same §0 shape. The live harness is 1601-e2e.test.ts's (a signed upload, a fake plugin process, the real server),
// widened to two agents so "no agent lists the tools" means more than one.
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { definePlugin, encodeSignatureFile, pluginHarness, signPackage } from "@orcie/plugin-sdk";
import type { PluginToolDecl } from "@orcie/contract";
import { openSqliteMcpConnectors } from "../../src/adapters/sqlite-mcp-connectors.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import type { PluginProcess, PluginProcessSpec } from "../../src/ports.js";

const ROOT = resolve(__dirname, "../../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
/** Every file under `dir` (relative to the repo) whose name passes `keep`. */
function files(dir: string, keep: (name: string) => boolean): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) { if (name !== "node_modules" && name !== "dist") walk(p); } else if (keep(name)) out.push(p);
    }
  };
  walk(join(ROOT, dir));
  return out;
}

// ---- the 1601-e2e harness: a tiny ustar writer, the manifest and a fake plugin process ----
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
function tar(entries: Array<[string, string | null]>): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const [name, data] of entries) {
    if (data === null) { parts.push(header(name, 0, "5")); continue; }
    const b = enc.encode(data);
    parts.push(header(name, b.length));
    const padded = new Uint8Array(Math.ceil(b.length / 512) * 512); padded.set(b); parts.push(padded);
  }
  parts.push(new Uint8Array(1024));
  return Buffer.concat(parts);
}
const SEND: PluginToolDecl = { name: "send_reply", label: "write", description: "Replies in the thread", inputSchema: { type: "object" } };
const manifest = {
  id: "acme-chat", name: "Acme Chat", version: "1.0.0", author: "Acme", orcieApi: "^1", entry: "dist/main.js", runtime: "node20",
  ports: {
    signin: [{ id: "main", label: "Acme" }], notify: [{ id: "dm", label: "Acme DM" }], hooks: [{ path: "inbound" }],
    messages: [{ id: "chat", label: "Acme chat", as: ["self"] }],
  },
  net: ["login.acme.example"], people: ["link"], tools: [SEND],
};
const pkg = () => tar([["orcie-plugin.json", JSON.stringify(manifest)], ["dist/", null], ["dist/main.js", "// 1.0.0\n"]]);

type Msg = Record<string, unknown> & { result?: Record<string, unknown>; error?: { data?: { code?: string } } };
/** Registers every port, posts a hook's `{text}` with `messages.post`, answers `tool.call` with "sent". */
class FakePlugin implements PluginProcess {
  private out?: (c: string) => void;
  private exit?: (c: number | null) => void;
  private next = 1;
  private waiting = new Map<number, (m: Msg) => void>();
  thread: string | undefined;
  killed = false;
  readonly calls: Array<Record<string, unknown>> = [];
  constructor(readonly spec: PluginProcessSpec) {}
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
      await this.call("register", { port: "tools", name: "send_reply" });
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

describe("#1601 acceptance audit", () => {
  it("box 1: docs/design/plugin-agent-ports.md covers the messages port, the tools contribution, what remove takes, and open choices with recommendations", () => {
    const note = read("docs/design/plugin-agent-ports.md");
    // The messages port: the rooms:write grant, who a post is from (linked member or itself), limits, audit.
    expect(note).toMatch(/^## 3\. The messages port \(`rooms:write`\)$/m);
    expect(note).toMatch(/^### 3\.3 Who the post is from$/m);
    expect(note).toContain("`as: \"self\"`");
    expect(note).toContain("`as: personRef`");
    expect(note).toMatch(/^### 3\.5 Limits$/m);
    expect(note).toContain("30 posts a minute per plugin, 10 a minute per target thread, and 2000 a day per plugin");
    expect(note).toMatch(/^## 6\. Audit lines$/m);
    // The tools contribution: the owner picks agents, the agent's who/approval rules, taint.
    expect(note).toMatch(/^## 4\. The tools contribution$/m);
    expect(note).toMatch(/^### 4\.1 Granting: two separate choices$/m);
    expect(note).toMatch(/^### 4\.5 Replying to outside text: the risk and its guards$/m);
    // What remove takes, with history kept.
    const remove = note.slice(note.indexOf("## 5. Disable and remove"), note.indexOf("## 6. Audit lines"));
    for (const row of ["Tools on agents", "Posting identity", "Hook, sign-in and link routes", "Notification channel", "Sign-in method", "**History**"]) expect(remove).toContain(row);
    expect(remove).toMatch(/\| \*\*kept\*\* \|/);
    // Open choices, each with a recommendation.
    const choices = note.slice(note.indexOf("## 9. Open choices, each with a recommendation"));
    expect(choices.length).toBeGreaterThan(100);
    expect(choices).toMatch(/recommend/i);
  });

  it("box 2: the server has both ports; after remove no agent lists the plugin's tools and the hook answers 404", async () => {
    const dataDir = tmp("orcie-d1601-"), keyDir = tmp("orcie-d1601-key-"), home = tmp("orcie-d1601-home-");
    const claudeJson = join(home, ".claude.json");
    writeFileSync(claudeJson, JSON.stringify({ mcpServers: {} }));
    const claude = new FakeProvider("claude");
    const providers = createProviderRegistry(); providers.register(claude);
    const procs: FakePlugin[] = [];
    srv = await startServer({
      port: 0, dataDir, testLogin: true, providers, hrProviderId: "claude", serverKeyPath: join(keyDir, "automapal-orcie", "server.key"), mcpClaudeJson: claudeJson,
      plugins: { processes: (spec) => { const p = new FakePlugin(spec); procs.push(p); return p; } },
    });
    const o = await ownerSession(srv.url, dataDir, true);
    const bytes = pkg();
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

    // Two agents in one room; the room is the chat entry's target; both get send_reply.
    const ada = (await j(await call(o, "POST", "/api/agents", { name: "Ada", providerId: "claude" }))).id as string;
    const bob = (await j(await call(o, "POST", "/api/agents", { name: "Bob", providerId: "claude" }))).id as string;
    const room = (await j(await call(o, "POST", "/api/rooms", { title: "Support", agentIds: [ada, bob] }))).id as string;
    expect((await call(o, "PUT", "/api/plugins/acme-chat/messages/chat/target", { target: { conversationId: room } })).status).toBe(200);
    for (const a of [ada, bob]) expect((await call(o, "PUT", `/api/agents/${a}/mcp-connectors`, { connectors: [{ server: "acme-chat", tools: [{ name: "send_reply", ownReplies: true }] }] })).status).toBe(200);
    const stored = (a: string) => { const db = openSqliteMcpConnectors(dataDir); try { return db.agent(a); } finally { db.close(); } };
    const picked = async (a: string) => ((await j(await call(o, "GET", `/api/local/mcp?agentId=${a}`))).picked as Array<{ server: string }>).map((c) => c.server);
    for (const a of [ada, bob]) { expect(stored(a)).toEqual([expect.objectContaining({ server: "acme-chat", tools: ["send_reply"] })]); expect(await picked(a)).toContain("acme-chat"); }
    await srv.idle();

    // The messages port: the hook's text lands in the room as the plugin, tainted; the tools port: Ada answers through send_reply.
    claude.script([{ text: "ok", tools: [{ name: "mcp__acme-chat__send_reply", args: { text: "On it." } }] }], ada);
    claude.script([{ text: "ok" }], bob);
    const h = await hook("Customer 9: help");
    expect(h.status).toBe(202);
    const seq = (await j(h)).seq as number;
    await srv.idle();
    const msgs = async () => (await j(await call(o, "GET", `/api/conversations/${room}/messages`))).messages as any[];
    expect((await msgs()).find((m) => m.seq === seq)).toMatchObject({ text: "Customer 9: help", senderRole: "member", tainted: true, viaPlugin: "acme-chat" });
    expect(plugin.calls).toEqual([expect.objectContaining({ name: "send_reply", input: { text: "On it." } })]);
    const audits = async (kind: string) => ((await j(await call(o, "GET", `/api/audit?kind=${kind}`))).entries as Array<{ detail: string }>).map((e) => e.detail);
    expect((await audits("plugin.tool.called")).at(0)).toMatch(new RegExp(`^acme-chat\\.send_reply ${ada} ${room} ok \\d+ as reply$`));

    // Remove: no agent has or lists the tools, every route is 404, the channel is gone; the history and the audit stay.
    expect((await call(o, "DELETE", "/api/plugins/acme-chat")).status).toBe(204);
    expect(plugin.killed).toBe(true);
    for (const a of [ada, bob]) { expect(stored(a)).toEqual([]); expect(await picked(a)).not.toContain("acme-chat"); }
    expect((await hook("after remove")).status).toBe(404);
    expect((await fetch(`${srv.url}/plugins/acme-chat/signin/start?entry=main`, { redirect: "manual" })).status).toBe(404);
    expect(((await j(await call(o, "GET", "/api/me/notifications"))).channels as Array<{ id: string }>).map((c) => c.id)).not.toContain("acme-chat--dm");
    expect((await msgs()).find((m) => m.seq === seq)).toMatchObject({ text: "Customer 9: help", viaPlugin: "acme-chat" });
    expect(await audits("plugin.removed")).toEqual([expect.stringMatching(/^acme-chat 1\.0\.0 \S+ ticks 2 targets 1$/)]);
  });

  it("box 3: the SDK's definePlugin({messages, tools}) runs the §0 loop (hook -> post with origin -> send_reply back to that origin)", async () => {
    const sent: Array<{ origin: string; text: string }> = [];
    const plugin = definePlugin({
      hooks: {
        async events(req, orcie) {
          const ev = JSON.parse(req.body) as { chat: string; text: string };
          await orcie.messages.post({ entry: "inbox", text: ev.text, origin: ev.chat });
          return { status: 200 };
        },
      },
      messages: ["inbox"],
      reply: async ({ origin, text }) => { sent.push({ origin, text }); },
      tools: {
        send_reply: {
          label: "write", description: "Send a reply to the chat this thread came from.",
          inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
          async run(input, c) { await c.reply(String(input.text)); return "sent"; },
        },
      },
    });
    const h = pluginHarness(plugin, { pluginId: "chat-bridge" });
    await h.start();
    expect(h.registered).toEqual([{ port: "hooks", path: "events" }, { port: "messages", id: "inbox" }, { port: "tools", name: "send_reply" }]);
    await h.hook("events", { body: JSON.stringify({ chat: "vendor-chat-1", text: "Where is my order?" }) });
    expect(h.posts).toEqual([expect.objectContaining({ entry: "inbox", text: "Where is my order?" })]);
    const thread = h.lastPost()!.thread;
    expect(await h.callTool("send_reply", { text: "On its way." }, { agent: "ag_1", thread })).toEqual({ text: "sent" });
    expect(sent).toEqual([{ origin: "vendor-chat-1", text: "On its way." }]);
  });

  it("box 4: the approval card words the new grants in en and zh-CN, and Agent settings lists plugin tools", () => {
    const en = JSON.parse(read("apps/web/src/i18n/en.json")) as Record<string, string>;
    const zh = JSON.parse(read("apps/web/src/i18n/zh-CN.json")) as Record<string, string>;
    const keys = [
      "plugins.grant.messages", "plugins.grant.messagesMember", "plugins.grant.toolRead", "plugins.grant.toolWrite", "plugins.grant.agents",
      "plugins.grant.ownMessages", "plugins.approve.tools", "plugins.messages.room", "plugins.messages.noRooms", "plugins.target.title",
    ];
    for (const k of keys) {
      expect(en[k], k).toEqual(expect.any(String));
      expect(zh[k], k).toEqual(expect.any(String));
      expect(zh[k], k).not.toBe(en[k]);
    }
    const card = read("apps/web/src/PluginApproveForm.tsx");
    for (const k of ["plugins.grant.messages", "plugins.grant.toolWrite", "plugins.grant.ownMessages"]) expect(card).toContain(k);
    expect(existsSync(join(ROOT, "apps/web/test/connectors/fe2-1601-plugin-tools.test.tsx"))).toBe(true);
    expect(read("apps/web/src/ConnectorsSection.tsx")).toMatch(/plugins/);
  });

  it.fails("box 5: an e2e drives install -> full loop -> uninstall -> nothing left (gap: no Playwright spec in packages/e2e covers #1601; only the server-level 1601-e2e.test.ts does)", () => {
    const specs = files("packages/e2e/tests", (n) => n.endsWith(".spec.ts")).map((p) => readFileSync(p, "utf8"));
    const loop = specs.filter((s) => /messages\/[^/]+\/target|plugins\.target|send_reply/.test(s) && /DELETE|Remove/.test(s));
    expect(loop.length).toBeGreaterThan(0);
  });

  it("goal: no vendor-specific code in core (no feishu or lark in server, web or contract source)", () => {
    const src = ["packages/server/src", "apps/web/src", "packages/contract/src"].flatMap((d) => files(d, (n) => /\.(ts|tsx|json)$/.test(n)));
    expect(src.length).toBeGreaterThan(100);
    expect(src.filter((p) => /feishu|\blark\b/i.test(readFileSync(p, "utf8"))).map((p) => p.slice(ROOT.length + 1))).toEqual([]);
  });
});
