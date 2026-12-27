// #1364 slice 5 part 3 (docs/design/agent-skills-mcp.md §10.3 Routes, Running it, Data model): a connector imported from an
// OpenAPI spec. The parse route stores nothing; adding pins a base URL from the spec's servers and the picked operations; a call
// is built from the stored op, sent with the vault header to the checked address with no redirects; a re-import unticks a
// changed op. Owner only, second step. Author: [automapal-orcie-be-4].
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Fetch } from "../../src/domain/mcp-connectors.js";
import { openSqliteMcpConnectors } from "../../src/adapters/sqlite-mcp-connectors.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import { ADD_MCP_ERROR_CODES } from "@orcie/contract";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-1364o-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const SECRET = "oa-Canary-9kP2-long-secret";
const SPEC_URL = "https://api.example/openapi.json";
const BASE = "https://api.example/v1";
const spec = (extraQuery = false) => JSON.stringify({
  openapi: "3.0.3", info: { title: "Items", version: "1" }, servers: [{ url: BASE }],
  paths: {
    "/items/{id}": { get: { operationId: "getItem", parameters: [
      { name: "id", in: "path", required: true, schema: { type: "string" } },
      ...(extraQuery ? [{ name: "q", in: "query", schema: { type: "string" } }] : []),
    ] } },
    "/items": { post: { operationId: "addItem", requestBody: { content: { "application/json": { schema: { type: "object" } } } } } },
  },
});

type Seen = { method: string; url: string; headers: Record<string, string>; body?: string; redirect?: string };
function fakeApi() {
  const seen: Seen[] = [];
  const state: { spec: string; status?: number } = { spec: spec() };
  const fetchFn: Fetch = async (url, init) => {
    seen.push({ method: init.method ?? "GET", url, headers: init.headers, ...(init.body !== undefined ? { body: init.body } : {}), ...(init.redirect !== undefined ? { redirect: init.redirect } : {}) });
    if (url === SPEC_URL) return new Response(state.spec, { headers: { "content-type": "application/json" } });
    if (state.status) return new Response("moved", { status: state.status, headers: { location: "http://169.254.169.254/latest/meta-data/" } });
    return new Response(JSON.stringify({ got: url, auth: init.headers["Authorization"] ?? "nobody" }), { headers: { "content-type": "application/json" } });
  };
  return { fetchFn, seen, state };
}

describe("#1364 slice 5: the store keeps the openapi column", () => {
  it("openapi round-trips, other rows have none, and keepTicks drops only the ticks not kept", () => {
    const s = openSqliteMcpConnectors(tmp());
    const op = { tool: "getItem", method: "GET", pathTemplate: "/items/{id}", params: [{ name: "id", in: "path", required: true }], blocked: { headers: [], query: [] } };
    const imp = { specHash: "h", baseUrl: BASE, ops: [op] };
    s.put({ name: "items", url: BASE, headers: {}, tools: [], refreshedAt: "t", source: "openapi", auth: { kind: "none" }, openapi: imp as never });
    s.put({ name: "ws", url: "https://b.example/", headers: {}, tools: [], refreshedAt: "t", source: "workspace" });
    expect(s.get("items")).toMatchObject({ source: "openapi", openapi: imp });
    expect(s.get("ws")).not.toHaveProperty("openapi");
    s.setAgent("a1", [{ server: "items", tools: ["getItem", "addItem"] }, { server: "ws", tools: ["x"] }]);
    s.setAgent("a2", [{ server: "items", tools: ["addItem"] }]);
    s.setAgent("a3", [{ server: "items", tools: ["getItem"] }]);
    expect(s.keepTicks("items", ["getItem"])).toEqual(["a1", "a2"]);
    expect(s.agent("a1")).toEqual([{ server: "items", tools: ["getItem"] }, { server: "ws", tools: ["x"] }]);
    expect(s.agent("a2")).toEqual([]);
    expect(s.agent("a3")).toEqual([{ server: "items", tools: ["getItem"] }]);
  });
});

