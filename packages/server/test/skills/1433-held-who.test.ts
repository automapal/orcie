// Follow-up to #1433 (docs/design/agent-skills-mcp.md §10.2) [automapal-orcie-be-3]: a tick sent without a who used to store the
// default for the tool's label at tick time. A read tool ticked that way stayed owners_and_members after a Refresh held it at write
// (or the owner relabelled it write), so a member could still trigger it before the owner looked again. A missing who is now read
// live from the tool's current label; a who the owner sent ({people} or a role) is kept as sent.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Fetch } from "../../src/domain/mcp-connectors.js";
import { openSqliteMcpConnectors } from "../../src/adapters/sqlite-mcp-connectors.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-1433hw-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

interface Tool { name: string; inputSchema: unknown; annotations?: unknown }
/** An MCP server whose tools/list answers whatever `tools` holds at the time; `called` lists each tools/call. */
function fakeMcp(tools: Tool[]) {
  const called: string[] = [];
  const fetchFn: Fetch = async (_url, init) => {
    const m = JSON.parse(init.body ?? "{}") as { id?: number; method: string; params?: { name?: string } };
    if (m.id === undefined) return new Response(null, { status: 202 });
    if (m.method === "tools/call") called.push(m.params?.name ?? "");
    const result = m.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: {} }
      : m.method === "tools/list" ? { tools } : { content: [{ type: "text", text: "done" }] };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }), { headers: { "content-type": "application/json", "mcp-session-id": "s" } });
  };
  return { fetchFn, called };
}

