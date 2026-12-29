// #463 [automapal-orcie-be-3]: GET /api/local/mcp lists each installed plugin's approved tools (plugin-agent-ports.md §4.1 item 2)
// as `plugins`, under its current installId, and leaves the field out when there are none. `picked` shows the plugin's ticks with
// ownReplies; a pick kept under an earlier install is neither shown nor offered. A pick from before install ids is adopted at boot.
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
  const dataDir = tmp("orcie-463-"), keyDir = tmp("orcie-463-key-"), home = tmp("orcie-463-home-");
  const claudeJson = join(home, ".claude.json");
  writeFileSync(claudeJson, JSON.stringify({ mcpServers: {} }));
  const claude = new FakeProvider("claude");
  const providers = createProviderRegistry(); providers.register(claude);
  const procs: FakePlugin[] = [];
  let tools = [SEND, LOOKUP];
  const boot = () => startServer({
    port: 0, dataDir, testLogin: true, providers, hrProviderId: "claude", serverKeyPath: join(keyDir, "automapal-orcie", "server.key"), mcpClaudeJson: claudeJson,
    plugins: { processes: (spec) => { const p = new FakePlugin(spec, tools.map((t) => t.name)); procs.push(p); return p; } },
  });
  srv = await boot();
  /** Stops and starts the server on the same data dir; the owner's session is kept. */
  const restart = async () => { await srv!.stop(); srv = await boot(); };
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
  const view = async () => j(await call("GET", `/api/local/mcp?agentId=${ada}`));
  /** Writes the agent's acme-chat row as an older build would have (no install id) or under another install. */
  const rawPick = (installId: string | null) => {
    const db = new DatabaseSync(join(dataDir, "orcie.db"));
    try { db.prepare("UPDATE agent_mcp SET install_id=? WHERE agent_id=? AND server='acme-chat'").run(installId, ada); } finally { db.close(); }
  };
  return { dataDir, claude, procs, call, upload, approve, pluginRow, ada, room, tick, turn, results, open, audits, stored, labels, view, rawPick, restart };
}

describe("#463: install ids on the agent's ticks, in the store", () => {
  it("keeps a pick's installId; adoptInstall fills only rows that have none", () => {
    const dir = tmp("orcie-463-store-");
    const s = openSqliteMcpConnectors(dir);
    try {
      s.setAgent("a1", [{ server: "acme-chat", tools: ["send_reply"], installId: "i-1" }, { server: "other", tools: ["x"] }]);
      expect(s.agent("a1")).toEqual([{ server: "acme-chat", tools: ["send_reply"], installId: "i-1" }, { server: "other", tools: ["x"] }]);
      s.adoptInstall("acme-chat", "i-2");
      s.adoptInstall("other", "i-3");
      expect(s.agent("a1")).toEqual([{ server: "acme-chat", tools: ["send_reply"], installId: "i-1" }, { server: "other", tools: ["x"], installId: "i-3" }]);
    } finally { s.close(); }
  });
});

describe("#463: GET /api/local/mcp serves the plugins' tools", () => {
  it("lists the approved tools under the current install, shows ownReplies in picked, and hides a pick from another install", async () => {
    const s = await setup();
    const { installId } = await s.pluginRow() as { installId?: string };
    const v0 = await s.view();
    expect(v0.plugins).toEqual([{
      id: "acme-chat", installId: expect.any(String), name: "Acme Chat",
      tools: [{ name: "send_reply", label: "write", description: "Replies in the thread" }, { name: "lookup", label: "read", description: "Looks up a build" }],
    }]);
    if (installId !== undefined) expect(v0.plugins[0].installId).toBe(installId);
    expect(v0.picked).toEqual([]);
    expect((await s.tick([{ name: "send_reply", ownReplies: true }, "lookup"])).status).toBe(200);
    expect(s.stored()).toEqual([expect.objectContaining({ server: "acme-chat", installId: v0.plugins[0].installId })]);
    const v1 = await s.view();
    expect(v1.picked).toEqual([{ server: "acme-chat", tools: ["lookup", "send_reply"], ownReplies: { send_reply: true } }]);
    // Kept under an earlier install: not shown and not offered.
    s.rawPick("an-earlier-install");
    expect((await s.view()).picked).toEqual([]);
    const [r] = await s.turn(["lookup", { build: 7 }]);
    expect(r!.ok).toBe(false);
    expect(s.procs.at(-1)!.calls).toEqual([]);
    // From before install ids: adopted at boot by the plugin's current install.
    s.rawPick(null);
    await s.restart();
    expect((await s.view()).picked).toEqual(v1.picked);
    expect(s.stored()).toEqual([expect.objectContaining({ server: "acme-chat", installId: v0.plugins[0].installId })]);
  });

  it("leaves plugins out when no plugin has approved tools, and when a connector of the same name shadows it", async () => {
    const s = await setup();
    const db = openSqliteMcpConnectors(s.dataDir);
    try { db.put({ name: "acme-chat", url: "https://mcp.example/", headers: {}, tools: [{ name: "search", inputSchema: {} }], refreshedAt: "2026-12-28T00:00:00.000Z" }); } finally { db.close(); }
    const v = await s.view();
    expect("plugins" in v).toBe(false);
    expect(v.connectors.map((c: { name: string }) => c.name)).toEqual(["acme-chat"]);
    expect((await s.call("DELETE", "/api/local/mcp/acme-chat")).status).toBe(204);
    expect((await s.view()).plugins).toHaveLength(1);
    // An update that drops every tool: none left to list.
    await s.approve(await s.upload("1.0.1", []));
    expect("plugins" in (await s.view())).toBe(false);
  });
});

