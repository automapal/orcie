// #1601 slice 2 [automapal-orcie-be-3]: plugin tools through the connector path (docs/design/plugin-agent-ports.md §4, §4.4, §4.5).
// A plugin with a write tool (send_reply) and a read tool (lookup) is installed and ticked on Ada. A turn calls them as
// `mcp__acme-chat__<name>`: the tick, `who` and approval gate them as for a connector; "Answer its own messages" lets a turn that only
// the plugin's own post woke call send_reply without asking; one audit line per call. An update that adds or changes a tool is held,
// a changed tool's label is held at write, a dropped tool loses its ticks; Disable denies its pending approvals. A fake process
// stands in for the container.
import { generateKeyPairSync } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { encodeSignatureFile, signPackage } from "@orcie/plugin-sdk";
import type { PluginToolDecl } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteMcpConnectors } from "../../src/adapters/sqlite-mcp-connectors.js";
import { toolChanges } from "../../src/domain/plugins.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import type { PluginProcess, PluginProcessSpec } from "../../src/ports.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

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
const LOOKUP: PluginToolDecl = { name: "lookup", label: "read", description: "Looks up a build", inputSchema: { type: "object" } };
const manifestOf = (version: string, tools: PluginToolDecl[]) => ({
  id: "acme-chat", name: "Acme Chat", version, author: "Acme", orcieApi: "^1", entry: "dist/main.js", runtime: "node20",
  ports: { messages: [{ id: "alerts", label: "Alerts", as: ["self"] }] }, net: ["api.example.com"], secrets: [{ name: "API_KEY", label: "API key", hosts: ["api.example.com"] }], tools,
});

