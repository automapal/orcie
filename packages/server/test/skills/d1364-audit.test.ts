// #1364 acceptance audit [automapal-orcie-fe-3]: one test per box of issue 1364 (items 1-3 and the design-doc step), on main as it
// stands. A box main meets is a plain test; a box it misses would be `it.fails` with its reason (none today). Unlike the slice
// tests, every server box here runs against one connector the owner added in the UI's way (POST /api/mcp-connectors, a vault header),
// with no ~/.claude.json at all, so labels, who and approval are checked on a workspace connector, not a config one.
// The UI boxes are source checks (the form is wired into Settings and calls the routes); the renders are covered by
// apps/web/test/providers/fe3-1364-mcp-oauth.test.tsx and apps/web/test/connectors/{l1364-*,fe-1605-approval-per-tick}.test.tsx.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Fetch } from "../../src/domain/mcp-connectors.js";
import { argsHash } from "../../src/domain/mcp-permissions.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const ROOT = join(import.meta.dirname, "../../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-d1364-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const SECRET = "d1364-Canary-4tW8-long-secret";
const SPEC_URL = "https://api.example/openapi.json";
const SPEC = JSON.stringify({
  openapi: "3.0.3", info: { title: "Items", version: "1" }, servers: [{ url: "https://api.example/v1" }],
  paths: {
    "/items/{id}": { get: { operationId: "getItem", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }] } },
    "/items": { post: { operationId: "addItem", requestBody: { content: { "application/json": { schema: { type: "object" } } } } } },
  },
});

/** One host: OAuth metadata at its origin, an OpenAPI spec, and an MCP server with a read tool (`search`) and a write tool (`write`,
 *  no annotations). `moved` makes every MCP answer a redirect to the metadata address. */
function fakeHost() {
  const called: Array<{ name: string; args: unknown }> = [];
  const seen: Array<{ url: string; headers: Record<string, string>; redirect?: string }> = [];
  const st = { moved: false };
  const fetchFn: Fetch = async (url, init) => {
    seen.push({ url, headers: init.headers, ...(init.redirect !== undefined ? { redirect: init.redirect } : {}) });
    const u = new URL(url);
    if (u.pathname === "/.well-known/oauth-authorization-server")
      return Response.json({ issuer: u.origin, authorization_endpoint: `${u.origin}/authorize`, token_endpoint: `${u.origin}/token`, code_challenge_methods_supported: ["S256"] });
    if (url === SPEC_URL) return new Response(SPEC, { headers: { "content-type": "application/json" } });
    if (st.moved) return new Response("moved", { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } });
    const m = JSON.parse(init.body ?? "{}") as { id?: number; method: string; params?: { name?: string; arguments?: unknown } };
    if (m.id === undefined) return new Response(null, { status: 202 });
    if (m.method === "tools/call") called.push({ name: m.params?.name ?? "", args: m.params?.arguments });
    const result = m.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: {} }
      : m.method === "tools/list" ? { tools: [{ name: "search", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }, { name: "write", inputSchema: { type: "object" } }] }
      : { content: [{ type: "text", text: "done" }] };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }), { headers: { "content-type": "application/json", "mcp-session-id": "s" } });
  };
  return { fetchFn, called, seen, st };
}