describe("follow-up to #1433: a tick without who follows the tool's current label", () => {
  let srv: RunningServer | undefined;
  afterEach(async () => { await srv?.stop(); srv = undefined; });

  async function setup() {
    const dir = tmp(), keyDir = tmp(), home = tmp();
    const cj = join(home, ".claude.json");
    writeFileSync(cj, JSON.stringify({ mcpServers: { notes: { type: "http", url: "https://mcp.notes.example/v1" } } }));
    const claude = new FakeProvider("claude");
    const providers = createProviderRegistry(); providers.register(claude);
    const tools: Tool[] = [{ name: "search", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }];
    const mcp = fakeMcp(tools);
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude", serverKeyPath: join(keyDir, "server.key"), mcpClaudeJson: cj, mcpFetch: mcp.fetchFn, mcpResolve: async () => ["93.184.216.34"] });
    const url = srv.url;
    const as = (s: { cookie: string; csrf: string }) => async (method: string, path: string, body?: unknown) => {
      const r = await fetch(url + path, { method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      const text = await r.text();
      return { status: r.status, body: (text ? JSON.parse(text) : undefined) as any };
    };
    const call = as(await ownerSession(url, dir, true));
    const ownerId = (await call("GET", "/api/session")).body.personId as string;
    const ada = (await call("POST", "/api/agents", { name: "Ada", providerId: "claude" })).body as { id: string };
    const room = (await call("POST", "/api/rooms", { title: "Design", agentIds: [ada.id] })).body as { id: string };
    const refresh = async () => expect((await call("POST", "/api/mcp-connectors/notes/refresh", {})).status).toBe(200);
    await refresh();
    // Mia, a member of the room.
    const svc = readFileSync(join(dir, "service-token"), "utf8").trim();
    const l = await fetch(`${url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${svc}` }, body: JSON.stringify({ as: "person", email: "mia@example.com" }) });
    const cookie = (l.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    const me = await (await fetch(`${url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string; personId: string };
    expect((await call("PATCH", `/api/people/${me.personId}`, { state: "approved" })).status).toBe(200);
    expect((await call("PUT", `/api/people/${me.personId}/access`, { role: "member", canSend: true, rooms: [room.id], agents: [] })).status).toBe(200);
    const mia = as({ cookie, csrf: me.csrfToken });
    let n = 0;
    const say = (who: typeof call, text: string) => who("POST", `/api/conversations/${room.id}/messages`, { text, clientMessageId: `h${++n}` });
    /**
     * One untainted turn with Mia and the owner behind it, in which Ada calls search (as in 1364-slice1-who: the owner's later
     * line reviews Mia's, D91). The tool result.
     */
    const callAsMember = async () => {
      claude.blockNext();
      claude.script([{ text: "busy" }, { text: "ok", tools: [{ name: "mcp__notes__search", args: {} }] }]);
      expect((await say(call, "@Ada wait")).status).toBe(201);
      expect((await say(mia, "@Ada go")).status).toBe(201);
      expect((await say(call, "fine by me")).status).toBe(201);
      claude.release();
      await srv!.idle();
      const t = claude.turns.filter((x) => x.agentId === ada.id).at(-1)!;
      expect(t.prompt).toContain("@Ada go");
      return t.toolResults.find((r) => r.name === "mcp__notes__search")!;
    };
    const tick = (t: unknown) => call("PUT", `/api/agents/${ada.id}/mcp-connectors`, { connectors: [{ server: "notes", tools: [t] }] });
    const changeTool = () => { tools[0] = { name: "search", inputSchema: { type: "object", properties: { q: { type: "string" } } }, annotations: { readOnlyHint: true } }; };
    const label = (body: unknown) => call("PUT", "/api/mcp-connectors/notes/tools/search/label", body);
    const stored = () => { const db = openSqliteMcpConnectors(dir); try { return db.agent(ada.id); } finally { db.close(); } };
    return { call, ownerId, miaId: me.personId, tick, refresh, changeTool, label, stored, callAsMember, mcp };
  }

  it("a {name} tick on a read tool: open to members, then owners only once a Refresh holds it at write, open again after the owner looks", async () => {
    const s = await setup();
    expect((await s.tick({ name: "search" })).status).toBe(200);
    expect(s.stored()).toEqual([{ server: "notes", tools: ["search"] }]);
    expect((await s.callAsMember()).ok).toBe(true);
    // The server changes search's input schema: the Refresh holds it at write.
    s.changeTool();
    await s.refresh();
    expect((await s.call("GET", "/api/mcp-connectors/notes/labels")).body.tools[0]).toMatchObject({ name: "search", label: "write", labelHeld: true });
    const r = await s.callAsMember();
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/not allowed for member/);
    expect(s.mcp.called).toEqual(["search"]);
    // The owner looks again (drops the hold): the annotations' read applies, and members may trigger it again.
    expect((await s.label({ label: null })).body).toMatchObject({ label: "read", labelSource: "annotation" });
    expect((await s.callAsMember()).ok).toBe(true);
  });

  it("a {name} tick on a read tool the owner relabels write is owners only at the next call", async () => {
    const s = await setup();
    expect((await s.tick({ name: "search" })).status).toBe(200);
    expect((await s.label({ label: "write" })).status).toBe(200);
    expect((await s.callAsMember()).ok).toBe(false);
    expect((await s.label({ label: "read" })).status).toBe(200);
    expect((await s.callAsMember()).ok).toBe(true);
  });

  it("a who the owner sent is kept as sent through a hold: {people} and owners_and_members", async () => {
    // #1604 [automapal-orcie-be]: the hold makes search a write tool, which asks the owner unless ticked approval never.
    const s = await setup();
    expect((await s.tick({ name: "search", who: { people: [s.miaId, s.ownerId] }, approval: "never" })).status).toBe(200);
    s.changeTool();
    await s.refresh();
    expect(s.stored()).toEqual([{ server: "notes", tools: ["search"], who: { search: { people: [s.miaId, s.ownerId].sort() } }, approval: { search: "never" } }]);
    expect((await s.callAsMember()).ok).toBe(true);
    expect((await s.tick({ name: "search", who: "owners_and_members", approval: "never" })).status).toBe(200);
    expect(s.stored()).toEqual([{ server: "notes", tools: ["search"], who: { search: "owners_and_members" }, approval: { search: "never" } }]);
    expect((await s.callAsMember()).ok).toBe(true);
  });
});
