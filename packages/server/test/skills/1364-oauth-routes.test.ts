// #1364 slice 4 part 2: the OAuth sign-in routes for a workspace connector (docs/design/agent-skills-mcp.md §10.1 "OAuth"). The
// owner starts with the server's RFC 8414 metadata read through the private-address check, the public callback only parks the
// code on its state, and the session that started completes it. The row keeps only vault entry ids; the tool call carries the
// bearer; the entries go on DELETE and on a URL change to a new origin.
// Author: [automapal-orcie-be].
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Fetch } from "../../src/domain/mcp-connectors.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import { base32Decode, codeAt } from "../../src/domain/totp.js";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-1364o-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const ACCESS = "at-Canary-9fK2-access-token", REFRESH = "rt-Canary-3pQ8-refresh-token";

/** One host plays the authorization server (metadata at its origin, /authorize, /token) and the MCP server at /mcp. */
function fakeHost() {
  const seen: Array<{ url: string; auth?: string; body?: string }> = [];
  const st = { tokenStatus: 200, metadataOk: true, issued: 0 };
  const fetchFn: Fetch = async (url, init) => {
    const u = new URL(url);
    if (u.pathname === "/.well-known/oauth-authorization-server") {
      seen.push({ url });
      if (!st.metadataOk) return new Response("nope", { status: 404 });
      return Response.json({ issuer: u.origin, authorization_endpoint: `${u.origin}/authorize`, token_endpoint: `${u.origin}/token`, code_challenge_methods_supported: ["S256"] });
    }
    if (u.pathname === "/token") {
      seen.push({ url, body: init.body });
      if (st.tokenStatus !== 200) return new Response("no", { status: st.tokenStatus });
      st.issued++;
      return Response.json({ access_token: `${ACCESS}-${st.issued}`, token_type: "Bearer", expires_in: 3600, refresh_token: `${REFRESH}-${st.issued}` });
    }
    const m = JSON.parse(init.body ?? "{}") as { id?: number; method: string };
    const auth = init.headers["Authorization"] ?? init.headers["authorization"];
    seen.push({ url, ...(auth !== undefined ? { auth } : {}) });
    if (u.hostname !== "open.example" && !auth?.startsWith(`Bearer ${ACCESS}`)) return new Response("who", { status: 401 });
    if (m.id === undefined) return new Response(null, { status: 202 });
    const result = m.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: {} }
      : m.method === "tools/list" ? { tools: [{ name: "search", inputSchema: { type: "object" } }] }
      : { content: [{ type: "text", text: `found with ${auth}` }] };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }), { headers: { "content-type": "application/json", "mcp-session-id": "s-1" } });
  };
  return { fetchFn, seen, st };
}

