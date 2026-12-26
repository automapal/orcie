// #1364 slice 4, parts 1 and 2 [automapal-orcie-be]: OAuth 2.1 + PKCE for workspace MCP endpoints (docs/design/agent-skills-mcp.md
// §10.1 "OAuth", §10.4, §10.5 item 4). Pure: no routes (slice 3's connector routes call this), no clock or network of its own
// (both are passed in), and nothing here logs.
//
// - start(): makes `state` (32 random bytes) and a PKCE S256 verifier, both kept here and never sent to the browser except the
//   state and the challenge in the authorize URL. A flow is single use, lasts 10 minutes, and is bound to the owner's session key
//   and the connector name.
// - callback(): the flow is removed on the first lookup, whatever the outcome, so a state works at most once. It checks the
//   session, the connector, the expiry and the issuer (RFC 9207 `iss`: if sent it must match; if the server says it sends `iss`
//   it must be there), then exchanges the code and stores the tokens.
// - Open question 3 (§10.6): the owner pastes a client id per workspace; its secret, if any, is a vault entry read at exchange
//   time. No Orcie-wide client.
// - Tokens live only in vault entries `mcp-oauth.<connector>.access` / `.refresh` (the vault's service names can't hold "/"). The
//   server never grants them to an agent. What the callers get back holds entry ids and an expiry, never a token. An entry is
//   written only by the id this module made it under (the row's auth, `prev` on a new sign-in): an existing entry with the same
//   name is never adopted, so a sign-in then fails as vault_unusable instead of overwriting someone's secret.
// - The redirect URI is https, or http on a loopback address (RFC 8252 §7.3), and it is fixed per flow (start's `redirectUri`, else
//   the option): the exchange sends the same one.
// - refresh(): single flight per connector: callers that arrive while one is running share its result (one request). A failed
//   refresh is "needs_sign_in"; nothing retries in a loop.
// - withBearer(): adds `Authorization: Bearer`, refreshes first if the token has expired, and on a refused secret refreshes once
//   and retries once. The token is cut out of the call's output and of any error (the turn's text), like hideSecrets.
// Every request: https only, `redirect: "error"`, `resource` (RFC 8707), the answer capped at OAUTH_LIMITS.answerBytes. Error
// messages are fixed text; an authorization server's answer body is never put in one.
import { createHash, randomBytes } from "node:crypto";
import { VAULT_SECRET_MAX } from "@orcie/contract";
import { CONNECTOR_SERVER } from "./activity.js";
import type { Fetch } from "./mcp-connectors.js";

export const OAUTH_LIMITS = { flowTtlMs: 10 * 60_000, answerBytes: 64 * 1024, flows: 100, expirySkewMs: 30_000, clientIdChars: 256, scopes: 32 } as const;

export type McpOAuthErrorCode =
  | "bad_request" | "bad_endpoint" | "bad_metadata" | "bad_state" | "issuer_mismatch" | "exchange_failed" | "bad_token_answer" | "vault_unusable" | "needs_sign_in";

export class McpOAuthError extends Error {
  constructor(readonly code: McpOAuthErrorCode, message: string) { super(message); this.name = "McpOAuthError"; }
}

/** The authorization server, from its metadata (RFC 8414). The metadata fetch itself goes through the connector's guarded fetch. */
export interface OAuthServer {
  readonly issuer: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  /** RFC 9207 `authorization_response_iss_parameter_supported`: the callback must then carry `iss`. */
  readonly issParameterSupported?: boolean;
}

/** The client the owner pasted for this workspace (open question 3). The secret is a vault entry id, never the secret. */
export interface OAuthClient { readonly clientId: string; readonly clientSecretEntry?: string }

/** What a connector row keeps (`auth` JSON, §10.1 data model). No token is ever in it. */
export interface OAuthAuth extends OAuthClient {
  readonly kind: "oauth";
  readonly issuer: string;
  readonly tokenEndpoint: string;
  readonly resource: string;
  readonly scopes: readonly string[];
  readonly accessEntry: string;
  readonly refreshEntry?: string;
  /** Epoch ms; left out when the server gave no `expires_in`. */
  readonly expiresAt?: number;
}

/** The part of the vault store this needs (VaultStore satisfies it). */
export interface OAuthVault {
  create(e: { service: string; account: string; secret: string }): { readonly id: string };
  update(id: string, p: { secret: string }): unknown;
  secretFor(id: string): string;
  remove(id: string): void;
}