type Msg = Record<string, unknown> & { result?: Record<string, unknown>; error?: { data?: { code?: string } } };
/** Registers its messages entry and its manifest's tools on initialize, says ready, answers `tool.call` with `{text}`, keeps the params. */
class FakePlugin implements PluginProcess {
  private out?: (c: string) => void;
  private exit?: (c: number | null) => void;
  private next = 1;
  private waiting = new Map<number, (m: Msg) => void>();
  readonly calls: Array<Record<string, unknown>> = [];
  constructor(readonly spec: PluginProcessSpec, private readonly tools: string[]) {}
  write(line: string) {
    const m = JSON.parse(line) as Msg;
    if (typeof m.method === "string") {
      if (m.method === "tool.call") this.calls.push(m.params as Record<string, unknown>);
      this.send({ jsonrpc: "2.0", id: m.id, result: m.method === "tool.call" ? { text: "sent sk-plugin-secret-1" } : {} });
      if (m.method === "initialize") void (async () => {
        await this.call("register", { port: "messages", id: "alerts" });
        for (const name of this.tools) await this.call("register", { port: "tools", name });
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

const dirs: string[] = [];
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const j = async (r: Response) => { const t = await r.text(); return (t ? JSON.parse(t) : undefined) as any; };

async function setup() {
  const dataDir = tmp("orcie-1601t-"), keyDir = tmp("orcie-1601t-key-"), home = tmp("orcie-1601t-home-");
  const claudeJson = join(home, ".claude.json");
  writeFileSync(claudeJson, JSON.stringify({ mcpServers: {} }));
  const claude = new FakeProvider("claude");
  const providers = createProviderRegistry(); providers.register(claude);
  const procs: FakePlugin[] = [];
  let tools = [SEND, LOOKUP];
  srv = await startServer({
    port: 0, dataDir, testLogin: true, providers, hrProviderId: "claude", serverKeyPath: join(keyDir, "automapal-orcie", "server.key"), mcpClaudeJson: claudeJson,
    plugins: { processes: (spec) => { const p = new FakePlugin(spec, tools.map((t) => t.name)); procs.push(p); return p; } },
  });
  const o = await ownerSession(srv.url, dataDir, true);
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
    method, headers: { cookie: o.cookie, "x-csrf-token": o.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const { privateKey } = generateKeyPairSync("ed25519");
  /** Uploads a version and approves it (a first install turns it on). */
  const upload = async (version: string, ts: PluginToolDecl[]) => {
    tools = ts;
    const bytes = tar([["orcie-plugin.json", JSON.stringify(manifestOf(version, ts))], ["dist/", null], ["dist/main.js", `// ${version}\n`]]);
    const fd = new FormData();
    fd.append("file", new Blob([bytes as Uint8Array<ArrayBuffer>]), "plugin.tgz");
    fd.append("sig", new Blob([Buffer.from(encodeSignatureFile(signPackage({ id: "acme-chat", version, bytes, privateKey })))]), "plugin.sig");
    const up = await fetch(`${srv!.url}/api/plugins/packages`, { method: "POST", headers: { cookie: o.cookie, "x-csrf-token": o.csrf }, body: fd });
    expect([200, 201]).toContain(up.status);
    return (await j(up)).pendingId as string;
  };
  const approve = async (pendingId: string) => expect((await call("POST", "/api/plugins/acme-chat/approve", { pendingId })).status).toBe(200);
  await approve(await upload("1.0.0", [SEND, LOOKUP]));
  // Ready once its tools are registered: a post answers (no_target until the room below is its target).
  for (let i = 0; i < 100; i++) {
    const p = procs.at(-1);
    if (p && (await Promise.race([p.call("messages.post", { entry: "alerts", text: "probe" }), new Promise<Msg>((r) => setTimeout(() => r({}), 50))])).error) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  expect((await call("PUT", "/api/plugins/acme-chat/secrets/API_KEY", { value: "sk-plugin-secret-1" })).status).toBe(200);
  const pluginRow = async () => ((await j(await call("GET", "/api/plugins"))).plugins as any[]).find((p) => p.id === "acme-chat");
  const ada = (await j(await call("POST", "/api/agents", { name: "Ada", providerId: "claude" }))).id as string;
  const room = (await j(await call("POST", "/api/rooms", { title: "Builds", agentIds: [ada] }))).id as string;
  expect((await call("PUT", `/api/plugins/acme-chat/messages/alerts/target`, { target: { conversationId: room } })).status).toBe(200);
  const tick = (ts: unknown[], extra: unknown[] = []) => call("PUT", `/api/agents/${ada}/mcp-connectors`, { connectors: [{ server: "acme-chat", tools: ts }, ...extra] });
  let n = 0;
  const results = (marker: string) => claude.turns.filter((x) => x.agentId === ada && x.prompt.includes(marker)).at(-1)?.toolResults.filter((r) => r.name.startsWith("mcp__acme-chat__"));
  /** One owner turn in which Ada calls the plugin's tools in order; their results. */
  const turn = async (...ts: Array<[string, unknown]>) => {
    claude.script([{ text: "ok", tools: ts.map(([t, args]) => ({ name: `mcp__acme-chat__${t}`, args: args as Record<string, unknown> })) }], ada);
    const marker = `@Ada go ${++n}`;
    expect((await call("POST", `/api/conversations/${room}/messages`, { text: marker, clientMessageId: `m${n}` })).status).toBe(201);
    await srv!.idle();
    return results(marker)!;
  };
  const open = async () => (await j(await call("GET", "/api/requests?state=open"))).requests as Array<Record<string, any>>;
  const audits = async (kind: string) => ((await j(await call("GET", `/api/audit?kind=${kind}`))).entries as Array<{ detail: string }>).map((e) => e.detail);
  const stored = () => { const db = openSqliteMcpConnectors(dataDir); try { return db.agent(ada); } finally { db.close(); } };
  const labels = () => { const db = openSqliteMcpConnectors(dataDir); try { return db.labels("acme-chat"); } finally { db.close(); } };
  return { dataDir, claude, procs, call, upload, approve, pluginRow, ada, room, tick, turn, results, open, audits, stored, labels };
}

describe("#1601 slice 2: toolChanges (pure, §4.4)", () => {
  it("names added tools and tools whose label, description or inputSchema changed; key order and dropped tools are not changes", () => {
    expect(toolChanges([SEND, LOOKUP], [SEND, LOOKUP])).toEqual({ added: [], changed: [] });
    expect(toolChanges([SEND], [{ ...SEND, inputSchema: { type: "object" } }, LOOKUP])).toEqual({ added: ["lookup"], changed: [] });
    expect(toolChanges([SEND, LOOKUP], [{ ...SEND, label: "read" }, { ...LOOKUP, description: "Other" }])).toEqual({ added: [], changed: ["send_reply", "lookup"] });
    expect(toolChanges([{ ...SEND, inputSchema: { type: "object", properties: { a: { type: "string" } } } }], [{ ...SEND, inputSchema: { properties: { a: { type: "string" } }, type: "object" } }]))
      .toEqual({ added: [], changed: [] });
    expect(toolChanges([SEND], [{ ...SEND, inputSchema: { type: "object", required: ["text"] } }])).toEqual({ added: [], changed: ["send_reply"] });
    expect(toolChanges([SEND, LOOKUP], [LOOKUP])).toEqual({ added: [], changed: [] });
    expect(toolChanges(undefined, [SEND])).toEqual({ added: ["send_reply"], changed: [] });
  });
});

describe("#1601 slice 2: the own-replies tick in the store (§4.5)", () => {
  it("keeps ownReplies only when it is exactly true", () => {
    const dir = tmp("orcie-1601t-store-");
    const s = openSqliteMcpConnectors(dir);
    try {
      s.setAgent("a1", [{ server: "acme-chat", tools: ["send_reply"], ownReplies: { send_reply: true } }]);
      expect(s.agent("a1")).toEqual([{ server: "acme-chat", tools: ["send_reply"], ownReplies: { send_reply: true } }]);
    } finally { s.close(); }
    const db = new DatabaseSync(join(dir, "orcie.db"));
    try {
      const ins = db.prepare("INSERT INTO agent_mcp (agent_id, server, tools) VALUES (?, ?, ?)");
      ins.run("a2", "acme-chat", JSON.stringify([{ name: "send_reply", ownReplies: "yes" }, { name: "lookup", ownReplies: 1 }, { name: "x", ownReplies: {} }]));
    } finally { db.close(); }
    const s2 = openSqliteMcpConnectors(dir);
    try {
      const [p] = s2.agent("a2");
      expect([...p!.tools].sort()).toEqual(["lookup", "send_reply", "x"]);
      expect(p!.ownReplies).toBeUndefined();
    } finally { s2.close(); }
  });
});

describe("#1601 slice 2: plugin tools through the connector path (§4)", () => {
  it("a read tool runs; a write tool asks first; one audit line per call; output has the plugin's secrets hidden; bad input refused", async () => {
    const s = await setup();
        // Not ticked: not offered.
    const [none] = await s.turn(["lookup", { build: 7 }]);
    expect(none!.ok).toBe(false);
    expect(s.procs.at(-1)!.calls).toEqual([]);
    expect((await s.tick(["lookup", "send_reply"])).status).toBe(200);
    expect(await s.audits("plugin.tool.ticked")).toEqual(expect.arrayContaining([`acme-chat.lookup ${s.ada} on who default`, `acme-chat.send_reply ${s.ada} on who default`]));
    const [read] = await s.turn(["lookup", { build: 7 }]);
    expect(read).toMatchObject({ ok: true });
    expect(s.procs.at(-1)!.calls).toEqual([{ name: "lookup", input: { build: 7 }, call: { agent: expect.stringMatching(/^[A-Za-z0-9_-]{20,}$/), person: expect.stringMatching(/^[A-Za-z0-9_-]{20,}$/) } }]);
    expect(read!.out).toBe("sent [hidden]");
    const [write] = await s.turn(["send_reply", { text: "on it" }]);
    expect(write!.ok).toBe(false);
    expect(write!.out).toMatch(/waiting for owner approval #\d+/);
    const reqs = await s.open();
    expect(reqs).toHaveLength(1);
    expect(reqs[0]).toMatchObject({ kind: "approval", agentId: s.ada, action: expect.stringMatching(/^mcp acme-chat\.send_reply /) });
    expect(s.procs.at(-1)!.calls).toHaveLength(1);
    const [bad] = await s.turn(["lookup", "not an object"]);
    expect(bad!.ok).toBe(false);
    const lines = await s.audits("plugin.tool.called");
    expect(lines.filter((l) => / ok \d+$/.test(l))).toEqual([expect.stringMatching(new RegExp(`^acme-chat\\.lookup ${s.ada} ${s.room} ok \\d+$`))]);
    expect(lines).toContain(`acme-chat.send_reply ${s.ada} ${s.room} refused approval_pending`);
    expect(lines.some((l) => l.startsWith("acme-chat.lookup ") && l.endsWith(" refused bad_input"))).toBe(true);
    // The plugin's audit view lists them too.
    const pa = (await j(await s.call("GET", "/api/plugins/acme-chat/audit"))).lines as Array<{ kind: string }>;
    expect(pa.some((l) => l.kind === "plugin.tool.called")).toBe(true);
    // Disable: the pending approval is denied, with its own line; the tools are not offered while it is off.
    expect((await s.call("POST", "/api/plugins/acme-chat/disable")).status).toBe(200);
    expect(await s.open()).toEqual([]);
    expect(await s.audits("request.answered")).toContain(`#${reqs[0]!.id} approval denied: plugin disabled`);
  });

  it("Answer its own messages: a turn woken only by the plugin's post calls send_reply without asking, in that thread", async () => {
    const s = await setup();
    expect((await s.tick([{ name: "send_reply", ownReplies: true }])).status).toBe(200);
    expect(s.stored()).toEqual([expect.objectContaining({ server: "acme-chat", tools: ["send_reply"], ownReplies: { send_reply: true } })]);
    expect(await s.audits("plugin.tool.ticked")).toContain(`acme-chat.send_reply ${s.ada} on who default own replies`);
    s.claude.script([{ text: "ok", tools: [{ name: "mcp__acme-chat__send_reply", args: { text: "looking" } }] }], s.ada);
    const plugin = s.procs.at(-1)!;
    const posted = (await plugin.call("messages.post", { entry: "alerts", text: "@Ada build red" })).result as { seq: number; thread: string };
    expect(posted.thread).toMatch(new RegExp(`^${posted.seq}\\.`));
    await srv!.idle();
    const [r] = s.results("build red")!;
    expect(r).toMatchObject({ ok: true, out: "sent [hidden]" });
    expect(plugin.calls).toEqual([{ name: "send_reply", input: { text: "looking" }, call: { agent: expect.any(String), thread: posted.thread } }]);
    expect(await s.open()).toEqual([]);
    expect((await s.audits("plugin.tool.called")).at(0)).toMatch(new RegExp(`^acme-chat\\.send_reply ${s.ada} ${s.room} ok \\d+ as reply$`));
    // The same tick in an owner turn still asks: only the plugin's own posts skip the approval.
    const [owner] = await s.turn(["send_reply", { text: "x" }]);
    expect(owner!.ok).toBe(false);
    expect(await s.open()).toHaveLength(1);
    // A connector row can't take ownReplies.
    const db = openSqliteMcpConnectors(s.dataDir);
    try { db.put({ name: "notes", url: "https://mcp.example/", headers: {}, tools: [{ name: "search", inputSchema: {} }], refreshedAt: "2026-12-28T00:00:00.000Z" }); } finally { db.close(); }
    const no = await s.tick(["send_reply"], [{ server: "notes", tools: [{ name: "search", ownReplies: true }] }]);
    expect(no.status).toBe(400);
    expect((await j(no)).code).toBe("bad_body");
    // Off: its own line.
    expect((await s.call("PUT", `/api/agents/${s.ada}/mcp-connectors`, { connectors: [] })).status).toBe(200);
    expect(await s.audits("plugin.tool.ticked")).toContain(`acme-chat.send_reply ${s.ada} off`);
  });

  it("an update that adds or changes a tool is held; approved, a changed tool is held at write and a dropped one loses its ticks", async () => {
    const s = await setup();
    expect((await s.tick(["send_reply", "lookup"])).status).toBe(200);
    // Same tools: not held.
    await s.upload("1.0.1", [SEND, LOOKUP]);
    expect((await s.pluginRow()).held).toBeUndefined();
    // lookup changed, send_reply dropped: held.
    const changed = { ...LOOKUP, description: "Looks up a build and its logs" };
    const pid = await s.upload("1.0.2", [changed]);
    expect((await s.pluginRow()).held).toMatchObject({ version: "1.0.2" });
    expect((await s.audits("plugin.updated")).some((d) => d.startsWith("acme-chat 1.0.2 ") && d.includes(" held"))).toBe(true);
    await s.approve(pid);
    expect(s.stored()).toEqual([expect.objectContaining({ server: "acme-chat", tools: ["lookup"] })]);
    expect(s.labels().lookup).toMatchObject({ label: "write" });
    // A new tool alone holds it, too.
    await s.upload("1.0.3", [changed, SEND]);
    expect((await s.pluginRow()).held).toMatchObject({ version: "1.0.3" });
  });
});