describe("#1364 slice 4: signing a workspace connector in with OAuth", () => {
  let srv: RunningServer | undefined;
  afterEach(async () => { await srv?.stop(); srv = undefined; });
  async function setup(enroll = true) {
    const dir = tmp(), keyDir = tmp(), home = tmp();
    const cj = join(home, ".claude.json");
    writeFileSync(cj, JSON.stringify({ mcpServers: { fromcfg: { type: "http", url: "https://cfg.example/" } } }));
    const fake = new FakeProvider("claude");
    const providers = createProviderRegistry(); providers.register(fake);
    const host = fakeHost();
    const dns = new Map<string, string[]>([["mcp.example", ["93.184.216.34"]], ["other.example", ["93.184.216.35"]], ["open.example", ["93.184.216.36"]], ["intranet.example", ["10.0.0.1"]]]);
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude", serverKeyPath: join(keyDir, "server.key"), mcpClaudeJson: cj, mcpFetch: host.fetchFn,
      mcpResolve: async (h) => { const a = dns.get(h); if (!a) throw new Error("ENOTFOUND"); return a; } });
    const url = srv.url;
    const as = (s: { cookie: string; csrf: string }) => async (method: string, path: string, body?: unknown) => {
      const r = await fetch(url + path, { method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      const text = await r.text();
      return { status: r.status, body: (text ? JSON.parse(text) : undefined) as any, text };
    };
    const owner = await ownerSession(url, dir, enroll);
    const call = as(owner);
    const back = async (query: string) => {
      const r = await fetch(`${url}/api/mcp-oauth/callback?${query}`, { redirect: "manual" });
      await r.text();
      return { status: r.status, location: r.headers.get("location") };
    };
    const agent = (await call("POST", "/api/agents", { name: "Wes", providerId: "claude" })).body as { id: string; dmId: string };
    return { call, as, back, agent, fake, host, dns, dir, url };
  }
  type S = Awaited<ReturnType<typeof setup>>;
  const vaultIds = async (s: S) => ((await s.call("GET", "/api/vault")).body.entries as Array<{ id: string; service: string }>);
  const signIn = async (s: S, name = "ws", url = "https://mcp.example/mcp") => {
    const st = await s.call("POST", "/api/mcp-oauth/start", { name, url, clientId: "orcie-client" });
    expect(st.status).toBe(200);
    const state = new URL(st.body.authorizeUrl).searchParams.get("state")!;
    expect(await s.back(`state=${state}&code=code-1`)).toEqual({ status: 302, location: "/settings?mcp_oauth=back" });
    return { state, done: await s.call("POST", "/api/mcp-oauth/complete", { state }) };
  };

  it("needs the second sign-in step", async () => {
    const s = await setup(false);
    expect((await s.call("POST", "/api/mcp-oauth/start", { name: "ws", url: "https://mcp.example/mcp", clientId: "c" })).status).toBe(403);
    expect((await s.call("POST", "/api/mcp-oauth/complete", { state: "x" })).status).toBe(403);
  });

  it("start → callback → complete stores an oauth row; the view and the audit never carry a token", async () => {
    const s = await setup();
    const st = await s.call("POST", "/api/mcp-oauth/start", { name: "ws", url: "https://mcp.example/mcp", clientId: "orcie-client", scopes: ["read"] });
    expect(st.status).toBe(200);
    const a = new URL(st.body.authorizeUrl);
    expect(a.origin + a.pathname).toBe("https://mcp.example/authorize");
    expect(Object.fromEntries(a.searchParams)).toMatchObject({ response_type: "code", client_id: "orcie-client", code_challenge_method: "S256", resource: "https://mcp.example/mcp", scope: "read" });
    expect(a.searchParams.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api\/mcp-oauth\/callback$/);
    expect(a.searchParams.get("state")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const state = a.searchParams.get("state")!;
    // The completion waits for the browser to come back.
    expect((await s.call("POST", "/api/mcp-oauth/complete", { state })).body.code).toBe("bad_state");
    expect(await s.back(`state=unknown&code=c`)).toEqual({ status: 302, location: "/settings?mcp_oauth=error" });
    expect(await s.back(`state=${state}&code=code-1`)).toEqual({ status: 302, location: "/settings?mcp_oauth=back" });
    const done = await s.call("POST", "/api/mcp-oauth/complete", { state });
    expect(done.status).toBe(201);
    expect(done.body).toMatchObject({ name: "ws", host: "mcp.example", source: "workspace", auth: { kind: "oauth" }, tools: [{ name: "search" }] });
    expect(done.text).not.toContain(ACCESS);
    expect(done.text).not.toContain("orcie-client");
    const token = s.host.seen.find((x) => x.url.endsWith("/token"))!;
    expect(Object.fromEntries(new URLSearchParams(token.body))).toMatchObject({ grant_type: "authorization_code", code: "code-1", resource: "https://mcp.example/mcp", client_id: "orcie-client" });
    expect(s.host.seen.at(-1)!.auth).toBe(`Bearer ${ACCESS}-1`);
    // Single use: the same state can't complete twice.
    expect((await s.call("POST", "/api/mcp-oauth/complete", { state })).body.code).toBe("bad_state");
    const list = JSON.stringify((await s.call("GET", "/api/local/mcp")).body);
    expect(list).not.toContain(ACCESS); expect(list).not.toContain(REFRESH);
    const audit = JSON.stringify((await s.call("GET", "/api/audit?kind=connector.oauth_signed_in")).body.entries);
    expect(audit).toContain("ws (mcp.example)");
    expect(audit).not.toContain(ACCESS);
  });

  it("a tool call carries the bearer token, and its output is cut of it", async () => {
    const s = await setup();
    expect((await signIn(s)).done.status).toBe(201);
    expect((await s.call("PUT", `/api/agents/${s.agent.id}/mcp-connectors`, { connectors: [{ server: "ws", tools: ["search"] }] })).status).toBe(200);
    s.fake.script([{ text: "done", tools: [{ name: "mcp__ws__search", args: {} }] }]);
    expect((await s.call("POST", `/api/conversations/${s.agent.dmId}/messages`, { text: "go", clientMessageId: "m-1" })).status).toBe(201);
    await srv!.idle();
    const r = s.fake.turns.at(-1)!.toolResults;
    expect(r.map((x) => x.ok)).toEqual([true]);
    expect(s.host.seen.at(-1)!.auth).toBe(`Bearer ${ACCESS}-1`);
    expect(JSON.stringify(r)).not.toContain(ACCESS);
  });

  it("another session can't complete the flow, and its try leaves it to the session that started it", async () => {
    const s = await setup(false);
    // Two owner sessions that both passed the second step: the first enrolls, the second verifies with the next step's code.
    const login = async () => {
      const l = await fetch(`${s.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(s.dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
      const cookie = (l.headers.get("set-cookie") ?? "").split(";")[0]!;
      const csrf = ((await (await fetch(`${s.url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string }).csrfToken;
      return { cookie, csrf };
    };
    const step = async (c: { cookie: string; csrf: string }, path: string, code: string) => {
      const r = await fetch(s.url + path, { method: "POST", headers: { "content-type": "application/json", cookie: c.cookie, "x-csrf-token": c.csrf }, body: JSON.stringify({ code }) });
      expect(r.status).toBeLessThan(300);
      const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] || c.cookie;
      return { cookie, csrf: ((await (await fetch(`${s.url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string }).csrfToken };
    };
    const a0 = await login();
    const secret = base32Decode(((await (await fetch(`${s.url}/api/2fa/enroll`, { method: "POST", headers: { "content-type": "application/json", cookie: a0.cookie, "x-csrf-token": a0.csrf }, body: "{}" })).json()) as { secret: string }).secret);
    const now = Math.floor(Date.now() / 30_000);
    const mine = s.as(await step(a0, "/api/2fa/confirm", codeAt(secret, now)));
    const other = s.as(await step(await login(), "/api/2fa/verify", codeAt(secret, now + 1)));
    const st = await mine("POST", "/api/mcp-oauth/start", { name: "ws", url: "https://mcp.example/mcp", clientId: "orcie-client" });
    expect(st.status).toBe(200);
    const state = new URL(st.body.authorizeUrl).searchParams.get("state")!;
    expect((await s.back(`state=${state}&code=code-1`)).status).toBe(302);
    expect((await other("POST", "/api/mcp-oauth/complete", { state })).body.code).toBe("bad_state");
    expect(s.host.seen.some((x) => x.url.endsWith("/token"))).toBe(false);
    expect((await mine("POST", "/api/mcp-oauth/complete", { state })).status).toBe(201);
  });

  it("an error from the authorization server, refused metadata and a private address all fail without a row", async () => {
    const s = await setup();
    const st = await s.call("POST", "/api/mcp-oauth/start", { name: "ws", url: "https://mcp.example/mcp", clientId: "orcie-client" });
    const state = new URL(st.body.authorizeUrl).searchParams.get("state")!;
    expect(await s.back(`state=${state}&error=access_denied`)).toEqual({ status: 302, location: "/settings?mcp_oauth=error" });
    expect((await s.call("POST", "/api/mcp-oauth/complete", { state })).body.code).toBe("bad_state");
    expect((await s.call("POST", "/api/mcp-oauth/start", { name: "ws", url: "https://intranet.example/mcp", clientId: "c" })).body.code).toBe("private_address");
    s.host.st.metadataOk = false;
    expect((await s.call("POST", "/api/mcp-oauth/start", { name: "ws", url: "https://mcp.example/mcp", clientId: "c" })).body.code).toBe("bad_metadata");
    expect((await s.call("POST", "/api/mcp-oauth/start", { name: "fromcfg", url: "https://mcp.example/mcp", clientId: "c" })).body.code).toBe("name_taken");
    expect((await s.call("POST", "/api/mcp-oauth/start", { name: "ws", url: "https://mcp.example/mcp", clientId: "c", secret: "x" })).body.code).toBe("bad_body");
    expect((await s.call("POST", "/api/mcp-oauth/start", { name: "ws", url: "https://mcp.example/mcp", clientId: "c", clientSecretEntry: "nope" })).body.code).toBe("entry_not_found");
    s.host.st.metadataOk = true; s.host.st.tokenStatus = 400;
    const r = await signIn(s);
    expect(r.done.status).toBe(502);
    expect(r.done.body.code).toBe("exchange_failed");
    expect((await s.call("GET", "/api/local/mcp")).body.connectors).toEqual([]);
    expect((await vaultIds(s)).length).toBe(0);
  });

  it("DELETE forgets the token entries", async () => {
    const s = await setup();
    expect((await signIn(s)).done.status).toBe(201);
    expect((await vaultIds(s)).length).toBe(2);
    expect((await s.call("DELETE", "/api/local/mcp/ws")).status).toBe(204);
    expect(await vaultIds(s)).toEqual([]);
  });

  it("a URL at the same origin keeps the sign-in; a new origin drops it and forgets its entries; a foreign entry is never taken", async () => {
    const s = await setup();
    const mine = await s.call("POST", "/api/vault", { service: "mine", account: "me", secret: "keep-me-1234567890", url: "https://mcp.example/" });
    expect(mine.status).toBeLessThan(300);
    expect((await signIn(s)).done.status).toBe(201);
    expect((await vaultIds(s)).length).toBe(3);
    const same = await s.call("PATCH", "/api/mcp-connectors/ws", { url: "https://mcp.example/other" });
    expect(same.status).toBe(200);
    expect(same.body.auth).toEqual({ kind: "oauth" });
    // A second sign-in writes into the same entries.
    const again = await signIn(s, "ws", "https://mcp.example/other");
    expect(again.done.status).toBe(200);
    expect((await vaultIds(s)).length).toBe(3);
    const moved = await s.call("PATCH", "/api/mcp-connectors/ws", { url: "https://other.example/mcp" });
    expect(moved.status).toBe(502); // the new origin refuses without a sign-in of its own: the row and its tokens stay
    expect((await vaultIds(s)).length).toBe(3);
    expect((await s.call("GET", "/api/local/mcp")).body.connectors[0]).toMatchObject({ host: "mcp.example", auth: { kind: "oauth" } });
    const open = await s.call("PATCH", "/api/mcp-connectors/ws", { url: "https://open.example/mcp" });
    expect(open.status).toBe(200);
    expect(open.body.auth).toEqual({ kind: "none" });
    expect(s.host.seen.at(-1)).toEqual({ url: "https://open.example/mcp" }); // no bearer goes to the new origin
    expect((await vaultIds(s)).map((e) => e.id)).toEqual([mine.body.id]);
  });
});