export interface McpOAuthOptions {
  readonly fetch: Fetch;
  readonly vault: OAuthVault;
  /** The Orcie server's `/api/mcp-oauth/callback`, when start() is not given one. */
  readonly redirectUri?: string;
  readonly now?: () => number;
}

export const oauthEntryName = (connector: string, which: "access" | "refresh") => `mcp-oauth.${connector}.${which}`;

const b64url = (b: Buffer) => b.toString("base64url");
const challengeOf = (verifier: string) => b64url(createHash("sha256").update(verifier).digest());
/** RFC 6750 b64token, and nothing that could end a header. */
const TOKEN = /^[A-Za-z0-9\-._~+/]+=*$/;
const SCOPE = /^[\x21\x23-\x5b\x5d-\x7e]{1,128}$/;
const CLIENT_ID = /^[\x21-\x7e]+$/;

function httpsUrl(raw: string): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new McpOAuthError("bad_endpoint", "an OAuth address is not a valid URL"); }
  if (u.protocol !== "https:" || u.username || u.password || u.hash) throw new McpOAuthError("bad_endpoint", "an OAuth address must be a plain https URL");
  return u;
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
/** A redirect URI: https, or http on loopback only (RFC 8252 §7.3). */
function redirectUrl(raw: string): string {
  let u: URL;
  try { u = new URL(raw); } catch { throw new McpOAuthError("bad_endpoint", "the redirect URI is not a valid URL"); }
  const ok = u.protocol === "https:" || (u.protocol === "http:" && LOOPBACK.has(u.hostname));
  if (!ok || u.username || u.password || u.hash || u.search) throw new McpOAuthError("bad_endpoint", "the redirect URI must be https, or http on this machine");
  return u.href;
}

/** Cut a text of every secret (4+ characters), like the server's hideSecrets. */
export const hideTokens = (text: string, secrets: readonly string[]) => secrets.filter((x) => x.length >= 4).reduce((t, x) => t.split(x).join("[hidden]"), text);

async function readCappedJson(res: Response, failCode: McpOAuthErrorCode = "bad_token_answer"): Promise<unknown> {
  const reader = res.body?.getReader();
  if (!reader) return undefined;
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > OAUTH_LIMITS.answerBytes) { void reader.cancel(); throw new McpOAuthError(failCode, "the authorization server's answer is too large"); }
    parts.push(value);
  }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts))); }
  catch { throw new McpOAuthError(failCode, "the authorization server's answer is not JSON"); }
}

/**
 * The authorization server's RFC 8414 metadata, read at the MCP URL's origin (`/.well-known/oauth-authorization-server`). The
 * issuer must be that origin (§3.3), both endpoints plain https, and S256 offered (PKCE is required).
 */
export async function discoverOAuthServer(fetch: Fetch, resource: string): Promise<OAuthServer> {
  const origin = httpsUrl(resource).origin;
  const bad = (why: string) => new McpOAuthError("bad_metadata", `the connector's OAuth metadata ${why}`);
  let res: Response;
  try { res = await fetch(`${origin}/.well-known/oauth-authorization-server`, { method: "GET", headers: { accept: "application/json" }, redirect: "error" }); }
  catch { throw bad("can't be reached"); }
  if (res.status !== 200) { void res.body?.cancel().catch(() => undefined); throw bad(`answered HTTP ${res.status}`); }
  const v = await readCappedJson(res, "bad_metadata");
  const m = v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const issuer = m["issuer"], authz = m["authorization_endpoint"], token = m["token_endpoint"], methods = m["code_challenge_methods_supported"];
  if (typeof issuer !== "string" || issuer.replace(/\/$/, "") !== origin) throw bad("names another issuer");
  if (typeof authz !== "string" || typeof token !== "string") throw bad("has no authorization or token endpoint");
  try { httpsUrl(authz); httpsUrl(token); } catch { throw bad("has an endpoint that is not plain https"); }
  if (!Array.isArray(methods) || !methods.includes("S256")) throw bad("does not offer PKCE S256");
  return { issuer, authorizationEndpoint: authz, tokenEndpoint: token, ...(m["authorization_response_iss_parameter_supported"] === true ? { issParameterSupported: true } : {}) };
}

interface TokenAnswer { access: string; refresh?: string; expiresIn?: number }

