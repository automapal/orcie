// #1364 slice 4, parts 1 and 2: the MCP OAuth module (docs/design/agent-skills-mcp.md §10.1, §10.5 item 4) against a fake authorization
// server and a real vault: states are single use and bound, PKCE matches, refreshes are single flight, tokens never leak.
// Author: [automapal-orcie-be].
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openServerKey } from "../../src/adapters/server-key.js";
import { openSqliteVault, type VaultStore } from "../../src/adapters/sqlite-vault.js";
import { McpError, type Fetch } from "../../src/domain/mcp-connectors.js";
import { createMcpOAuth, discoverOAuthServer, McpOAuthError, OAUTH_LIMITS, oauthEntryName, type OAuthAuth, type OAuthServer } from "../../src/domain/mcp-oauth.js";

const SERVER: OAuthServer = { issuer: "https://as.example", authorizationEndpoint: "https://as.example/authorize", tokenEndpoint: "https://as.example/token" };
const REDIRECT = "https://orcie.example/api/mcp-oauth/callback";
const RESOURCE = "https://mcp.example/mcp";

/** A fake authorization server: checks PKCE and the form, hands out numbered tokens, counts requests. */
function fakeAs() {
  const challenges = new Map<string, string>(); // code -> challenge
  const forms: URLSearchParams[] = [];
  let n = 0, gate: Promise<void> | undefined, refreshStatus = 200, rotateRefresh = true;
  const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  const fetch = vi.fn(async (url: string, init: { method: string; body?: string; redirect: string }) => {
    expect(url).toBe(SERVER.tokenEndpoint);
    expect(init.redirect).toBe("error");
    const f = new URLSearchParams(init.body);
    forms.push(f);
    if (gate) await gate;
    n++;
    if (f.get("grant_type") === "authorization_code") {
      const ch = challenges.get(f.get("code") ?? "");
      const got = createHash("sha256").update(f.get("code_verifier") ?? "").digest("base64url");
      if (!ch || ch !== got) return new Response('{"error":"invalid_grant","echo":"' + f.get("code_verifier") + '"}', { status: 400 });
      return ok({ access_token: `access-${n}-tok`, refresh_token: `refresh-${n}-tok`, token_type: "Bearer", expires_in: 3600 });
    }
    if (refreshStatus !== 200) return new Response(`{"error":"invalid_grant","refresh":"${f.get("refresh_token")}"}`, { status: refreshStatus });
    return ok({ access_token: `access-${n}-tok`, ...(rotateRefresh ? { refresh_token: `refresh-${n}-tok` } : {}), token_type: "bearer", expires_in: 3600 });
  });
  return {
    fetch, forms,
    /** Plays the owner signing in: reads state and challenge off the authorize URL and issues a code. */
    approve(authorizeUrl: string) {
      const u = new URL(authorizeUrl);
      const code = `code-${challenges.size + 1}`;
      challenges.set(code, u.searchParams.get("code_challenge") ?? "");
      return { state: u.searchParams.get("state") ?? "", code, url: u };
    },
    hold() { let release!: () => void; gate = new Promise((r) => { release = r; }); return () => { gate = undefined; release(); }; },
    failRefresh(status = 400) { refreshStatus = status; },
    keepRefresh() { rotateRefresh = false; },
  };
}

let dir: string, keyDir: string, vault: VaultStore, clock: number;
let as: ReturnType<typeof fakeAs>;
const logged: string[] = [];
const oauth = () => createMcpOAuth({ fetch: as.fetch as never, vault, redirectUri: REDIRECT, now: () => clock });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "orcie-oauth-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-oauth-key-"));
  vault = openSqliteVault({ dataDir: dir, workspaceId: "w", serverKey: openServerKey({ dataDir: dir, path: join(keyDir, "server.key") }) });
  clock = 1_000_000; as = fakeAs(); logged.length = 0;
  for (const m of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(" ")); });
});
afterEach(() => { vi.restoreAllMocks(); vault.close(); rmSync(dir, { recursive: true, force: true }); rmSync(keyDir, { recursive: true, force: true }); });

