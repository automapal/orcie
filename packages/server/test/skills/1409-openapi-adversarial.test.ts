// #1409 adversarial check [automapal-orcie-be-4] (docs/design/agent-skills-mcp.md §10.3): attacks on the OpenAPI import's spec
// fetch (private addresses, redirects, oversize specs), base URL pinning, the vault header reaching another origin, and agents'
// ticks surviving a re-import. The one that broke: a re-import that moved the base URL to another listed server kept every tick,
// so an agent's approved tool silently started sending to a different server. Author: [automapal-orcie-be-4].
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Fetch } from "../../src/domain/mcp-connectors.js";
import { diffOpenApiImport, OPENAPI_LIMITS, type OpenApiStoredOp } from "../../src/domain/mcp-openapi.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-1409a-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const SECRET = "oa-Canary-1409-long-secret";
const SPEC_URL = "https://api.example/openapi.json";
const BASE = "https://api.example/v1";
const OTHER = "https://other.example/v1";
const spec = (servers: string[] = [BASE, OTHER, `${BASE.replace("/v1", "/v2")}`]) => JSON.stringify({
  openapi: "3.0.3", info: { title: "Items", version: "1" }, servers: servers.map((url) => ({ url })),
  paths: {
    "/items/{id}": { get: { operationId: "getItem", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }] } },
    "/items": { post: { operationId: "addItem", requestBody: { content: { "application/json": { schema: { type: "object" } } } } } },
  },
});

