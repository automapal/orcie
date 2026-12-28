// #642 slice 2 end to end: the real server, the real Claude provider and the real agent service, with be-4's connector bridge
// (mcp.js built from the agent package, started with the env claudeArgs gives it). A ticked connector tool runs bridge -> service
// -> server -> the owner's MCP server, its output hidden; an unticked one is refused by the bridge and by the service; a held
// (limited, not relaxed) turn gets no bridge and its connector calls are refused.
// Author: [automapal-orcie-be-3].
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { createAgentService } from "@orcie/agent/service";
import { claudeArgs, toolAllowed, withDecide, type RunInput, type TurnLine } from "@orcie/agent/claude";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createClaudeProvider } from "../../src/adapters/claude-provider.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { createAgentContainers } from "../../src/domain/agent-containers.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import type { Fetch } from "../../src/domain/mcp-connectors.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const SECRET = "mcp-Canary-e2e-7Qx-long-secret";
let out: string; let dir: string; let keyDir: string; let srv: RunningServer | undefined; let svc: Server | undefined;
const kids: ChildProcessWithoutNullStreams[] = [];
beforeAll(() => { out = mkdtempSync(join(tmpdir(), "orcie-642e2e-mcp-")); execFileSync("npx", ["tsc", "-p", "tsconfig.build.json", "--outDir", out], { cwd: join(import.meta.dirname, "..", "..", "..", "agent") }); }, 120_000);
afterAll(() => rmSync(out, { recursive: true, force: true }));
afterEach(async () => { for (const k of kids.splice(0)) k.kill(); svc?.close(); svc = undefined; await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); rmSync(keyDir, { recursive: true, force: true }); });

/** The owner's remote MCP server, seen by the server only. */
function fakeMcp() {
  const calls: Array<{ name?: string; auth?: string }> = [];
  const fetchFn: Fetch = async (_url, init) => {
    const m = JSON.parse(init.body ?? "{}") as { id?: number; method: string; params?: { name?: string; arguments?: unknown } };
    if (m.id === undefined) return new Response(null, { status: 202 });
    if (m.method === "tools/call") calls.push({ name: m.params?.name, auth: init.headers["Authorization"] });
    const result = m.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: {} }
      : m.method === "tools/list" ? { tools: [{ name: "search", description: "Find notes", inputSchema: { type: "object" } }, { name: "write", inputSchema: { type: "object" } }] }
      : { content: [{ type: "text", text: `found ${JSON.stringify(m.params?.arguments)} for ${init.headers["Authorization"] ?? "nobody"}` }] };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }), { headers: { "content-type": "application/json", "mcp-session-id": "s-1" } });
  };
  return { fetchFn, calls };
}

/** Starts the bridge as the CLI would, from claudeArgs' --mcp-config entry, and speaks JSON-RPC lines to it. */
function bridge(env: Record<string, string>) {
  const child = spawn("node", [join(out, "mcp.js")], { env: { PATH: process.env["PATH"]!, ...env } });
  kids.push(child);
  const lines: any[] = []; let buf = "";
  child.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  let id = 0;
  return async (method: string, params?: object) => {
    const n = ++id; child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, ...(params ? { params } : {}) }) + "\n");
    for (let i = 0; i < 1500 && !lines.some((l) => l.id === n); i++) await new Promise((r) => setTimeout(r, 10));
    return lines.find((l) => l.id === n);
  };
}