async function signIn(o = oauth(), session = "sess-1", connector = "notes") {
  const { authorizeUrl } = o.start({ sessionKey: session, connector, server: SERVER, client: { clientId: "orcie-client" }, resource: RESOURCE, scopes: ["read", "write"] });
  const a = as.approve(authorizeUrl);
  return { ...a, done: await o.callback({ sessionKey: session, state: a.state, code: a.code }) };
}

describe("#1364 MCP OAuth: start and callback", () => {
  it("builds a PKCE S256 authorize URL with state, resource and scopes, and never puts the verifier in it", () => {
    const { authorizeUrl } = oauth().start({ sessionKey: "s", connector: "notes", server: SERVER, client: { clientId: "orcie-client" }, resource: RESOURCE, scopes: ["read"] });
    const q = new URL(authorizeUrl).searchParams;
    expect(Object.fromEntries(q)).toMatchObject({ response_type: "code", client_id: "orcie-client", redirect_uri: REDIRECT, code_challenge_method: "S256", resource: RESOURCE, scope: "read" });
    expect(Buffer.from(q.get("state")!, "base64url")).toHaveLength(32);
    expect(q.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(q.has("code_verifier")).toBe(false);
  });

  it("exchanges the code with the matching verifier and stores the tokens only in the vault", async () => {
    const { done } = await signIn();
    expect(done.connector).toBe("notes");
    const f = as.forms[0]!;
    expect(Object.fromEntries(f)).toMatchObject({ grant_type: "authorization_code", code: "code-1", redirect_uri: REDIRECT, client_id: "orcie-client", resource: RESOURCE });
    expect(done.auth).toMatchObject({ kind: "oauth", issuer: SERVER.issuer, clientId: "orcie-client", scopes: ["read", "write"], expiresAt: clock + 3_600_000 });
    expect(JSON.stringify(done)).not.toContain("-tok");
    expect(vault.secretFor(done.auth.accessEntry)).toBe("access-1-tok");
    expect(vault.secretFor(done.auth.refreshEntry!)).toBe("refresh-1-tok");
    expect(vault.list().map((e) => e.service).sort()).toEqual([oauthEntryName("notes", "access"), oauthEntryName("notes", "refresh")]);
    expect(vault.get(done.auth.accessEntry)!.grantedTo).toEqual([]);
  });

  it("refuses a reused state, and a state is spent even by a refused try", async () => {
    const o = oauth();
    const { state, code } = await signIn(o);
    await expect(o.callback({ sessionKey: "sess-1", state, code })).rejects.toMatchObject({ code: "bad_state" });
    const { authorizeUrl } = o.start({ sessionKey: "sess-1", connector: "notes", server: SERVER, client: { clientId: "c" }, resource: RESOURCE });
    const b = as.approve(authorizeUrl);
    await expect(o.callback({ sessionKey: "someone-else", state: b.state, code: b.code })).rejects.toMatchObject({ code: "bad_state" });
    await expect(o.callback({ sessionKey: "sess-1", state: b.state, code: b.code })).rejects.toMatchObject({ code: "bad_state" });
    expect(as.fetch).toHaveBeenCalledTimes(1);
  });

  it("refuses an unknown, an expired and a superseded state", async () => {
    const o = oauth();
    await expect(o.callback({ sessionKey: "s", state: "made-up", code: "c" })).rejects.toBeInstanceOf(McpOAuthError);
    const first = as.approve(o.start({ sessionKey: "s", connector: "notes", server: SERVER, client: { clientId: "c" }, resource: RESOURCE }).authorizeUrl);
    const second = as.approve(o.start({ sessionKey: "s", connector: "notes", server: SERVER, client: { clientId: "c" }, resource: RESOURCE }).authorizeUrl);
    await expect(o.callback({ sessionKey: "s", state: first.state, code: first.code })).rejects.toMatchObject({ code: "bad_state" });
    clock += OAUTH_LIMITS.flowTtlMs;
    await expect(o.callback({ sessionKey: "s", state: second.state, code: second.code })).rejects.toMatchObject({ code: "bad_state" });
    expect(as.fetch).not.toHaveBeenCalled();
  });

  it("refuses an issuer mismatch, and a missing iss when the server says it sends one", async () => {
    const o = oauth();
    const a = as.approve(o.start({ sessionKey: "s", connector: "notes", server: SERVER, client: { clientId: "c" }, resource: RESOURCE }).authorizeUrl);
    await expect(o.callback({ sessionKey: "s", state: a.state, code: a.code, iss: "https://evil.example" })).rejects.toMatchObject({ code: "issuer_mismatch" });
    const b = as.approve(o.start({ sessionKey: "s", connector: "notes", server: { ...SERVER, issParameterSupported: true }, client: { clientId: "c" }, resource: RESOURCE }).authorizeUrl);
    await expect(o.callback({ sessionKey: "s", state: b.state, code: b.code })).rejects.toMatchObject({ code: "issuer_mismatch" });
    const c = as.approve(o.start({ sessionKey: "s", connector: "notes", server: { ...SERVER, issParameterSupported: true }, client: { clientId: "c" }, resource: RESOURCE }).authorizeUrl);
    await expect(o.callback({ sessionKey: "s", state: c.state, code: c.code, iss: SERVER.issuer })).resolves.toMatchObject({ connector: "notes" });
  });

  it("refuses http endpoints, a bad connector name and a bad client id", () => {
    const o = oauth();
    const base = { sessionKey: "s", connector: "notes", server: SERVER, client: { clientId: "c" }, resource: RESOURCE };
    expect(() => o.start({ ...base, server: { ...SERVER, tokenEndpoint: "http://as.example/token" } })).toThrow(expect.objectContaining({ code: "bad_endpoint" }));
    expect(() => o.start({ ...base, resource: "http://mcp.example/" })).toThrow(expect.objectContaining({ code: "bad_endpoint" }));
    expect(() => o.start({ ...base, connector: "../x" })).toThrow(expect.objectContaining({ code: "bad_request" }));
    expect(() => o.start({ ...base, client: { clientId: "a b" } })).toThrow(expect.objectContaining({ code: "bad_request" }));
    expect(() => createMcpOAuth({ fetch: as.fetch as never, vault, redirectUri: "http://orcie.example/cb" })).toThrow(McpOAuthError);
  });

  it("sends a client secret from its vault entry, and a failed exchange names no body or verifier", async () => {
    const secretEntry = vault.create({ service: "notes client", account: "orcie-client", secret: "client-secret-xyz" }).id;
    const o = oauth();
    const a = as.approve(o.start({ sessionKey: "s", connector: "notes", server: SERVER, client: { clientId: "orcie-client", clientSecretEntry: secretEntry }, resource: RESOURCE }).authorizeUrl);
    const done = await o.callback({ sessionKey: "s", state: a.state, code: a.code });
    expect(as.forms[0]!.get("client_secret")).toBe("client-secret-xyz");
    expect(JSON.stringify(done)).not.toContain("client-secret-xyz");
    const b = as.approve(o.start({ sessionKey: "s", connector: "notes", server: SERVER, client: { clientId: "orcie-client" }, resource: RESOURCE }).authorizeUrl);
    const err = await o.callback({ sessionKey: "s", state: b.state, code: "code-1" }).catch((e: unknown) => e as McpOAuthError);
    expect(err).toMatchObject({ code: "exchange_failed", message: "the authorization server answered HTTP 400" });
  });

  it("refuses a token answer that isn't a bearer token, or is too big", async () => {
    const answers = [{ access_token: "abc", token_type: "mac" }, { access_token: "a\r\nX-Evil: 1", token_type: "bearer" }, { access_token: "x".repeat(2001), token_type: "bearer" }];
    for (const body of answers) {
      const fetch = async () => new Response(JSON.stringify(body), { status: 200 });
      const o = createMcpOAuth({ fetch: fetch as never, vault, redirectUri: REDIRECT });
      const a = new URL(o.start({ sessionKey: "s", connector: "notes", server: SERVER, client: { clientId: "c" }, resource: RESOURCE }).authorizeUrl).searchParams;
      await expect(o.callback({ sessionKey: "s", state: a.get("state")!, code: "c" })).rejects.toMatchObject({ code: "bad_token_answer" });
    }
    const huge = async () => new Response("{" + " ".repeat(OAUTH_LIMITS.answerBytes) + "}", { status: 200 });
    const o = createMcpOAuth({ fetch: huge as never, vault, redirectUri: REDIRECT });
    const a = new URL(o.start({ sessionKey: "s", connector: "notes", server: SERVER, client: { clientId: "c" }, resource: RESOURCE }).authorizeUrl).searchParams;
    await expect(o.callback({ sessionKey: "s", state: a.get("state")!, code: "c" })).rejects.toMatchObject({ code: "bad_token_answer" });
    expect(vault.list()).toEqual([]);
  });
});

describe("#1364 MCP OAuth: refresh", () => {
  it("two refreshes at once make one request and share the new pair", async () => {
    const o = oauth();
    const { done } = await signIn(o);
    as.fetch.mockClear();
    const release = as.hold();
    const r1 = o.refresh("notes", done.auth), r2 = o.refresh("notes", done.auth);
    release();
    const [a1, a2] = await Promise.all([r1, r2]);
    expect(as.fetch).toHaveBeenCalledTimes(1);
    expect(a1).toEqual(a2);
    expect(Object.fromEntries(as.forms.at(-1)!)).toMatchObject({ grant_type: "refresh_token", refresh_token: "refresh-1-tok", resource: RESOURCE, client_id: "orcie-client", scope: "read write" });
    expect(a1.accessEntry).toBe(done.auth.accessEntry); // updated in place
    expect(vault.secretFor(a1.accessEntry)).toBe("access-2-tok");
    expect(vault.secretFor(a1.refreshEntry!)).toBe("refresh-2-tok");
    await o.refresh("notes", a1); // a later refresh is a new request
    expect(as.fetch).toHaveBeenCalledTimes(2);
  });

  it("keeps the old refresh token when the server sends no new one", async () => {
    const o = oauth();
    const { done } = await signIn(o);
    as.keepRefresh();
    const a = await o.refresh("notes", done.auth);
    expect(vault.secretFor(a.refreshEntry!)).toBe("refresh-1-tok");
  });

  it("a failed refresh is needs_sign_in, once, with no token in the error", async () => {
    const o = oauth();
    const { done } = await signIn(o);
    as.failRefresh(400);
    as.fetch.mockClear();
    const err = await o.refresh("notes", done.auth).catch((e: unknown) => e as McpOAuthError);
    expect(err).toMatchObject({ code: "needs_sign_in", message: "connector needs sign-in" });
    expect(as.fetch).toHaveBeenCalledTimes(1);
    const { refreshEntry: _r, ...noRefresh } = done.auth;
    await expect(o.refresh("notes", noRefresh as OAuthAuth)).rejects.toMatchObject({ code: "needs_sign_in" });
    expect(as.fetch).toHaveBeenCalledTimes(1);
  });

  it("forget removes only the entries the auth names", async () => {
    const o = oauth();
    const { done } = await signIn(o);
    vault.create({ service: "other", account: "a", secret: "s3cr3t" });
    const b = await signIn(o, "sess-1", "docs");
    o.forget(done.auth);
    expect(vault.list().map((e) => e.service).sort()).toEqual([oauthEntryName("docs", "access"), oauthEntryName("docs", "refresh"), "other"]);
    expect(vault.secretFor(b.done.auth.accessEntry)).toBe("access-2-tok");
    o.forget(done.auth); // twice is fine
  });

  it("never adopts an entry it didn't make: a taken name fails the sign-in and the entry keeps its secret", async () => {
    const foreign = vault.create({ service: oauthEntryName("notes", "access").toUpperCase(), account: "someone", secret: "not-yours" }).id;
    const o = oauth();
    const { authorizeUrl } = o.start({ sessionKey: "s", connector: "notes", server: SERVER, client: { clientId: "c" }, resource: RESOURCE });
    const a = as.approve(authorizeUrl);
    await expect(o.callback({ sessionKey: "s", state: a.state, code: a.code })).rejects.toMatchObject({ code: "vault_unusable" });
    expect(vault.secretFor(foreign)).toBe("not-yours");
    expect(vault.list().map((e) => e.id)).toEqual([foreign]);
  });

  it("a new sign-in with prev updates the row's own entries in place", async () => {
    const o = oauth();
    const { done } = await signIn(o);
    const { authorizeUrl } = o.start({ sessionKey: "s", connector: "notes", server: SERVER, client: { clientId: "orcie-client" }, resource: RESOURCE });
    const a = as.approve(authorizeUrl);
    const again = await o.callback({ sessionKey: "s", state: a.state, code: a.code, prev: done.auth });
    expect(again.auth.accessEntry).toBe(done.auth.accessEntry);
    expect(again.auth.refreshEntry).toBe(done.auth.refreshEntry);
    expect(vault.secretFor(again.auth.accessEntry)).toBe("access-2-tok");
    expect(vault.list()).toHaveLength(2);
  });

  it("takes a per-flow redirect URI, https or loopback http, and sends the same one in the exchange", async () => {
    const o = createMcpOAuth({ fetch: as.fetch as never, vault, now: () => clock });
    const base = { sessionKey: "s", connector: "notes", server: SERVER, client: { clientId: "c" }, resource: RESOURCE };
    expect(() => o.start(base)).toThrow(expect.objectContaining({ code: "bad_endpoint" }));
    expect(() => o.start({ ...base, redirectUri: "http://192.168.1.5:8080/api/mcp-oauth/callback" })).toThrow(expect.objectContaining({ code: "bad_endpoint" }));
    const local = "http://127.0.0.1:4555/api/mcp-oauth/callback";
    const a = as.approve(o.start({ ...base, redirectUri: local }).authorizeUrl);
    expect(a.url.searchParams.get("redirect_uri")).toBe(local);
    await o.callback({ sessionKey: "s", state: a.state, code: a.code });
    expect(as.forms[0]!.get("redirect_uri")).toBe(local);
  });
});

describe("#1364 MCP OAuth: calls with the bearer token", () => {
  it("sends the bearer header and hides the token from what the call returns (the turn text)", async () => {
    const o = oauth();
    const { done } = await signIn(o);
    const seen: string[] = [];
    const out = await o.withBearer("notes", done.auth, async (h) => { seen.push(h["authorization"]!); return `you sent ${h["authorization"]}`; });
    expect(seen).toEqual(["Bearer access-1-tok"]);
    expect(out).toBe("you sent Bearer [hidden]");
  });

  it("on a refused token refreshes once and retries once; a second refusal is an error without the token", async () => {
    const o = oauth();
    const { done } = await signIn(o);
    const saved = vi.fn();
    const sent: string[] = [];
    const out = await o.withBearer("notes", done.auth, async (h) => {
      sent.push(h["authorization"]!);
      if (sent.length === 1) throw new McpError("the connector refused its secret", "secret_refused");
      return "ok";
    }, { saved });
    expect(out).toBe("ok");
    expect(sent).toEqual(["Bearer access-1-tok", "Bearer access-2-tok"]);
    expect(saved).toHaveBeenCalledTimes(1);
    const n = as.fetch.mock.calls.length;
    const err = await o.withBearer("notes", saved.mock.calls[0]![0] as OAuthAuth, async (h) => { throw new McpError(`refused ${h["authorization"]}`, "secret_refused"); })
      .then(() => undefined, (e: unknown) => e as Error & { code?: string });
    expect(as.fetch.mock.calls.length).toBe(n + 1); // one refresh, no loop
    expect(err?.code).toBe("secret_refused");
    expect(err?.message).toBe("refused Bearer [hidden]");
  });

  it("refreshes an expired token before the call", async () => {
    const o = oauth();
    const { done } = await signIn(o);
    clock = done.auth.expiresAt!;
    const sent: string[] = [];
    await o.withBearer("notes", done.auth, async (h) => { sent.push(h["authorization"]!); return ""; });
    expect(sent).toEqual(["Bearer access-2-tok"]);
  });

  it("no token, verifier or client secret reaches a log, an error or a return value across the whole flow", async () => {
    const secretEntry = vault.create({ service: "notes client", account: "c", secret: "client-secret-xyz" }).id;
    const o = oauth();
    const { authorizeUrl } = o.start({ sessionKey: "s", connector: "notes", server: SERVER, client: { clientId: "c", clientSecretEntry: secretEntry }, resource: RESOURCE });
    const a = as.approve(authorizeUrl);
    const shown: string[] = [authorizeUrl];
    const done = await o.callback({ sessionKey: "s", state: a.state, code: a.code });
    shown.push(JSON.stringify(done));
    shown.push(await o.withBearer("notes", done.auth, async (h) => `echo ${JSON.stringify(h)}`));
    as.failRefresh(401);
    await o.refresh("notes", done.auth).catch((e: Error) => shown.push(e.message, String(e.stack)));
    const verifier = as.forms[0]!.get("code_verifier")!;
    const all = [...shown, ...logged].join("\n");
    for (const s of ["access-1-tok", "refresh-1-tok", "client-secret-xyz", verifier]) expect(all).not.toContain(s);
    expect(logged).toEqual([]);
  });
});

// #1364 §10.4 row 5 [automapal-orcie-be-2]: RFC 8414 discovery refuses a redirect at the fetch, metadata naming another issuer,
// and a server that does not offer PKCE S256.
describe("#1364 MCP OAuth: discovery", () => {
  const MCP = "https://mcp.example.com/mcp";
  const meta = (over: Record<string, unknown> = {}) => ({ issuer: "https://mcp.example.com", authorization_endpoint: "https://mcp.example.com/authorize", token_endpoint: "https://mcp.example.com/token", code_challenge_methods_supported: ["S256"], ...over });
  const fake = (body: unknown) => {
    const seen: Array<{ url: string; redirect: string }> = [];
    const f: Fetch = async (url, init) => { seen.push({ url, redirect: init.redirect }); return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } }); };
    return { f, seen };
  };
  const refused = async (body: unknown, why: RegExp) => {
    const e = await discoverOAuthServer(fake(body).f, MCP).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(McpOAuthError);
    expect((e as McpOAuthError).code).toBe("bad_metadata");
    expect((e as Error).message).toMatch(why);
  };

  it("reads the metadata at the MCP origin with redirect: error", async () => {
    const { f, seen } = fake(meta());
    expect(await discoverOAuthServer(f, MCP)).toMatchObject({ issuer: "https://mcp.example.com", tokenEndpoint: "https://mcp.example.com/token" });
    expect(seen).toEqual([{ url: "https://mcp.example.com/.well-known/oauth-authorization-server", redirect: "error" }]);
  });
  it("refuses metadata naming another issuer", async () => {
    await refused(meta({ issuer: "https://evil.example.net" }), /names another issuer/);
    await refused(meta({ issuer: "https://mcp.example.com.evil.net" }), /names another issuer/);
  });
  it("refuses a server that does not offer PKCE S256", async () => {
    await refused(meta({ code_challenge_methods_supported: ["plain"] }), /PKCE S256/);
    await refused(meta({ code_challenge_methods_supported: undefined }), /PKCE S256/);
  });
});