type Seen = { method: string; url: string; headers: Record<string, string>; redirect?: string };
function fakeApi() {
  const seen: Seen[] = [];
  const state: { spec: string } = { spec: spec() };
  const fetchFn: Fetch = async (url, init) => {
    seen.push({ method: init.method ?? "GET", url, headers: init.headers, ...(init.redirect ? { redirect: init.redirect } : {}) });
    if (url === SPEC_URL) return new Response(state.spec, { headers: { "content-type": "application/json" } });
    if (url === "https://api.example/moved.json") return new Response("", { status: 302, headers: { location: "https://169.254.169.254/latest/meta-data/" } });
    if (url === "https://api.example/big.json") return new Response(" ".repeat(OPENAPI_LIMITS.specBytes + 1) + "{}", { headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify({ got: url }), { headers: { "content-type": "application/json" } });
  };
  return { fetchFn, seen, state };
}

describe("#1409 adversarial: the OpenAPI import on main", () => {
  let srv: RunningServer | undefined;
  afterEach(async () => { await srv?.stop(); srv = undefined; });
  async function setup() {
    const dir = tmp(), keyDir = tmp(), home = tmp();
    const fake = new FakeProvider("claude");
    const providers = createProviderRegistry(); providers.register(fake);
    const api = fakeApi();
    const dns = new Map<string, string[]>([["api.example", ["93.184.216.34"]], ["other.example", ["93.184.216.35"]]]);
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude", serverKeyPath: join(keyDir, "server.key"), mcpClaudeJson: join(home, ".claude.json"), mcpFetch: api.fetchFn,
      mcpResolve: async (h) => { const a = dns.get(h); if (!a) throw new Error("ENOTFOUND"); return a; } });
    const owner = await ownerSession(srv.url, dir, true);
    const url = srv.url;
    const call = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(url + path, { method, headers: { cookie: owner.cookie, "x-csrf-token": owner.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      const text = await r.text();
      return { status: r.status, body: (text ? JSON.parse(text) : undefined) as any, text };
    };
    const agent = (await call("POST", "/api/agents", { name: "Wes", providerId: "claude" })).body as { id: string; dmId: string };
    return { call, agent, fake, api, dns };
  }
  type S = Awaited<ReturnType<typeof setup>>;
  const entry = async (s: S) => (await s.call("POST", "/api/vault", { service: "items-api", account: "me", secret: SECRET, url: "https://api.example/" })).body.id as string;
  const add = (s: S, openapi: unknown, auth: unknown = { kind: "none" }) => s.call("POST", "/api/mcp-connectors", { name: "items", openapi, auth });
  const patch = (s: S, openapi: unknown) => s.call("PATCH", "/api/mcp-connectors/items", { openapi });
  const tick = async (s: S, tools: string[]) => expect((await s.call("PUT", `/api/agents/${s.agent.id}/mcp-connectors`, { connectors: [{ server: "items", tools }] })).status).toBe(200);
  const picked = async (s: S) => (await s.call("GET", `/api/local/mcp?agentId=${s.agent.id}`)).body.picked;
  const go = async (s: S, id: string, tool: string, args: Record<string, unknown>) => {
    s.fake.script([{ text: "done", tools: [{ name: `mcp__items__${tool}`, args }] }]);
    expect((await s.call("POST", `/api/conversations/${s.agent.dmId}/messages`, { text: "go", clientMessageId: id })).status).toBe(201);
    await srv!.idle();
    return s.fake.turns.at(-1)!.toolResults;
  };

  it("spec fetch: a redirect is not followed, an oversize spec is refused, a private name is refused, on add and on re-import", async () => {
    const s = await setup();
    s.dns.set("intranet.example", ["10.0.0.1"]);
    s.dns.set("mapped.example", ["::ffff:169.254.169.254"]);
    for (const p of [(o: unknown) => s.call("POST", "/api/mcp-connectors/openapi/parse", o), (o: unknown) => add(s, { ...(o as object), baseUrl: BASE, ops: ["getItem"] })]) {
      expect((await p({ url: "https://api.example/moved.json" })).body).toMatchObject({ code: "connector_failed", reason: "http_error" });
      expect((await p({ url: "https://api.example/big.json" })).body).toMatchObject({ code: "bad_spec", reason: "too_large" });
      expect((await p({ url: "https://intranet.example/openapi.json" })).body.code).toBe("private_address");
      expect((await p({ url: "https://mapped.example/openapi.json" })).body.code).toBe("private_address");
      expect((await p({ url: "http://api.example/openapi.json" })).body.code).toBe("bad_url");
      expect((await p({ url: "https://me:pw@api.example/openapi.json" })).body.code).toBe("bad_url");
    }
    // The metadata address in the Location header was never asked for; the private names were never contacted.
    expect(s.api.seen.map((x) => x.url).filter((u) => !u.startsWith("https://api.example/"))).toEqual([]);
    // #1364 §10.4 row 2 [automapal-orcie-be-2]: the spec fetch refuses redirects at the fetch itself (a real fetch would follow a 302).
    expect(s.api.seen.filter((x) => x.url.endsWith("moved.json")).map((x) => x.redirect)).toEqual(["error", "error"]);
    expect((await add(s, { url: SPEC_URL, baseUrl: BASE, ops: ["getItem"] })).status).toBe(201);
    expect((await patch(s, { url: "https://api.example/moved.json", baseUrl: BASE, ops: ["getItem"] })).body.code).toBe("connector_failed");
    expect((await patch(s, { url: "https://api.example/big.json", baseUrl: BASE, ops: ["getItem"] })).body.reason).toBe("too_large");
  });

  it("base URL pinning: a server at a private address, a base not listed, and a path escape are refused", async () => {
    const s = await setup();
    s.dns.set("intranet.example", ["10.0.0.1"]);
    s.api.state.spec = spec([BASE, "https://intranet.example/v1", "https://10.0.0.1/v1"]);
    for (const baseUrl of ["https://intranet.example/v1", "https://10.0.0.1/v1"]) expect([baseUrl, (await add(s, { url: SPEC_URL, baseUrl, ops: ["getItem"] })).status]).toEqual([baseUrl, 400]);
    for (const baseUrl of ["https://api.example/v1/..", "https://api.example/v1/../admin", "https://api.example", "https://api.example.evil/v1"]) {
      expect([baseUrl, (await add(s, { url: SPEC_URL, baseUrl, ops: ["getItem"] })).body.code]).toEqual([baseUrl, "bad_base_url"]);
    }
    expect((await add(s, { url: SPEC_URL, baseUrl: BASE, ops: ["getItem"] })).status).toBe(201);
    await tick(s, ["getItem"]);
    const before = s.api.seen.length;
    for (const [i, id] of ["../../admin", "%252e%252e", "a/b", "a\\b"].entries()) expect((await go(s, `m-${i}`, "getItem", { id })).map((x) => x.ok)).toEqual([false]);
    expect(s.api.seen.length).toBe(before);
  });

  it("vault header: a re-import that moves the base to another origin drops the header; the same origin keeps it", async () => {
    const s = await setup();
    const id = await entry(s);
    expect((await add(s, { url: SPEC_URL, baseUrl: BASE, ops: ["getItem"] }, { kind: "header", header: "Authorization", entry: id, bearer: true })).status).toBe(201);
    // The spec is fetched without the header, on a re-import too.
    expect((await patch(s, { url: SPEC_URL, baseUrl: "https://api.example/v2", ops: ["getItem"] })).body.auth).toEqual({ kind: "header" });
    const moved = await patch(s, { url: SPEC_URL, baseUrl: OTHER, ops: ["getItem"] });
    expect([moved.status, moved.body.auth, moved.body.host]).toEqual([200, { kind: "none" }, "other.example"]);
    expect(s.api.seen.filter((x) => x.url === SPEC_URL).map((x) => x.headers["Authorization"])).toEqual([undefined, undefined, undefined]);
    await tick(s, ["getItem"]);
    expect((await go(s, "m-1", "getItem", { id: "1" })).map((x) => x.ok)).toEqual([true]);
    expect(s.api.seen.at(-1)).toMatchObject({ url: `${OTHER}/items/1` });
    expect(JSON.stringify(s.api.seen.filter((x) => x.url.startsWith("https://other.example/")))).not.toContain(SECRET);
  });

  it("ticks: a re-import that moves the base URL unticks every operation and shows them changed", async () => {
    const s = await setup();
    expect((await add(s, { url: SPEC_URL, baseUrl: BASE, ops: ["getItem", "addItem"] })).status).toBe(201);
    await tick(s, ["getItem", "addItem"]);
    // Same spec, same base (a trailing slash is the same base): ticks stay.
    const same = await patch(s, { url: SPEC_URL, baseUrl: `${BASE}/`, ops: ["getItem", "addItem"] });
    expect(same.body.diff).toMatchObject({ changed: 0, unchanged: 2 });
    expect(await picked(s)).toEqual([{ server: "items", tools: ["addItem", "getItem"] }]);
    // Another listed server: the agent's approved tools would now send to a different host, so the ticks go.
    const moved = await patch(s, { url: SPEC_URL, baseUrl: OTHER, ops: ["getItem", "addItem"] });
    expect(moved.status).toBe(200);
    expect(moved.body.diff).toMatchObject({ added: 0, removed: 0, changed: 2, unchanged: 0 });
    expect(moved.body.diff.ops).toEqual([
      { tool: "getItem", change: "changed", label: "write", ticked: false, fields: ["baseUrl"] },
      { tool: "addItem", change: "changed", label: "write", ticked: false, fields: ["baseUrl"] },
    ]);
    expect(await picked(s)).toEqual([]);
  });

  it("ticks: a move of the base path on the same origin is a change too", async () => {
    const s = await setup();
    expect((await add(s, { url: SPEC_URL, baseUrl: BASE, ops: ["getItem", "addItem"] })).status).toBe(201);
    await tick(s, ["getItem", "addItem"]);
    const r = await patch(s, { url: SPEC_URL, baseUrl: "https://api.example/v2", ops: ["getItem"] });
    expect(r.body.diff).toMatchObject({ changed: 1, removed: 1, unchanged: 0 });
    expect(await picked(s)).toEqual([]);
  });

  it("diffOpenApiImport marks every op changed when the base URL moves, and keeps them when it doesn't", () => {
    const op: OpenApiStoredOp = { tool: "getItem", method: "GET", pathTemplate: "/items/{id}", params: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], blocked: { headers: [], query: [] } };
    expect(diffOpenApiImport([op], [op], ["getItem"], { before: BASE, after: BASE }).unchanged).toEqual(["getItem"]);
    const d = diffOpenApiImport([op], [op], ["getItem"], { before: BASE, after: OTHER });
    expect([d.changed, d.unchanged, d.ops[0]!.fields]).toEqual([["getItem"], [], ["baseUrl"]]);
    expect(diffOpenApiImport([op], [op], ["getItem"]).unchanged).toEqual(["getItem"]);
  });
});
