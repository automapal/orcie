// #1364 end to end through the HTTP routes (docs/design/agent-skills-mcp.md §10): the owner adds an MCP connector by URL (a mock
// server), imports an OpenAPI connector, ticks a tool on each with a who line naming people, and then an agent's call is allowed
// on a turn a listed person triggered and refused on one an unlisted person triggered. Author: [automapal-orcie-be-2].
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Fetch } from "../../src/domain/mcp-connectors.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-1364e2e-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const MCP_URL = "https://mcp.example/mcp";
const SPEC_URL = "https://api.example/openapi.json";
const BASE = "https://api.example/v1";
const SPEC = JSON.stringify({
  openapi: "3.0.3", info: { title: "Items", version: "1" }, servers: [{ url: BASE }],
  paths: { "/items": { post: { operationId: "addItem", requestBody: { content: { "application/json": { schema: { type: "object" } } } } } } },
});

/** One fetch for both backends: a mock MCP server at MCP_URL (tools `search`, read, and `write`) and the OpenAPI host. */
function backends() {
  const mcpCalls: string[] = [];
  const apiCalls: string[] = [];
  const fetchFn: Fetch = async (url, init) => {
    if (url === SPEC_URL) return new Response(SPEC, { headers: { "content-type": "application/json" } });
    if (url.startsWith(BASE)) {
      apiCalls.push(`${init.method ?? "GET"} ${url}`);
      return new Response(JSON.stringify({ id: "i-1" }), { headers: { "content-type": "application/json" } });
    }
    if (url !== MCP_URL) return new Response("no such host", { status: 404 });
    const m = JSON.parse(init.body ?? "{}") as { id?: number; method: string; params?: { name?: string } };
    if (m.id === undefined) return new Response(null, { status: 202 });
    if (m.method === "tools/call") mcpCalls.push(m.params?.name ?? "");
    const result = m.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: {} }
      : m.method === "tools/list" ? { tools: [{ name: "search", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }, { name: "write", inputSchema: { type: "object" } }] }
      : { content: [{ type: "text", text: "written" }] };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }), { headers: { "content-type": "application/json", "mcp-session-id": "s" } });
  };
  return { fetchFn, mcpCalls, apiCalls };
}