describe("#1364 slice 5: importing a connector from an OpenAPI spec", () => {
  let srv: RunningServer | undefined;
  afterEach(async () => { await srv?.stop(); srv = undefined; });
  async function setup(enroll = true) {
    const dir = tmp(), keyDir = tmp(), home = tmp();
    const fake = new FakeProvider("claude");
    const providers = createProviderRegistry(); providers.register(fake);
    const api = fakeApi();
    const dns = new Map<string, string[]>([["api.example", ["93.184.216.34"]], ["other.example", ["93.184.216.35"]]]);
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude", serverKeyPath: join(keyDir, "server.key"), mcpClaudeJson: join(home, ".claude.json"), mcpFetch: api.fetchFn,
      mcpResolve: async (h) => { const a = dns.get(h); if (!a) throw new Error("ENOTFOUND"); return a; } });
    const owner = await ownerSession(srv.url, dir, enroll);
    const url = srv.url;
    const as = (who: { cookie: string; csrf: string }) => async (method: string, path: string, body?: unknown) => {
      const r = await fetch(url + path, { method, headers: { cookie: who.cookie, "x-csrf-token": who.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      const text = await r.text();
      return { status: r.status, body: (text ? JSON.parse(text) : undefined) as any, text };
    };
    const call = as(owner);
    const agent = (await call("POST", "/api/agents", { name: "Wes", providerId: "claude" })).body as { id: string; dmId: string };
    return { call, as, agent, fake, api, dns, dir, url };
  }
  type S = Awaited<ReturnType<typeof setup>>;
  const audits = async (s: S, kind: string) => ((await s.call("GET", `/api/audit?kind=${kind}`)).body.entries as Array<{ detail: string }>).map((e) => e.detail);
  const entry = async (s: S) => {
    const e = await s.call("POST", "/api/vault", { service: "items-api", account: "me", secret: SECRET, url: "https://api.example/" });
    expect(e.status).toBeLessThan(300);
    return e.body.id as string;
  };
  const add = (s: S, openapi: unknown, auth: unknown = { kind: "none" }, name = "items") => s.call("POST", "/api/mcp-connectors", { name, openapi, auth });
  const list = async (s: S) => (await s.call("GET", "/api/local/mcp")).body.connectors as Array<{ name: string }>;
  const go = async (s: S, id: string, tool: string, args: Record<string, unknown>) => {
    s.fake.script([{ text: "done", tools: [{ name: `mcp__items__${tool}`, args }] }]);
    expect((await s.call("POST", `/api/conversations/${s.agent.dmId}/messages`, { text: "go", clientMessageId: id })).status).toBe(201);
    await srv!.idle();
    return s.fake.turns.at(-1)!.toolResults;
  };

  it("parse needs the second step, lists operations, servers and dropped params, and stores nothing", async () => {
    const s0 = await setup(false);
    expect((await s0.call("POST", "/api/mcp-connectors/openapi/parse", { url: SPEC_URL })).status).toBe(403);
    await srv!.stop(); srv = undefined;
    const s = await setup();
    const r = await s.call("POST", "/api/mcp-connectors/openapi/parse", { url: SPEC_URL });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ title: "Items", version: "3.0.3", servers: [{ url: BASE, usable: true }], queryApiKeys: [] });
    expect(r.body.operations.map((o: { tool: string; method: string; path: string }) => [o.tool, o.method, o.path])).toEqual([["getItem", "GET", "/items/{id}"], ["addItem", "POST", "/items"]]);
    expect(s.api.seen.map((x) => [x.method, x.url])).toEqual([["GET", SPEC_URL]]);
    const inline = await s.call("POST", "/api/mcp-connectors/openapi/parse", { spec: spec() });
    expect([inline.status, inline.body.specHash]).toEqual([200, r.body.specHash]);
    expect(await list(s)).toEqual([]);
    expect((await s.call("POST", "/api/mcp-connectors/openapi/parse", { spec: spec(), url: SPEC_URL })).body.code).toBe("bad_body");
    expect((await s.call("POST", "/api/mcp-connectors/openapi/parse", { spec: "{\"swagger\":\"2.0\"}" })).body).toMatchObject({ code: "bad_spec", reason: "not_openapi" });
  });

  it("a spec url at 169.254.169.254 (or a name resolving to a private address) is refused before any contact", async () => {
    const s = await setup();
    s.dns.set("intranet.example", ["10.0.0.1"]);
    for (const u of ["https://169.254.169.254/openapi.json", "https://intranet.example/openapi.json"]) {
      const p = await s.call("POST", "/api/mcp-connectors/openapi/parse", { url: u });
      expect([u, p.status, p.body.code]).toEqual([u, 400, "private_address"]);
      const a = await add(s, { url: u, baseUrl: BASE, ops: ["getItem"] });
      expect([u, a.status, a.body.code]).toEqual([u, 400, "private_address"]);
    }
    expect(s.api.seen).toEqual([]);
    expect(await list(s)).toEqual([]);
    expect(await audits(s, "connector.refused")).toHaveLength(4);
  });

  it("a baseUrl not in the spec's servers is refused; so is an unknown op; nothing stored", async () => {
    const s = await setup();
    for (const baseUrl of ["https://other.example/v1", "https://api.example/v2", "http://api.example/v1"]) {
      const r = await add(s, { url: SPEC_URL, baseUrl, ops: ["getItem"] });
      expect([baseUrl, r.status, r.body.code]).toEqual([baseUrl, 400, "bad_base_url"]);
    }
    expect((await add(s, { spec: spec(), baseUrl: BASE, ops: ["nope"] })).body.code).toBe("bad_ops");
    expect(await list(s)).toEqual([]);
  });

  it("adds one with a header token; a call is built from the stored op and sent with the vault header, the secret never shown", async () => {
    const s = await setup();
    const id = await entry(s);
    const r = await add(s, { url: SPEC_URL, baseUrl: `${BASE}/`, ops: ["getItem"] }, { kind: "header", header: "Authorization", entry: id, bearer: true });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ name: "items", host: "api.example", source: "openapi", auth: { kind: "header" }, tools: [{ name: "getItem" }] });
    expect(r.text).not.toContain(SECRET);
    // The spec is fetched without the vault header.
    expect(s.api.seen.at(-1)!.headers["Authorization"]).toBeUndefined();
    expect(await audits(s, "connector.added")).toEqual(["items (api.example): openapi, auth header, 1 ops"]);
    expect((await s.call("PUT", `/api/agents/${s.agent.id}/mcp-connectors`, { connectors: [{ server: "items", tools: ["getItem"] }] })).status).toBe(200);
    const out = await go(s, "m-1", "getItem", { id: "a b" });
    expect(out.map((x) => x.ok)).toEqual([true]);
    expect(s.api.seen.at(-1)).toMatchObject({ method: "GET", url: `${BASE}/items/a%20b`, headers: { Authorization: `Bearer ${SECRET}` } });
    expect(out[0]!.out).toContain("\"status\":200");
    expect(out[0]!.out).not.toContain(SECRET);
    // The refresh route is for MCP connectors: an imported one is re-imported instead.
    expect((await s.call("POST", "/api/mcp-connectors/items/refresh", {})).body.code).toBe("is_openapi");
  });

  it("'..' in a path param and an Authorization arg are refused at call time, before any request", async () => {
    const s = await setup();
    const id = await entry(s);
    expect((await add(s, { spec: spec(), baseUrl: BASE, ops: ["getItem"] }, { kind: "header", header: "Authorization", entry: id, bearer: true })).status).toBe(201);
    expect((await s.call("PUT", `/api/agents/${s.agent.id}/mcp-connectors`, { connectors: [{ server: "items", tools: ["getItem"] }] })).status).toBe(200);
    const before = s.api.seen.length;
    const dots = await go(s, "m-1", "getItem", { id: ".." });
    expect(dots.map((x) => x.ok)).toEqual([false]);
    expect(dots[0]!.out).toMatch(/".." isn't allowed/);
    const enc = await go(s, "m-2", "getItem", { id: "%2e%2e" });
    expect(enc.map((x) => x.ok)).toEqual([false]);
    const auth = await go(s, "m-3", "getItem", { id: "1", Authorization: "Bearer mine" });
    expect(auth.map((x) => x.ok)).toEqual([false]);
    expect(auth[0]!.out).toMatch(/header not allowed: Authorization/);
    expect(s.api.seen.length).toBe(before);
  });

  it("a 302 from the API is an error, and the redirect is not followed", async () => {
    const s = await setup();
    expect((await add(s, { spec: spec(), baseUrl: BASE, ops: ["getItem"] })).status).toBe(201);
    expect((await s.call("PUT", `/api/agents/${s.agent.id}/mcp-connectors`, { connectors: [{ server: "items", tools: ["getItem"] }] })).status).toBe(200);
    s.api.state.status = 302;
    const out = await go(s, "m-1", "getItem", { id: "1" });
    expect(out.map((x) => x.ok)).toEqual([false]);
    expect(s.api.seen.map((x) => x.url)).toEqual([`${BASE}/items/1`]);
  });

  it("a re-import on PATCH unticks a changed op, keeps an unchanged tick, and answers the diff counts", async () => {
    const s = await setup();
    expect((await add(s, { url: SPEC_URL, baseUrl: BASE, ops: ["getItem", "addItem"] })).status).toBe(201);
    expect((await s.call("PUT", `/api/agents/${s.agent.id}/mcp-connectors`, { connectors: [{ server: "items", tools: ["getItem", "addItem"] }] })).status).toBe(200);
    s.api.state.spec = spec(true);
    const r = await s.call("PATCH", "/api/mcp-connectors/items", { openapi: { url: SPEC_URL, baseUrl: BASE, ops: ["getItem", "addItem"] } });
    expect(r.status).toBe(200);
    expect(r.body.diff).toMatchObject({ added: 0, removed: 0, changed: 1, unchanged: 1 });
    expect(r.body.diff.ops.find((o: { tool: string }) => o.tool === "getItem")).toMatchObject({ change: "changed", ticked: false });
    expect((await s.call("GET", `/api/local/mcp?agentId=${s.agent.id}`)).body.picked).toEqual([{ server: "items", tools: ["addItem"] }]);
    expect(await audits(s, "connector.removed")).toEqual(["items: ticks on changed or removed operations dropped"]);
    expect(await audits(s, "connector.changed")).toEqual(["items (api.example): openapi, auth none, 2 ops"]);
    // An auth-only PATCH keeps the import; a url on an imported connector, or openapi on one added by URL, is refused.
    const id = await entry(s);
    expect((await s.call("PATCH", "/api/mcp-connectors/items", { auth: { kind: "header", header: "X-Api-Key", entry: id } })).body).toMatchObject({ auth: { kind: "header" }, tools: [{ name: "getItem" }, { name: "addItem" }] });
    expect((await s.call("PATCH", "/api/mcp-connectors/items", { url: BASE })).body.code).toBe("not_openapi");
  });

  // [automapal-orcie-be-4] #1364 (§10.2): an imported op's label comes from its method, after the owner's override.
  it("a GET op shows as read and a POST op as write (openapi); a changed GET op is held at write; the owner's label wins", async () => {
    const s = await setup();
    const r = await add(s, { url: SPEC_URL, baseUrl: BASE, ops: ["getItem", "addItem"] });
    expect(r.body.tools).toMatchObject([{ name: "getItem", label: "read", labelSource: "openapi" }, { name: "addItem", label: "write", labelSource: "openapi" }]);
    const labels = async () => (await s.call("GET", "/api/mcp-connectors/items/labels")).body.tools as Array<{ name: string; label: string; labelSource: string; labelHeld?: true }>;
    expect(await labels()).toMatchObject([{ name: "getItem", label: "read", labelSource: "openapi" }, { name: "addItem", label: "write", labelSource: "openapi" }]);
    // A re-import that changes the GET op holds it at write until the owner looks, and audits it.
    s.api.state.spec = spec(true);
    expect((await s.call("PATCH", "/api/mcp-connectors/items", { openapi: { url: SPEC_URL, baseUrl: BASE, ops: ["getItem", "addItem"] } })).status).toBe(200);
    expect((await labels())[0]).toMatchObject({ name: "getItem", label: "write", labelSource: "openapi", labelHeld: true });
    expect(await audits(s, "connector.label_changed")).toEqual(["items.getItem: write (the tool changed)"]);
    // The owner's label wins over the method, and survives a re-import that changes the op back.
    expect((await s.call("PUT", "/api/mcp-connectors/items/tools/addItem/label", { label: "read" })).status).toBe(200);
    expect((await s.call("PUT", "/api/mcp-connectors/items/tools/getItem/label", { label: null })).status).toBe(200);
    s.api.state.spec = spec();
    expect((await s.call("PATCH", "/api/mcp-connectors/items", { openapi: { url: SPEC_URL, baseUrl: BASE, ops: ["getItem", "addItem"] } })).status).toBe(200);
    const after = await labels();
    expect(after[1]).toMatchObject({ name: "addItem", label: "read", labelSource: "owner" });
    // getItem has no row after null, so this second change holds it again.
    expect(after[0]).toMatchObject({ name: "getItem", label: "write", labelHeld: true });
  });

  it("every refusal sends a listed code", async () => {
    const s = await setup();
    const code = async (method: string, path: string, body?: unknown) => {
      const r = await s.call(method, path, body);
      expect(ADD_MCP_ERROR_CODES).toContain(r.body.code);
      return [r.status, r.body.code];
    };
    expect(await code("POST", "/api/mcp-connectors", { name: "items", url: "https://api.example/", openapi: { spec: spec(), baseUrl: BASE, ops: [] }, auth: { kind: "none" } })).toEqual([400, "bad_body"]);
    expect(await code("POST", "/api/mcp-connectors", { name: "items", openapi: { spec: spec(), baseUrl: BASE, ops: ["getItem"], extra: 1 }, auth: { kind: "none" } })).toEqual([400, "bad_body"]);
    expect(await code("POST", "/api/mcp-connectors", { name: "items", openapi: { spec: "not a spec", baseUrl: BASE, ops: ["getItem"] }, auth: { kind: "none" } })).toEqual([400, "bad_spec"]);
    expect(await code("POST", "/api/mcp-connectors/openapi/parse", { file: "x" })).toEqual([400, "bad_body"]);
    expect(await code("POST", "/api/mcp-connectors/openapi/parse", { url: "http://api.example/openapi.json" })).toEqual([400, "bad_url"]);
    expect((await s.call("POST", "/api/mcp-connectors", { name: "ws", url: "https://api.example/mcp", auth: { kind: "none" } })).status).toBeGreaterThanOrEqual(200);
  });

  it("a member gets 404 on the parse route and on adding one", async () => {
    const s = await setup();
    const token = readFileSync(join(s.dir, "service-token"), "utf8").trim();
    const r = await fetch(`${s.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email: "mia@example.com" }) });
    const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    const me = await (await fetch(`${s.url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string; personId: string };
    const room = (await s.call("POST", "/api/rooms", { title: "Team", agentIds: [s.agent.id] })).body.id as string;
    expect((await s.call("PATCH", `/api/people/${me.personId}`, { state: "approved" })).status).toBe(200);
    expect((await s.call("PUT", `/api/people/${me.personId}/access`, { role: "member", canSend: true, rooms: [room] })).status).toBe(200);
    const member = s.as({ cookie, csrf: me.csrfToken });
    expect((await member("POST", "/api/mcp-connectors/openapi/parse", { url: SPEC_URL })).status).toBe(404);
    expect((await member("POST", "/api/mcp-connectors", { name: "items", openapi: { url: SPEC_URL, baseUrl: BASE, ops: ["getItem"] }, auth: { kind: "none" } })).status).toBe(404);
    expect(s.api.seen).toEqual([]);
  });

  // #1364 §10.4 rows 2 and 4 [automapal-orcie-be-2]: the call refuses redirects at the fetch (not only by reading the status), and
  // the connector's own header secret is hidden as [hidden] by the connector layer in what the API sends back.
  it("calls with redirect: error and hides the header secret the API echoes, in the answer and in an error", async () => {
    const s = await setup();
    const id = await entry(s);
    expect((await add(s, { spec: spec(), baseUrl: BASE, ops: ["getItem"] }, { kind: "header", header: "Authorization", entry: id, bearer: true })).status).toBe(201);
    expect((await s.call("PUT", `/api/agents/${s.agent.id}/mcp-connectors`, { connectors: [{ server: "items", tools: ["getItem"] }] })).status).toBe(200);
    const ok = await go(s, "m-1", "getItem", { id: "1" });
    expect(ok.map((x) => x.ok)).toEqual([true]);
    expect(s.api.seen.at(-1)).toMatchObject({ url: `${BASE}/items/1`, redirect: "error" });
    expect(ok[0]!.out).toContain('"auth":"Bearer [hidden]"');
    const bad = await go(s, "m-2", "getItem", { id: "1", [SECRET]: 1 });
    expect(bad.map((x) => x.ok)).toEqual([false]);
    expect(bad[0]!.out).not.toContain(SECRET);
  });
});
