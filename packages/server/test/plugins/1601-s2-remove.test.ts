// #1601 slice 2 [automapal-orcie-be-4]: the uninstall test (docs/design/plugin-agent-ports.md §5 Remove, §8 slice 2). A plugin
// with messages, notify, hooks and a tool is installed, its tool is ticked on two agents, it posts (with a key, then in its thread),
// then it is removed. Every row of the Remove column is checked: no agent lists its tools, its targets, thread refs and post keys
// are gone, the hook answers 404; the room's history and the audit stay. A reinstall starts with no ticks and no targets.
// Before Remove, the row's `removes` holds what the confirm counts (§7). A fake process stands in for the container.
import { generateKeyPairSync } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { encodeSignatureFile, signPackage } from "@orcie/plugin-sdk";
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
const manifest = {
  id: "acme-chat", name: "Acme Chat", version: "1.0.0", author: "Acme", orcieApi: "^1", entry: "dist/main.js", runtime: "node20",
  ports: { messages: [{ id: "alerts", label: "Alerts", as: ["self"] }], notify: [{ id: "builds", label: "Builds" }], hooks: [{ path: "inbound" }] },
  net: [],
  tools: [{ name: "lookup", label: "read", description: "Looks up a build", inputSchema: { type: "object" } }],
};
const pkg = () => tar([["orcie-plugin.json", JSON.stringify(manifest)], ["dist/", null], ["dist/main.js", "// 1.0.0\n"]]);