function tokenAnswer(v: unknown): TokenAnswer {
  const o = v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  const access = o?.["access_token"], refresh = o?.["refresh_token"], type = o?.["token_type"], exp = o?.["expires_in"];
  const okToken = (t: unknown): t is string => typeof t === "string" && t.length <= VAULT_SECRET_MAX && TOKEN.test(t);
  if (!okToken(access) || typeof type !== "string" || type.toLowerCase() !== "bearer") throw new McpOAuthError("bad_token_answer", "the authorization server sent no usable bearer token");
  if (refresh !== undefined && !okToken(refresh)) throw new McpOAuthError("bad_token_answer", "the authorization server sent an unusable refresh token");
  if (exp !== undefined && (typeof exp !== "number" || !Number.isFinite(exp) || exp <= 0)) throw new McpOAuthError("bad_token_answer", "the authorization server sent a bad expiry");
  return { access, ...(refresh !== undefined ? { refresh } : {}), ...(typeof exp === "number" ? { expiresIn: exp } : {}) };
}

interface Flow { readonly sessionKey: string; readonly connector: string; readonly verifier: string; readonly until: number; readonly redirect: string;
  readonly server: OAuthServer; readonly client: OAuthClient; readonly resource: string; readonly scopes: readonly string[] }

export interface McpOAuth {
  /** The authorize URL to open in the owner's browser (a new tab, not an agent browser). */
  start(p: { sessionKey: string; connector: string; server: OAuthServer; client: OAuthClient; resource: string; scopes?: readonly string[]; redirectUri?: string }): { authorizeUrl: string };
  /**
   * The callback's `state`, `code` and `iss`, from the owner's session. Stores the tokens and returns the connector's new auth.
   * `prev` is the row's current oauth auth on a new sign-in: its entries are updated in place when the issuer and token endpoint
   * are unchanged; for another authorization server they are removed first and new ones made, so a call still running with `prev`
   * finds no refresh token instead of the new grant's.
   */
  callback(p: { sessionKey: string; state: string; code: string; iss?: string; prev?: OAuthAuth; fetch?: Fetch }): Promise<{ connector: string; auth: OAuthAuth }>;
  /**
   * One refresh per connector and grant at a time; callers that arrive meanwhile share it. Fails as needs_sign_in, also when the
   * refresh entry was rewritten meanwhile (a new sign-in): then nothing is written.
   */
  refresh(connector: string, auth: OAuthAuth, fetch?: Fetch): Promise<OAuthAuth>;
  /**
   * Runs `call` with the bearer header. A token already expired is refreshed first; a call that throws `isRefused` refreshes once and
   * retries once. The output and any error are cut of the tokens. `saved` gets the auth after a refresh and the auth it refreshed
   * (`from`): the row should take it only while its auth is still `from` (see sameAuth).
   */
  withBearer(connector: string, auth: OAuthAuth, call: (headers: Record<string, string>) => Promise<string>,
    o?: { isRefused?: (e: unknown) => boolean; saved?: (auth: OAuthAuth, from: OAuthAuth) => void; fetch?: Fetch }): Promise<string>;
  /** Deletes the token entries this auth names, and nothing else (connector removed, or a URL change to a new origin). */
  forget(auth: OAuthAuth): void;
}

/** True when two auths name the same grant, entries and expiry (the row's auth is still the one a refresh started from). */
export function sameAuth(a: OAuthAuth, b: OAuthAuth): boolean {
  return a.kind === b.kind && a.issuer === b.issuer && a.tokenEndpoint === b.tokenEndpoint && a.resource === b.resource && a.clientId === b.clientId
    && a.accessEntry === b.accessEntry && a.refreshEntry === b.refreshEntry && a.expiresAt === b.expiresAt;
}

const defaultRefused = (e: unknown) => e !== null && typeof e === "object" && (e as { code?: unknown }).code === "secret_refused";