describe("#1364 acceptance audit", () => {
  let srv: RunningServer | undefined;
  afterEach(async () => { await srv?.stop(); srv = undefined; });

  /** A server with no ~/.claude.json; the owner adds `notes` at mcp.example with a vault header; Ada in a room with member Mia. */
  async function setup() {
    const dir = tmp(), keyDir = tmp(), home = tmp();
    const cj = join(home, ".claude.json");
    const claude = new FakeProvider("claude");
    const providers = createProviderRegistry(); providers.register(claude);
    const host = fakeHost();
    const dns = new Map<string, string[]>([["mcp.example", ["93.184.216.34"]], ["api.example", ["93.184.216.35"]], ["intranet.example", ["10.0.0.1"]]]);
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude", serverKeyPath: join(keyDir, "server.key"), mcpClaudeJson: cj, mcpFetch: host.fetchFn,
      mcpResolve: async (h) => { const a = dns.get(h); if (!a) throw new Error("ENOTFOUND"); return a; } });
    const url = srv.url;
    const as = (s: { cookie: string; csrf: string }) => async (method: string, path: string, body?: unknown) => {
      const r = await fetch(url + path, { method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      const text = await r.text();
      return { status: r.status, body: (text ? JSON.parse(text) : undefined) as any, text };
    };
    const call = as(await ownerSession(url, dir, true));
    const ada = (await call("POST", "/api/agents", { name: "Ada", providerId: "claude" })).body as { id: string };
    const room = (await call("POST", "/api/rooms", { title: "Design", agentIds: [ada.id] })).body as { id: string };
    const entry = await call("POST", "/api/vault", { service: "notes-mcp", account: "me", secret: SECRET, url: "https://mcp.example/" });
    expect(entry.status).toBeLessThan(300);
    const added = await call("POST", "/api/mcp-connectors", { name: "notes", url: "https://mcp.example/mcp", auth: { kind: "header", header: "Authorization", entry: entry.body.id, bearer: true } });
    // Mia, a member of the room.
    const token = readFileSync(join(dir, "service-token"), "utf8").trim();
    const l = await fetch(`${url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email: "mia@example.com" }) });
    const cookie = (l.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    const me = await (await fetch(`${url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string; personId: string };
    expect((await call("PATCH", `/api/people/${me.personId}`, { state: "approved" })).status).toBe(200);
    expect((await call("PUT", `/api/people/${me.personId}/access`, { role: "member", canSend: true, rooms: [room.id], agents: [] })).status).toBe(200);
    const mia = as({ cookie, csrf: me.csrfToken });
    let n = 0;
    const say = (who: typeof call, text: string) => who("POST", `/api/conversations/${room.id}/messages`, { text, clientMessageId: `a${++n}` });
    const results = () => claude.turns.filter((x) => x.agentId === ada.id).at(-1)!.toolResults.filter((r) => r.name.startsWith("mcp__notes__"));
    /** One owner-only turn in which Ada calls the given tools in order; their results. */
    const turn = async (...tools: Array<[string, Record<string, unknown>]>) => {
      claude.script([{ text: "ok", tools: tools.map(([t, args]) => ({ name: `mcp__notes__${t}`, args })) }], ada.id);
      expect((await say(call, "@Ada go")).status).toBe(201);
      await srv!.idle();
      return results();
    };
    /** A turn behind Mia's "@Ada go", untainted because the owner posts after her (D91), in which Ada calls `tool`. */
    const memberTurn = async (tool: string) => {
      claude.blockNext();
      claude.script([{ text: "busy" }, { text: "ok", tools: [{ name: `mcp__notes__${tool}`, args: {} }] }]);
      expect((await say(call, "@Ada wait")).status).toBe(201);
      expect((await say(mia, "@Ada go")).status).toBe(201);
      expect((await say(call, "fine by me")).status).toBe(201);
      claude.release();
      await srv!.idle();
      return results()[0]!;
    };
    const tick = (tools: unknown[]) => call("PUT", `/api/agents/${ada.id}/mcp-connectors`, { connectors: [{ server: "notes", tools }] });
    const open = async () => (await call("GET", "/api/requests?state=open")).body.requests as Array<Record<string, any>>;
    const audits = async (kind: string) => ((await call("GET", `/api/audit?kind=${kind}`)).body.entries as Array<{ detail: string }>).map((e) => e.detail);
    return { call, mia, added, ada, turn, memberTurn, tick, open, audits, host, cj };
  }

  it("1a. the UI adds a workspace endpoint by URL plus a vault header, with no ~/.claude.json", async () => {
    const s = await setup();
    expect(existsSync(s.cj)).toBe(false);
    expect(s.added.status).toBe(201);
    expect(s.added.body).toMatchObject({ name: "notes", host: "mcp.example", source: "workspace", auth: { kind: "header" } });
    expect(s.added.body.tools.map((t: { name: string }) => t.name).sort()).toEqual(["search", "write"]);
    expect(s.added.text).not.toContain(SECRET);
    expect(s.host.seen.at(-1)!.headers["Authorization"]).toBe(`Bearer ${SECRET}`);
    // Workspace-wide: any agent can tick it.
    expect((await s.tick(["search"])).status).toBe(200);
    // The UI: Settings mounts the endpoint form, which posts to the route above or starts an OAuth sign-in.
    const form = read("apps/web/src/McpEndpointForm.tsx");
    expect(form).toMatch(/api\.addMcpEndpoint\(/);
    expect(form).toMatch(/api\.startMcpOAuth\(/);
    expect(read("apps/web/src/ConnectorsSettingsSection.tsx")).toMatch(/<McpEndpointForm\b/);
    expect(read("apps/web/src/api.ts")).toMatch(/"POST", "\/api\/mcp-connectors"/);
  });

  it("1b. OAuth sign-in starts with PKCE S256, a state and the resource", async () => {
    const s = await setup();
    const st = await s.call("POST", "/api/mcp-oauth/start", { name: "notes2", url: "https://mcp.example/mcp", clientId: "orcie-client" });
    expect(st.status).toBe(200);
    const a = new URL(st.body.authorizeUrl);
    expect(a.origin + a.pathname).toBe("https://mcp.example/authorize");
    expect(Object.fromEntries(a.searchParams)).toMatchObject({ response_type: "code", client_id: "orcie-client", code_challenge_method: "S256", resource: "https://mcp.example/mcp" });
    expect(a.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.searchParams.get("state")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // The state is bound to the owner's session: no one else can finish it.
    expect((await s.mia("POST", "/api/mcp-oauth/complete", { state: a.searchParams.get("state") })).status).not.toBe(201);
  });

  it("1c. the #642 client rules hold: a private address is refused before contact, no redirect is followed, output taints the turn", async () => {
    const s = await setup();
    const before = s.host.seen.length;
    for (const u of ["https://169.254.169.254/", "https://intranet.example/"]) {
      const r = await s.call("POST", "/api/mcp-connectors", { name: "bad", url: u, auth: { kind: "none" } });
      expect([u, r.status, r.body.code]).toEqual([u, 400, "private_address"]);
    }
    expect(s.host.seen.length).toBe(before);
    // Output taints the turn: a read, then a write in the same turn never reaches the write.
    expect((await s.tick([{ name: "write", approval: "never" }, "search"])).status).toBe(200);
    const [r, w] = await s.turn(["search", {}], ["write", { a: 1 }]);
    expect(r!.ok).toBe(true);
    expect([w!.ok, w!.out]).toEqual([false, "not available while handling untrusted input"]);
    expect(s.host.called.map((c) => c.name)).toEqual(["search"]);
    // A redirect is a failure, never followed.
    s.host.st.moved = true;
    const seen = s.host.seen.length;
    const [moved] = await s.turn(["search", {}]);
    expect(moved!.ok).toBe(false);
    expect(s.host.seen.slice(seen).length).toBeGreaterThan(0);
    expect(s.host.seen.slice(seen).every((x) => x.redirect === "error" && !x.url.includes("169.254.169.254"))).toBe(true);
    // And a redirect while adding stores nothing.
    const bad = await s.call("POST", "/api/mcp-connectors", { name: "moved", url: "https://mcp.example/other", auth: { kind: "none" } });
    expect(bad.status).toBeGreaterThanOrEqual(400);
    expect(((await s.call("GET", "/api/local/mcp")).text)).not.toContain('"moved"');
  });

  it("2a. each tool has a read or write label from its annotations, and the owner's override wins", async () => {
    const s = await setup();
    const labels = async () => ((await s.call("GET", "/api/mcp-connectors/notes/labels")).body.tools as Array<{ name: string; label: string; labelSource: string }>);
    expect((await labels()).map((t) => [t.name, t.label, t.labelSource]).sort()).toEqual([["search", "read", "annotation"], ["write", "write", "annotation"]]);
    expect((await s.call("PUT", "/api/mcp-connectors/notes/tools/search/label", { label: "write" })).status).toBe(200);
    expect((await labels()).find((t) => t.name === "search")).toMatchObject({ label: "write", labelSource: "owner" });
    // The override is what the call gate uses: search now asks like a write tool.
    expect((await s.tick(["search"])).status).toBe(200);
    const [r] = await s.turn(["search", {}]);
    expect(r!.out).toMatch(/waiting for owner approval #\d+/);
    expect(s.host.called).toEqual([]);
  });

  it("2b. permissions per agent and per person: a member's turn can't call a write tool ticked for owners", async () => {
    const s = await setup();
    // Per agent: an unticked tool is not offered.
    expect((await s.tick(["search"])).status).toBe(200);
    const [un] = await s.turn(["write", {}]);
    expect(un!.ok).toBe(false);
    // Per person: write ticked for owners (the default for write).
    expect((await s.tick([{ name: "write", approval: "never" }, "search"])).status).toBe(200);
    const m = await s.memberTurn("write");
    expect(m.ok).toBe(false);
    expect(m.out).toMatch(/not allowed for member/);
    expect((await s.memberTurn("search")).ok).toBe(true);
    expect(s.host.called.map((c) => c.name)).toEqual(["search"]);
  });

  it("2c. a write tool asks the owner before each call, and runs once after approval", async () => {
    const s = await setup();
    expect((await s.tick(["write"])).status).toBe(200);
    const args = { title: "Plan" };
    const [first] = await s.turn(["write", args]);
    expect(first!.ok).toBe(false);
    expect(first!.out).toMatch(/waiting for owner approval #\d+; call again with the same arguments after approval/);
    const [req] = await s.open();
    expect(req).toMatchObject({ kind: "approval", action: `mcp notes.write ${argsHash(args)}` });
    expect(req!.mcp).toMatchObject({ server: "notes", tool: "write", label: "write" });
    expect((await s.call("POST", `/api/requests/${req!.id}/answer`, { option: 0 })).status).toBe(200);
    const [ran] = await s.turn(["write", args]);
    expect(ran!.ok).toBe(true);
    const [again] = await s.turn(["write", args]);
    expect(again!.ok).toBe(false);
    expect(s.host.called).toEqual([{ name: "write", args }]);
    expect(await s.audits("connector.approval_used")).toEqual([`notes.write: #${req!.id} ${argsHash(args)}`]);
  });

  it("3a. an OpenAPI spec imports as a connector: pick operations, GET is read, others are write", async () => {
    const s = await setup();
    const p = await s.call("POST", "/api/mcp-connectors/openapi/parse", { url: SPEC_URL });
    expect(p.status).toBe(200);
    expect(p.body.operations.map((o: { tool: string; method: string }) => [o.tool, o.method])).toEqual([["getItem", "GET"], ["addItem", "POST"]]);
    const a = await s.call("POST", "/api/mcp-connectors", { name: "items", openapi: { url: SPEC_URL, baseUrl: "https://api.example/v1", ops: ["getItem", "addItem"] }, auth: { kind: "none" } });
    expect(a.status).toBe(201);
    expect(a.body).toMatchObject({ source: "openapi" });
    const labels = (await s.call("GET", "/api/mcp-connectors/items/labels")).body.tools as Array<{ name: string; label: string; labelSource: string }>;
    expect(labels.map((t) => [t.name, t.label, t.labelSource]).sort()).toEqual([["addItem", "write", "openapi"], ["getItem", "read", "openapi"]]);
    expect(read("apps/web/src/McpOpenApiForm.tsx")).toMatch(/api\.addMcpOpenApi\(/);
  });

  it("3b. the guide for customers' devs covers transport, auth, tools, approval and OpenAPI, with nothing left as planned", () => {
    const g = read("docs/guides/expose-mcp-endpoint.md");
    for (const w of [/transport/i, /oauth/i, /readOnlyHint/, /approv/i, /openapi/i, /redirect/i]) expect(g).toMatch(w);
    expect(g).not.toMatch(/\bplanned\b/i);
  });

  it("steps: the design doc extends agent-skills-mcp.md with data model, routes, contract, approval flow and threat model", () => {
    const d = read("docs/design/agent-skills-mcp.md");
    const s10 = d.slice(d.search(/^## 10\b/m));
    expect(s10.length).toBeGreaterThan(1000);
    expect(s10).toMatch(/#1364/);
    for (const w of [/data model/i, /routes/i, /contract/i, /approval/i, /threat/i]) expect(s10).toMatch(w);
  });
});