describe("#1364 end to end: connectors by URL and OpenAPI, ticked with who, called for a listed person only", () => {
  let srv: RunningServer | undefined;
  afterEach(async () => { await srv?.stop(); srv = undefined; });

  it("a listed member's turn runs both ticked tools; an unlisted member's turn is refused both", async () => {
    const dir = tmp(), keyDir = tmp(), home = tmp();
    const claude = new FakeProvider("claude");
    const providers = createProviderRegistry(); providers.register(claude);
    const be = backends();
    const dns = new Map<string, string[]>([["mcp.example", ["93.184.216.34"]], ["api.example", ["93.184.216.35"]]]);
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude", serverKeyPath: join(keyDir, "server.key"), mcpClaudeJson: join(home, ".claude.json"), mcpFetch: be.fetchFn,
      mcpResolve: async (h) => { const a = dns.get(h); if (!a) throw new Error("ENOTFOUND"); return a; } });
    const url = srv.url;
    const as = (s: { cookie: string; csrf: string }) => async (method: string, path: string, body?: unknown) => {
      const r = await fetch(url + path, { method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      const text = await r.text();
      return { status: r.status, body: (text ? JSON.parse(text) : undefined) as any };
    };
    const owner = as(await ownerSession(url, dir, true));
    const ownerId = (await owner("GET", "/api/session")).body.personId as string;
    const ada = (await owner("POST", "/api/agents", { name: "Ada", providerId: "claude" })).body as { id: string };
    const room = (await owner("POST", "/api/rooms", { title: "Design", agentIds: [ada.id] })).body as { id: string };
    // Two members of the room, Mia and Ben.
    const token = readFileSync(join(dir, "service-token"), "utf8").trim();
    const member = async (email: string) => {
      const l = await fetch(`${url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email }) });
      const cookie = (l.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
      const me = await (await fetch(`${url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string; personId: string };
      expect((await owner("PATCH", `/api/people/${me.personId}`, { state: "approved" })).status).toBe(200);
      expect((await owner("PUT", `/api/people/${me.personId}/access`, { role: "member", canSend: true, rooms: [room.id], agents: [] })).status).toBe(200);
      return { id: me.personId, call: as({ cookie, csrf: me.csrfToken }) };
    };
    const mia = await member("mia@example.com");
    const ben = await member("ben@example.com");

    // 1. Add an MCP connector by URL.
    const ws = await owner("POST", "/api/mcp-connectors", { name: "ws", url: MCP_URL, auth: { kind: "none" } });
    expect(ws.status).toBe(201);
    expect(ws.body).toMatchObject({ name: "ws", source: "workspace", tools: [{ name: "search" }, { name: "write" }] });
    // 2. Import an OpenAPI connector.
    const items = await owner("POST", "/api/mcp-connectors", { name: "items", openapi: { url: SPEC_URL, baseUrl: BASE, ops: ["addItem"] }, auth: { kind: "none" } });
    expect(items.status).toBe(201);
    expect(items.body).toMatchObject({ name: "items", source: "openapi", tools: [{ name: "addItem" }] });
    // 3. Tick a tool on each with a who line naming Mia. The owner is behind every member turn below (the owner's post clears the taint),
    // and who matches people exactly, so the owner is listed too; Ben is not.
    const who = { people: [mia.id, ownerId] };
    const t = await owner("PUT", `/api/agents/${ada.id}/mcp-connectors`, { connectors: [{ server: "ws", tools: [{ name: "write", who, approval: "never" }] }, { server: "items", tools: [{ name: "addItem", who, approval: "never" }] }] });
    expect(t.status).toBe(200);

    // 4. A turn in which Ada calls one tool, triggered by a member's "@Ada go". A member's line taints a turn (a tainted turn
    // never reaches a connector) unless the owner posts after it, so the owner does while Ada is busy with an earlier turn.
    // Connector output taints the turn too (D30), so each turn makes one connector call.
    let n = 0;
    const say = (who: typeof owner, text: string) => who("POST", `/api/conversations/${room.id}/messages`, { text, clientMessageId: `e${++n}` });
    const turnFor = async (by: typeof owner, tool: string, args: Record<string, unknown>) => {
      claude.blockNext();
      claude.script([{ text: "busy" }, { text: "ok", tools: [{ name: tool, args }] }]);
      expect((await say(owner, "@Ada wait")).status).toBe(201);
      expect((await say(by, "@Ada go")).status).toBe(201);
      expect((await say(owner, "fine by me")).status).toBe(201);
      claude.release();
      await srv!.idle();
      const turn = claude.turns.filter((x) => x.agentId === ada.id).at(-1)!;
      expect(turn.prompt).toContain("@Ada go");
      return turn.toolResults.find((r) => r.name === tool)!;
    };
    const write = (by: typeof owner) => turnFor(by, "mcp__ws__write", {});
    const addItem = (by: typeof owner) => turnFor(by, "mcp__items__addItem", { body: { title: "x" } });

    // Mia is listed: both run and reach their backends.
    const w1 = await write(mia.call);
    expect(w1.ok, w1.out).toBe(true);
    const a1 = await addItem(mia.call);
    expect(a1.ok, a1.out).toBe(true);
    expect(be.mcpCalls).toEqual(["write"]);
    expect(be.apiCalls).toEqual([`POST ${BASE}/items`]);

    // Ben is not: both are refused and neither backend is reached.
    const w2 = await write(ben.call);
    expect([w2.ok, w2.out]).toEqual([false, expect.stringMatching(/not allowed for member/)]);
    const a2 = await addItem(ben.call);
    expect([a2.ok, a2.out]).toEqual([false, expect.stringMatching(/not allowed for member/)]);
    expect(be.mcpCalls).toEqual(["write"]);
    expect(be.apiCalls).toEqual([`POST ${BASE}/items`]);
    const called = ((await owner("GET", "/api/audit?kind=connector.called")).body.entries as Array<{ detail: string }>).map((e) => e.detail);
    expect(called).toEqual(expect.arrayContaining(["ws.write: refused (not allowed for member)", "items.addItem: refused (not allowed for member)"]));
  });
});
