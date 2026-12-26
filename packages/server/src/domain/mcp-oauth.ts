// #1364 slice 4, part 1 [automapal-orcie-be]: OAuth 2.1 + PKCE for workspace MCP endpoints (docs/design/agent-skills-mcp.md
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
//   server never grants them to an agent. What the callers get back holds entry ids and an expiry, never a token.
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
  | "bad_request" | "bad_endpoint" | "bad_state" | "issuer_mismatch" | "exchange_failed" | "bad_token_answer" | "vault_unusable" | "needs_sign_in";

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
  list(): readonly { readonly id: string; readonly service: string }[];
  create(e: { service: string; account: string; secret: string }): { readonly id: string };
  update(id: string, p: { secret: string }): unknown;
  secretFor(id: string): string;
  remove(id: string): void;
}

export interface McpOAuthOptions {
  readonly fetch: Fetch;
  readonly vault: OAuthVault;
  /** The Orcie server's `/api/mcp-oauth/callback`. */
  readonly redirectUri: string;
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

/** Cut a text of every secret (4+ characters), like the server's hideSecrets. */
export const hideTokens = (text: string, secrets: readonly string[]) => secrets.filter((x) => x.length >= 4).reduce((t, x) => t.split(x).join("[hidden]"), text);

async function readCappedJson(res: Response): Promise<unknown> {
  const reader = res.body?.getReader();
  if (!reader) return undefined;
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > OAUTH_LIMITS.answerBytes) { void reader.cancel(); throw new McpOAuthError("bad_token_answer", "the authorization server's answer is too large"); }
    parts.push(value);
  }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts))); }
  catch { throw new McpOAuthError("bad_token_answer", "the authorization server's answer is not JSON"); }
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

interface Flow { readonly sessionKey: string; readonly connector: string; readonly verifier: string; readonly until: number;
  readonly server: OAuthServer; readonly client: OAuthClient; readonly resource: string; readonly scopes: readonly string[] }

export interface McpOAuth {
  /** The authorize URL to open in the owner's browser (a new tab, not an agent browser). */
  start(p: { sessionKey: string; connector: string; server: OAuthServer; client: OAuthClient; resource: string; scopes?: readonly string[] }): { authorizeUrl: string };
  /** The callback's `state`, `code` and `iss`, from the owner's session. Stores the tokens and returns the connector's new auth. */
  callback(p: { sessionKey: string; state: string; code: string; iss?: string }): Promise<{ connector: string; auth: OAuthAuth }>;
  /** One refresh per connector at a time; callers that arrive meanwhile share it. Fails as needs_sign_in. */
  refresh(connector: string, auth: OAuthAuth): Promise<OAuthAuth>;
  /**
   * Runs `call` with the bearer header. A token already expired is refreshed first; a call that throws `isRefused` refreshes once and
   * retries once. The output and any error are cut of the tokens. `saved` gets the auth after a refresh, for the connector row.
   */
  withBearer(connector: string, auth: OAuthAuth, call: (headers: Record<string, string>) => Promise<string>,
    o?: { isRefused?: (e: unknown) => boolean; saved?: (auth: OAuthAuth) => void }): Promise<string>;
  /** Deletes the connector's token entries (connector removed, or a URL change to a new origin). */
  forget(connector: string): void;
}

const defaultRefused = (e: unknown) => e !== null && typeof e === "object" && (e as { code?: unknown }).code === "secret_refused";