it("a ticked connector tool runs through the bridge to the owner's MCP server; unticked and held ones are refused", async () => {
  dir = mkdtempSync(join(tmpdir(), "orcie-642e2e-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-642e2e-key-"));
  const home = mkdtempSync(join(dir, "home-")), cj = join(home, ".claude.json");
  writeFileSync(cj, JSON.stringify({ mcpServers: { notes: { type: "http", url: "https://mcp.notes.example/v1", headers: { Authorization: "Bearer from-config" } } } }));
  const credentials = openFileCredentials(dir, "default"); credentials.put("provider", "claude", "sk-ant-oat01-abcdefghijklmnopqrstuvwxyz");
  const runtime = new FakeRuntime();
  const containers = createAgentContainers({ runtime, credentials, image: "orcie-agent:1", dataDir: dir });
  const providers = createProviderRegistry();
  providers.register(createClaudeProvider({ runtime, credentials, agentToken: containers.token }));
  const mcp = fakeMcp();
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, containers, hrProviderId: "claude", hrModel: "sonnet", serverKeyPath: join(keyDir, "server.key"), mcpClaudeJson: cj, mcpFetch: mcp.fetchFn });
  await srv.idle();

  // What the scripted CLI saw and got, per turn.
  const seen: Record<string, any> = {};
  let serviceUrl = "";
  const post = async (path: string, token: string, body: unknown) => {
    const r = await fetch(`${serviceUrl}${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() as any };
  };
  const runner = async function* (input: RunInput): AsyncGenerator<TurnLine> {
    const tools = { url: `${serviceUrl}/tool`, token: input.tools!.token }; // the service's in-container URL, as the test reaches it
    const args = claudeArgs({ ...input, tools });
    const at = args.indexOf("--mcp-config"); // a held turn has no MCP servers at all
    const servers = (at < 0 ? {} : JSON.parse(args[at + 1]!).mcpServers) as Record<string, { env: Record<string, string> }>;
    const s: any = { connectorTools: input.connectorTools, limited: input.limited, servers: Object.keys(servers).sort(), allowed: args[args.indexOf("--allowedTools") + 1]!.split(",").filter((t) => t.startsWith("mcp__notes__")), argsText: JSON.stringify(args) };
    if (input.prompt.includes("held turn")) {
      s.listing = await post("/connector-tools", tools.token, { server: "notes" });
      s.direct = await post("/tool", tools.token, { name: "mcp__notes__search", args: {} });
      seen["held"] = s;
    } else {
      const ask = bridge(servers["notes"]!.env);
      s.list = (await ask("tools/list"))?.result?.tools;
      s.search = (await ask("tools/call", { name: "search", arguments: { q: "plan" } }))?.result;
      s.write = (await ask("tools/call", { name: "write", arguments: {} }))?.error;
      s.writeDirect = await post("/tool", tools.token, { name: "mcp__notes__write", args: {} });
      s.again = (await ask("tools/call", { name: "search", arguments: { q: "again" } }))?.result;
      seen["dm"] = s;
    }
    yield { type: "text", text: "done" };
  };
  const hrToken = containers.token("hr")!;
  svc = createAgentService({ token: hrToken, runner: withDecide(runner, toolAllowed), toolUrl: "http://in-container/tool" });
  await new Promise<void>((r) => svc!.listen(0, "127.0.0.1", () => r()));
  const port = (svc.address() as AddressInfo).port;
  serviceUrl = `http://127.0.0.1:${port}`;
  const realInspect = runtime.inspect.bind(runtime);
  runtime.inspect = async (id: string) => { const i = await realInspect(id); return i.state === "running" ? { ...i, hostPort: port } : i; };

  // The owner, past the second sign-in step, connects the server with a vault secret and ticks one of its two tools for HR.
  const { cookie, csrf } = await ownerSession(srv.url, dir, true);
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(srv!.url + path, { method, headers: { cookie, "x-csrf-token": csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await r.text();
    return { status: r.status, body: (text ? JSON.parse(text) : undefined) as any };
  };
  const entry = await call("POST", "/api/vault", { service: "notes-mcp", account: "me", secret: SECRET, url: "https://mcp.notes.example/" });
  expect(entry.status).toBeLessThan(300);
  expect((await call("POST", "/api/mcp-connectors/notes/refresh", { secrets: { Authorization: { entry: entry.body.id, bearer: true } } })).status).toBe(200);
  expect((await call("PUT", "/api/agents/hr/mcp-connectors", { connectors: [{ server: "notes", tools: [{ name: "search", approval: "never" }] }] })).status).toBe(200);
  const hr = (await call("GET", "/api/agents")).body.agents.find((a: any) => a.id === "hr");

  expect((await call("POST", `/api/conversations/${hr.dmId}/messages`, { text: "look up the plan", clientMessageId: "e2e-1" })).status).toBe(201);
  await srv.idle();
  const dm = seen["dm"];
  expect(dm).toBeDefined();
  // Offered: the ticked tool only, with no URL or secret; one bridge for it next to orcie's own.
  expect(dm.connectorTools).toEqual([{ server: "notes", tools: [{ name: "search", description: "Find notes", inputSchema: { type: "object" } }] }]);
  expect(dm.servers).toEqual(["notes", "orcie"]);
  expect(dm.allowed).toEqual(["mcp__notes__search"]);
  expect(dm.argsText).not.toMatch(/mcp\.notes\.example|Canary|from-config/);
  expect(dm.list).toEqual([{ name: "search", description: "Find notes", inputSchema: { type: "object" } }]);
  // The ticked call ran at the owner's MCP server with the vault secret, and came back with it hidden.
  expect(dm.search).toEqual({ content: [{ type: "text", text: 'found {"q":"plan"} for Bearer [hidden]' }], isError: false });
  expect(mcp.calls).toEqual([{ name: "search", auth: `Bearer ${SECRET}` }]);
  // Unticked: the bridge does not know it, and the service refuses the full name before it reaches the server.
  expect(dm.write.message).toBe("unknown tool");
  expect(dm.writeDirect).toEqual({ status: 400, body: { error: "bad request" } });
  // The connector's output tainted the turn: the server refuses the next connector call, even the ticked one.
  expect(dm.again.isError).toBe(true);
  expect(JSON.stringify(dm.again)).toMatch(/untrusted input/);
  expect(mcp.calls).toHaveLength(1);

  // A held turn (a limited model outside relaxed mode), straight to the service as the server would send it: no bridge, nothing
  // listed, and the connector call refused by the service.
  const r = await fetch(`${serviceUrl}/turn`, { method: "POST", headers: { authorization: `Bearer ${hrToken}`, "content-type": "application/json" }, body: JSON.stringify({ prompt: "held turn", model: "sonnet", limited: true, serverDecides: true, connectorTools: dm.connectorTools }) });
  expect(r.status).toBe(200);
  const heldText = await r.text();
  expect(seen["held"], heldText).toBeDefined();
  const held = seen["held"];
  expect(held.limited).toBe(true);
  expect(held.servers).toEqual([]);
  expect(held.allowed).toEqual([]);
  expect(held.listing).toEqual({ status: 200, body: { tools: [] } });
  expect(held.direct).toEqual({ status: 400, body: { error: "bad request" } });
  expect(toolAllowed("mcp__notes__search", false, false, false, true, false, new Set(["mcp__notes__search"]))).toBe(false);
  expect(mcp.calls).toHaveLength(1);
}, 60_000);