export function createMcpOAuth(o: McpOAuthOptions): McpOAuth {
  const now = o.now ?? Date.now;
  const flows = new Map<string, Flow>();
  const refreshing = new Map<string, Promise<OAuthAuth>>();
  const fallbackRedirect = o.redirectUri !== undefined ? redirectUrl(o.redirectUri) : undefined;

  const secret = (id: string): string => {
    try { return o.vault.secretFor(id); } catch { throw new McpOAuthError("vault_unusable", "a vault entry for this connector can't be used"); }
  };
  /**
   * Writes a token into the entry this module made (`known`), else a new entry. An entry it didn't make is never adopted: when the
   * name is taken the vault refuses the new one, and that is vault_unusable.
   */
  const put = (connector: string, which: "access" | "refresh", value: string, known?: string): string => {
    if (known !== undefined) {
      try { o.vault.update(known, { secret: value }); return known; } catch { /* removed since: make it again */ }
    }
    try { return o.vault.create({ service: oauthEntryName(connector, which), account: connector, secret: value }).id; }
    catch { throw new McpOAuthError("vault_unusable", "the connector's tokens can't be stored in the vault"); }
  };
  const drop = (id: string | undefined) => { if (id !== undefined) { try { o.vault.remove(id); } catch { /* already gone */ } } };

  /** `fetch` is the caller's guarded fetch for this one request (the token endpoint's own address check), else the module's. */
  const tokenRequest = async (endpoint: string, client: OAuthClient, form: Record<string, string>, failCode: McpOAuthErrorCode, fetch: Fetch = o.fetch): Promise<TokenAnswer> => {
    const url = httpsUrl(endpoint).href;
    const body = new URLSearchParams({ ...form, client_id: client.clientId });
    if (client.clientSecretEntry !== undefined) body.set("client_secret", secret(client.clientSecretEntry));
    let res: Response;
    try {
      res = await fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: body.toString(), redirect: "error" });
    } catch { throw new McpOAuthError(failCode, "the authorization server can't be reached"); }
    if (res.status !== 200) { void res.body?.cancel().catch(() => undefined); throw new McpOAuthError(failCode, `the authorization server answered HTTP ${res.status}`); }
    return tokenAnswer(await readCappedJson(res));
  };

  const store = (connector: string, base: Omit<OAuthAuth, "accessEntry" | "refreshEntry" | "expiresAt">, t: TokenAnswer, prev?: OAuthAuth, keepRefresh = true): OAuthAuth => {
    const accessEntry = put(connector, "access", t.access, prev?.accessEntry);
    let refreshEntry: string | undefined;
    try { refreshEntry = t.refresh !== undefined ? put(connector, "refresh", t.refresh, prev?.refreshEntry) : keepRefresh ? prev?.refreshEntry : undefined; }
    catch (e) { if (accessEntry !== prev?.accessEntry) drop(accessEntry); throw e; }
    // A new sign-in without a refresh token: the old one is for the old grant.
    if (!keepRefresh && t.refresh === undefined) drop(prev?.refreshEntry);
    return { ...base, accessEntry, ...(refreshEntry !== undefined ? { refreshEntry } : {}), ...(t.expiresIn !== undefined ? { expiresAt: now() + t.expiresIn * 1000 } : {}) };
  };

  const forget = (auth: OAuthAuth) => { drop(auth.accessEntry); drop(auth.refreshEntry); };

  const refresh = (connector: string, auth: OAuthAuth, fetch?: Fetch): Promise<OAuthAuth> => {
    const needs = () => new McpOAuthError("needs_sign_in", "connector needs sign-in");
    let token: string;
    try { if (auth.refreshEntry === undefined) throw needs(); token = secret(auth.refreshEntry); } catch { return Promise.reject(needs()); }
    // Keyed by the grant too: a caller holding another grant (a new sign-in meanwhile) never shares this one's result.
    const key = `${connector}\0${auth.tokenEndpoint}\0${token}`;
    const running = refreshing.get(key);
    if (running) return running;
    const p = (async () => {
      try {
        const t = await tokenRequest(auth.tokenEndpoint, auth, { grant_type: "refresh_token", refresh_token: token, resource: auth.resource,
          ...(auth.scopes.length ? { scope: auth.scopes.join(" ") } : {}) }, "needs_sign_in", fetch);
        // A new sign-in while this ran rewrote or removed the entry: its tokens are the new grant's, so write nothing.
        if (secret(auth.refreshEntry!) !== token) throw needs();
        const { accessEntry: _a, refreshEntry: _r, expiresAt: _e, ...base } = auth;
        return store(connector, base, t, auth);
      } catch { throw needs(); }
    })().finally(() => refreshing.delete(key));
    refreshing.set(key, p);
    return p;
  };

  return {
    start(p) {
      if (!CONNECTOR_SERVER.test(p.connector) || typeof p.sessionKey !== "string" || p.sessionKey === "") throw new McpOAuthError("bad_request", "bad connector or session");
      const scopes = p.scopes ?? [];
      if (scopes.length > OAUTH_LIMITS.scopes || !scopes.every((s) => SCOPE.test(s))) throw new McpOAuthError("bad_request", "bad scopes");
      if (p.client.clientId.length > OAUTH_LIMITS.clientIdChars || !CLIENT_ID.test(p.client.clientId)) throw new McpOAuthError("bad_request", "bad client id");
      const redirect = p.redirectUri !== undefined ? redirectUrl(p.redirectUri) : fallbackRedirect;
      if (redirect === undefined) throw new McpOAuthError("bad_endpoint", "no redirect URI");
      const auth = httpsUrl(p.server.authorizationEndpoint);
      httpsUrl(p.server.tokenEndpoint); httpsUrl(p.server.issuer); httpsUrl(p.resource);
      const t = now();
      for (const [k, f] of flows) if (f.until <= t) flows.delete(k);
      // One open flow per session and connector; the oldest goes when the map is full.
      for (const [k, f] of flows) if (f.sessionKey === p.sessionKey && f.connector === p.connector) flows.delete(k);
      if (flows.size >= OAUTH_LIMITS.flows) flows.delete(flows.keys().next().value!);
      const state = b64url(randomBytes(32)), verifier = b64url(randomBytes(32));
      flows.set(state, { sessionKey: p.sessionKey, connector: p.connector, verifier, until: t + OAUTH_LIMITS.flowTtlMs, redirect, server: p.server, client: p.client, resource: p.resource, scopes });
      const q = auth.searchParams;
      q.set("response_type", "code"); q.set("client_id", p.client.clientId); q.set("redirect_uri", redirect); q.set("state", state);
      q.set("code_challenge", challengeOf(verifier)); q.set("code_challenge_method", "S256"); q.set("resource", p.resource);
      if (scopes.length) q.set("scope", scopes.join(" "));
      return { authorizeUrl: auth.href };
    },

    async callback(p) {
      const flow = typeof p.state === "string" ? flows.get(p.state) : undefined;
      if (flow) flows.delete(p.state); // single use, whatever happens next
      if (!flow || flow.until <= now() || flow.sessionKey !== p.sessionKey) throw new McpOAuthError("bad_state", "this sign-in link is not valid any more: start again");
      if (p.iss !== undefined ? p.iss !== flow.server.issuer : flow.server.issParameterSupported === true) throw new McpOAuthError("issuer_mismatch", "the sign-in came back from another authorization server");
      if (typeof p.code !== "string" || p.code === "" || p.code.length > 2048) throw new McpOAuthError("bad_request", "the sign-in came back without a code");
      const t = await tokenRequest(flow.server.tokenEndpoint, flow.client, { grant_type: "authorization_code", code: p.code, redirect_uri: flow.redirect, code_verifier: flow.verifier, resource: flow.resource }, "exchange_failed", p.fetch);
      const base = { kind: "oauth" as const, issuer: flow.server.issuer, tokenEndpoint: flow.server.tokenEndpoint, resource: flow.resource, scopes: flow.scopes,
        clientId: flow.client.clientId, ...(flow.client.clientSecretEntry !== undefined ? { clientSecretEntry: flow.client.clientSecretEntry } : {}) };
      let prev = p.prev?.kind === "oauth" ? p.prev : undefined;
      // Another authorization server: the old entries go first (their names are taken until then), so nothing still holding `prev`
      // can read the new grant's tokens or send them to the old token endpoint.
      if (prev && (prev.issuer !== base.issuer || prev.tokenEndpoint !== base.tokenEndpoint)) { forget(prev); prev = undefined; }
      return { connector: flow.connector, auth: store(flow.connector, base, t, prev, false) };
    },

    refresh,

    async withBearer(connector, auth, call, opt = {}) {
      const isRefused = opt.isRefused ?? defaultRefused;
      const known = new Set<string>();
      const run = async (a: OAuthAuth): Promise<string> => {
        const token = secret(a.accessEntry);
        known.add(token);
        return hideTokens(await call({ authorization: `Bearer ${token}` }), [...known]);
      };
      const renew = async (a: OAuthAuth) => { const n = await refresh(connector, a, opt.fetch); opt.saved?.(n, a); return n; };
      try {
        let a = auth;
        if (a.expiresAt !== undefined && a.expiresAt - OAUTH_LIMITS.expirySkewMs <= now()) a = await renew(a);
        try { return await run(a); } catch (e) {
          if (!isRefused(e)) throw e;
          return await run(await renew(a));
        }
      } catch (e) {
        if (e instanceof McpOAuthError) throw e;
        const msg = e instanceof Error ? e.message : "the connector did not answer";
        const out = new Error(hideTokens(msg, [...known]));
        if (e !== null && typeof e === "object" && "code" in e) Object.assign(out, { code: (e as { code: unknown }).code });
        throw out;
      }
    },

    forget,
  };
}