type Msg = Record<string, unknown> & { result?: Record<string, unknown>; error?: { data?: { code?: string } } };
/** Registers its messages entry, notify channel and hook on initialize, says ready, answers hooks with 200, and can call the host. */
class FakePlugin implements PluginProcess {
  private out?: (c: string) => void;
  private exit?: (c: number | null) => void;
  private next = 1;
  private waiting = new Map<number, (m: Msg) => void>();
  constructor(readonly spec: PluginProcessSpec) {}
  write(line: string) {
    const m = JSON.parse(line) as Msg;
    if (typeof m.method === "string") {
      this.send({ jsonrpc: "2.0", id: m.id, result: m.method === "hook.request" ? { status: 200, body: "" } : {} });
      if (m.method === "initialize") void (async () => {
        await this.call("register", { port: "messages", id: "alerts" });
        await this.call("register", { port: "notify", id: "builds", label: "Builds" });
        await this.call("register", { port: "hooks", path: "inbound" });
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

type Who = { cookie: string; csrf: string };
const j = async (r: Response) => (await r.json()) as any;
const call = (who: Who, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
  method, headers: { cookie: who.cookie, "x-csrf-token": who.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});

describe("#1601 slice 2: Remove (§5)", () => {
  it("removes ticks, targets, thread refs and post keys, 404s the hook, keeps the room's history and the audit; a reinstall starts clean", async () => {
    const dataDir = tmp("orcie-1601rm-"), keyDir = tmp("orcie-1601rm-key-"), home = tmp("orcie-1601rm-home-");
    const claudeJson = join(home, ".claude.json");
    writeFileSync(claudeJson, JSON.stringify({ mcpServers: {} }));
    const providers = createProviderRegistry(); providers.register(new FakeProvider("claude"));
    const procs: FakePlugin[] = [];
    srv = await startServer({
      port: 0, dataDir, testLogin: true, providers, hrProviderId: "claude", serverKeyPath: join(keyDir, "automapal-orcie", "server.key"), mcpClaudeJson: claudeJson,
      plugins: { processes: (spec) => { const p = new FakePlugin(spec); procs.push(p); return p; } },
    });
    const o = await ownerSession(srv.url, dataDir, true);
    const install = async () => {
      const bytes = pkg();
      const { privateKey } = generateKeyPairSync("ed25519");
      const fd = new FormData();
      fd.append("file", new Blob([bytes as Uint8Array<ArrayBuffer>]), "plugin.tgz");
      fd.append("sig", new Blob([Buffer.from(encodeSignatureFile(signPackage({ id: "acme-chat", version: "1.0.0", bytes, privateKey })))]), "plugin.sig");
      const up = await fetch(`${srv!.url}/api/plugins/packages`, { method: "POST", headers: { cookie: o.cookie, "x-csrf-token": o.csrf }, body: fd });
      expect([200, 201]).toContain(up.status);
      expect((await call(o, "POST", "/api/plugins/acme-chat/approve", { pendingId: (await j(up)).pendingId })).status).toBe(200);
      return procs.at(-1)!;
    };
    const hook = () => fetch(`${srv!.url}/plugins/acme-chat/hook/inbound`, { method: "POST", body: "x" });
    const live = async () => { for (let i = 0; i < 100 && (await hook()).status === 404; i++) await new Promise((r) => setTimeout(r, 20)); };
    const pluginRow = async () => ((await j(await call(o, "GET", "/api/plugins"))).plugins as any[]).find((p) => p.id === "acme-chat");
    // Rows the plugin left in the database, by table (the workspace has one plugin, so plugin_id is enough).
    const rows = (table: string, col = "plugin_id") => {
      const db = new DatabaseSync(join(dataDir, "orcie.db"));
      try { return (db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${col}='acme-chat'`).get() as { n: number }).n; } finally { db.close(); }
    };
    const picked = async (agentId: string) => ((await j(await call(o, "GET", `/api/local/mcp?agentId=${agentId}`))).picked as Array<{ server: string }>).map((c) => c.server);

    let plugin = await install();
    await live();
    expect((await hook()).status).toBe(200);
    const hire = async (name: string) => (await j(await call(o, "POST", "/api/agents", { name, providerId: "claude" }))).id as string;
    const ada = await hire("Ada"), bo = await hire("Bo"), cy = await hire("Cy");
    const room = (await j(await call(o, "POST", "/api/rooms", { title: "Builds", agentIds: [] }))).id as string;
    expect((await call(o, "PUT", `/api/plugins/acme-chat/messages/alerts/target`, { target: { conversationId: room } })).status).toBe(200);

    // The owner ticks the plugin's tool on Ada and Bo (Cy has another connector's tick, which Remove leaves alone).
    const mcp = openSqliteMcpConnectors(dataDir);
    try {
      mcp.setAgent(ada, [{ server: "acme-chat", tools: ["lookup"] }]);
      mcp.setAgent(bo, [{ server: "acme-chat", tools: ["lookup"] }, { server: "notes", tools: ["search"] }]);
      mcp.setAgent(cy, [{ server: "notes", tools: ["search"] }]);
    } finally { mcp.close(); }
    expect(await picked(ada)).toEqual(["acme-chat"]);

    // It posts with a key, then in its own thread.
    const first = await plugin.call("messages.post", { entry: "alerts", text: "build green", key: "b-1" });
    expect(first.result).toMatchObject({ seq: expect.any(Number), thread: expect.any(String) });
    expect((await plugin.call("messages.post", { entry: "alerts", text: "deployed", thread: first.result!.thread })).result).toBeDefined();
    expect(rows("plugin_target")).toBe(1);
    expect(rows("plugin_thread")).toBeGreaterThan(0);
    expect(rows("plugin_post_key")).toBe(1);
    const before = (await j(await call(o, "GET", `/api/conversations/${room}/messages`))).messages as any[];
    const oldSender = before.find((m) => m.text === "build green").senderId as string;
    expect(oldSender).toMatch(/^plugin:acme-chat:/);

    // §7: what the Remove confirm counts.
    expect((await pluginRow()).removes).toEqual({ tools: 1, agents: 2, room: "Builds" });

    // Remove.
    expect((await call(o, "DELETE", "/api/plugins/acme-chat")).status).toBe(204);
    expect(await pluginRow()).toBeUndefined();
    // Agent ticks: gone for this plugin only; each agent that had them gets a line in its audit.
    expect(await picked(ada)).toEqual([]);
    expect(await picked(bo)).toEqual(["notes"]);
    expect(await picked(cy)).toEqual(["notes"]);
    expect(rows("agent_mcp", "server")).toBe(0);
    const dropped = (await j(await call(o, "GET", "/api/audit?kind=connector.removed"))).entries as Array<{ agentId?: string; detail: string }>;
    expect(dropped.map((e) => [e.agentId, e.detail]).sort()).toEqual([[ada, "acme-chat: plugin removed"], [bo, "acme-chat: plugin removed"]]);
    // Targets, thread refs, post keys: deleted. Hook route: 404.
    expect([rows("plugin_target"), rows("plugin_thread"), rows("plugin_post_key"), rows("plugin_install")]).toEqual([0, 0, 0, 0]);
    expect((await hook()).status).toBe(404);
    // History: kept, the posts still from the old sender.
    const after = (await j(await call(o, "GET", `/api/conversations/${room}/messages`))).messages as any[];
    expect(after.filter((m) => m.senderId === oldSender).map((m) => m.text)).toEqual(["build green", "deployed"]);
    // Audit: kept, and plugin.removed carries the counts (§6).
    const audit = (await j(await call(o, "GET", "/api/plugins/acme-chat/audit"))).lines as Array<{ kind: string; detail: string }>;
    expect(audit.some((l) => l.kind === "plugin.message" || l.kind === "plugin.target")).toBe(true);
    expect(audit.filter((l) => l.kind === "plugin.removed").map((l) => l.detail)).toEqual([expect.stringMatching(/^acme-chat 1\.0\.0 \S+ ticks 2 targets 1$/)]);

    // Reinstall: a new install id (a new sender), no ticks, no targets; the old key no longer answers.
    plugin = await install();
    await live();
    const row = await pluginRow();
    expect(row.targets ?? []).toEqual([]);
    expect(row.removes).toEqual({ tools: 1, agents: 0, room: "" });
    expect(await picked(ada)).toEqual([]);
    expect((await plugin.call("messages.post", { entry: "alerts", text: "again", key: "b-1" })).error?.data?.code).toBe("no_target");
    expect((await call(o, "PUT", `/api/plugins/acme-chat/messages/alerts/target`, { target: { conversationId: room } })).status).toBe(200);
    expect((await plugin.call("messages.post", { entry: "alerts", text: "again", key: "b-1" })).result).toBeDefined();
    const sender = ((await j(await call(o, "GET", `/api/conversations/${room}/messages`))).messages as any[]).find((m) => m.text === "again").senderId as string;
    expect(sender).toMatch(/^plugin:acme-chat:/);
    expect(sender).not.toBe(oldSender);
  });
});
