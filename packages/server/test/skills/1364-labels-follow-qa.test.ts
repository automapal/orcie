// #1364 labels follow-up, QA-1 [automapal-orcie-be-3] (docs/design/agent-skills-mcp.md §10.2): a member can't read a connector's
// labels, and an annotated read tool can't dodge the hold by leaving the list for one Refresh and coming back changed (its tick
// stays meanwhile, so it would be callable again at read with no owner look).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Fetch } from "../../src/domain/mcp-connectors.js";
import { toolsGone } from "../../src/domain/mcp-permissions.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import type { McpToolLabelsView } from "@orcie/contract";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-1364qa-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

interface Tool { name: string; inputSchema: unknown; annotations?: unknown }
function fakeMcp(tools: Tool[]) {
  const fetchFn: Fetch = async (_url, init) => {
    const m = JSON.parse(init.body ?? "{}") as { id?: number; method: string };
    if (m.id === undefined) return new Response(null, { status: 202 });
    const result = m.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: {} }
      : m.method === "tools/list" ? { tools } : { content: [{ type: "text", text: "done" }] };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }), { headers: { "content-type": "application/json", "mcp-session-id": "s" } });
  };
  return fetchFn;
}

describe("#1364 labels QA (pure)", () => {
  it("a listed-before annotated read tool with no label row that a Refresh drops is held; a write one or one with a row isn't", () => {
    const ro = { readOnlyHint: true };
    const before: Tool[] = [{ name: "a", inputSchema: {}, annotations: ro }, { name: "b", inputSchema: {} }, { name: "c", inputSchema: {}, annotations: ro }, { name: "d", inputSchema: {}, annotations: ro }];
    expect(toolsGone(before, [{ name: "d", inputSchema: {}, annotations: ro }], { c: { label: "read" } })).toEqual(["a"]);
    expect(toolsGone(undefined, [], {})).toEqual([]);
  });
});

describe("#1364 labels QA: routes", () => {
  let srv: RunningServer | undefined;
  afterEach(async () => { await srv?.stop(); srv = undefined; });

  async function setup() {
    const dir = tmp(), keyDir = tmp(), home = tmp();
    const cj = join(home, ".claude.json");
    writeFileSync(cj, JSON.stringify({ mcpServers: { notes: { type: "http", url: "https://mcp.notes.example/v1" } } }));
    const claude = new FakeProvider("claude");
    const providers = createProviderRegistry(); providers.register(claude);
    const tools: Tool[] = [
      { name: "search", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
      { name: "write", inputSchema: { type: "object" } },
    ];
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude", serverKeyPath: join(keyDir, "server.key"), mcpClaudeJson: cj, mcpFetch: fakeMcp(tools), mcpResolve: async () => ["93.184.216.34"] });
    const url = srv.url;
    const as = (s: { cookie: string; csrf: string }) => async (method: string, path: string, body?: unknown) => {
      const r = await fetch(url + path, { method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      const text = await r.text();
      return { status: r.status, body: (text ? JSON.parse(text) : undefined) as any };
    };
    const call = as(await ownerSession(url, dir, true));
    const ada = (await call("POST", "/api/agents", { name: "Ada", providerId: "claude" })).body as { id: string };
    const room = (await call("POST", "/api/rooms", { title: "Design", agentIds: [ada.id] })).body as { id: string };
    const refresh = async () => expect((await call("POST", "/api/mcp-connectors/notes/refresh", {})).status).toBe(200);
    await refresh();
    // A member of the room.
    const token = readFileSync(join(dir, "service-token"), "utf8").trim();
    const l = await fetch(`${url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email: "mia@example.com" }) });
    const cookie = (l.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    const me = await (await fetch(`${url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string; personId: string };
    expect((await call("PATCH", `/api/people/${me.personId}`, { state: "approved" })).status).toBe(200);
    expect((await call("PUT", `/api/people/${me.personId}/access`, { role: "member", canSend: true, rooms: [room.id], agents: [] })).status).toBe(200);
    const mia = as({ cookie, csrf: me.csrfToken });
    const labels = async () => (await call("GET", "/api/mcp-connectors/notes/labels")).body as McpToolLabelsView;
    return { call, mia, ada, tools, refresh, labels };
  }

  it("a member can't read a connector's labels, known or not (owner routes are 404 to a member)", async () => {
    const s = await setup();
    expect((await s.call("PUT", "/api/mcp-connectors/notes/tools/write/label", { label: "read" })).status).toBe(200);
    const known = await s.mia("GET", "/api/mcp-connectors/notes/labels");
    const unknown = await s.mia("GET", "/api/mcp-connectors/nope/labels");
    expect([known.status, unknown.status]).toEqual([404, 404]);
    expect(JSON.stringify(known.body)).not.toContain("setBy");
  });

  it("a ticked read tool that leaves the list for one Refresh and comes back changed is held at write", async () => {
    const s = await setup();
    expect((await s.call("PUT", `/api/agents/${s.ada.id}/mcp-connectors`, { connectors: [{ server: "notes", tools: ["search"] }] })).status).toBe(200);
    const search = s.tools.shift()!;
    await s.refresh(); // search is gone
    s.tools.unshift({ ...search, inputSchema: { type: "object", properties: { drop: { type: "boolean" } } } });
    await s.refresh(); // back, with another input schema
    expect((await s.call("GET", `/api/local/mcp?agentId=${s.ada.id}`)).body.picked).toEqual([{ server: "notes", tools: ["search"] }]); // the tick stayed
    expect((await s.labels()).tools.find((t) => t.name === "search")).toMatchObject({ label: "write", labelSource: "annotation", labelHeld: true });
  });
});