export function createMcpOAuth(o: McpOAuthOptions): McpOAuth {
  const now = o.now ?? Date.now;
  const flows = new Map<string, Flow>();
  const refreshing = new Map<string, Promise<OAuthAuth>>();
  const redirect = httpsUrl(o.redirectUri).href;

  const secret = (id: string): string => {
    try { return o.vault.secretFor(id); } catch { throw new McpOAuthError("vault_unusable", "a vault entry for this connector can't be used"); }
  };
  /** Writes a token into its entry: the same id when it still exists, else a new entry. */
  const put = (connector: string, which: "access" | "refresh", value: string, known?: string): string => {
    try {
      const service = oauthEntryName(connector, which);
      const id = known ?? o.vault.list().find((e) => e.service.toLowerCase() === service)?.id;
      if (id !== undefined) {
        try { o.vault.update(id, { secret: value }); return id; } catch { /* removed since: make it again */ }
      }
      return o.vault.create({ service, account: connector, secret: value }).id;
    } catch { throw new McpOAuthError("vault_unusable", "the connector's tokens can't be stored in the vault"); }
  };

  const tokenRequest = async (endpoint: string, client: OAuthClient, form: Record<string, string>, failCode: McpOAuthErrorCode): Promise<TokenAnswer> => {
    const url = httpsUrl(endpoint).href;
    const body = new URLSearchParams({ ...form, client_id: client.clientId });
    if (client.clientSecretEntry !== undefined) body.set("client_secret", secret(client.clientSecretEntry));
    let res: Response;
    try {
      res = await o.fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: body.toString(), redirect: "error" });
    } catch { throw new McpOAuthError(failCode, "the authorization server can't be reached"); }
    if (res.status !== 200) { void res.body?.cancel().catch(() => undefined); throw new McpOAuthError(failCode, `the authorization server answered HTTP ${res.status}`); }
    return tokenAnswer(await readCappedJson(res));
  };

  const store = (connector: string, base: Omit<OAuthAuth, "accessEntry" | "refreshEntry" | "expiresAt">, t: TokenAnswer, prev?: OAuthAuth): OAuthAuth => {
    const accessEntry = put(connector, "access", t.access, prev?.accessEntry);
    const refreshEntry = t.refresh !== undefined ? put(connector, "refresh", t.refresh, prev?.refreshEntry) : prev?.refreshEntry;
    return { ...base, accessEntry, ...(refreshEntry !== undefined ? { refreshEntry } : {}), ...(t.expiresIn !== undefined ? { expiresAt: now() + t.expiresIn * 1000 } : {}) };
  };

  const refresh = (connector: string, auth: OAuthAuth): Promise<OAuthAuth> => {
    const running = refreshing.get(connector);
    if (running) return running;
    const p = (async () => {
      if (auth.refreshEntry === undefined) throw new McpOAuthError("needs_sign_in", "connector needs sign-in");
      try {
        const t = await tokenRequest(auth.tokenEndpoint, auth, { grant_type: "refresh_token", refresh_token: secret(auth.refreshEntry), resource: auth.resource,
          ...(auth.scopes.length ? { scope: auth.scopes.join(" ") } : {}) }, "needs_sign_in");
        const { accessEntry: _a, refreshEntry: _r, expiresAt: _e, ...base } = auth;
        return store(connector, base, t, auth);
      } catch { throw new McpOAuthError("needs_sign_in", "connector needs sign-in"); }
    })().finally(() => refreshing.delete(connector));
    refreshing.set(connector, p);
    return p;
  };

  return {
    start(p) {
      if (!CONNECTOR_SERVER.test(p.connector) || typeof p.sessionKey !== "string" || p.sessionKey === "") throw new McpOAuthError("bad_request", "bad connector or session");
      const scopes = p.scopes ?? [];
      if (scopes.length > OAUTH_LIMITS.scopes || !scopes.every((s) => SCOPE.test(s))) throw new McpOAuthError("bad_request", "bad scopes");
      if (p.client.clientId.length > OAUTH_LIMITS.clientIdChars || !CLIENT_ID.test(p.client.clientId)) throw new McpOAuthError("bad_request", "bad client id");
      const auth = httpsUrl(p.server.authorizationEndpoint);
      httpsUrl(p.server.tokenEndpoint); httpsUrl(p.server.issuer); httpsUrl(p.resource);
      const t = now();
      for (const [k, f] of flows) if (f.until <= t) flows.delete(k);
      // One open flow per session and connector; the oldest goes when the map is full.
      for (const [k, f] of flows) if (f.sessionKey === p.sessionKey && f.connector === p.connector) flows.delete(k);
      if (flows.size >= OAUTH_LIMITS.flows) flows.delete(flows.keys().next().value!);
      const state = b64url(randomBytes(32)), verifier = b64url(randomBytes(32));
      flows.set(state, { sessionKey: p.sessionKey, connector: p.connector, verifier, until: t + OAUTH_LIMITS.flowTtlMs, server: p.server, client: p.client, resource: p.resource, scopes });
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
      const t = await tokenRequest(flow.server.tokenEndpoint, flow.client, { grant_type: "authorization_code", code: p.code, redirect_uri: redirect, code_verifier: flow.verifier, resource: flow.resource }, "exchange_failed");
      const base = { kind: "oauth" as const, issuer: flow.server.issuer, tokenEndpoint: flow.server.tokenEndpoint, resource: flow.resource, scopes: flow.scopes,
        clientId: flow.client.clientId, ...(flow.client.clientSecretEntry !== undefined ? { clientSecretEntry: flow.client.clientSecretEntry } : {}) };
      return { connector: flow.connector, auth: store(flow.connector, base, t) };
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
      const renew = async (a: OAuthAuth) => { const n = await refresh(connector, a); opt.saved?.(n); return n; };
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

    forget(connector) {
      for (const which of ["access", "refresh"] as const) {
        const service = oauthEntryName(connector, which);
        for (const e of o.vault.list()) if (e.service.toLowerCase() === service) { try { o.vault.remove(e.id); } catch { /* already gone */ } }
      }
    },
  };
}
