// P1, request #7 (owner, 2026-12-05): OpenAI (Codex) agents sign in only with the owner's ChatGPT account, never an API key.
// The sign-in is the Codex CLI's own browser flow (OAuth 2.0 with PKCE against auth.openai.com, as the pinned Codex 0.174
// does it: codex-rs/login/src/server.rs and auth/manager.rs). It runs on the server's machine; the tokens are kept only in
// the CredentialStore and used only by the server's model tunnel (D46). No container, tool, log, response or audit row ever
// holds them.

import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { CredentialStore } from "../ports.js";
import { parseOpenAICredential, type OpenAICredential } from "./openai-rules.js";

export const OPENAI_PROVIDER = "openai";
export const AUTH_ISSUER = "https://auth.openai.com";
/** The Codex CLI's public OAuth client (codex-rs/login/src/auth/manager.rs, CLIENT_ID). */
export const CODEX_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
/** Codex's fixed callback port; the client is registered for http://127.0.0.1:<port>/auth/callback. */
export const CALLBACK_PORT = 1455;
const SCOPE = "openid profile email offline_access";
const LOGIN_TTL_MS = 10 * 60_000;
/** Refresh this long before the access token expires (Codex: 5 minutes). */
const REFRESH_WINDOW_MS = 5 * 60_000;

const b64url = (b: Buffer) => b.toString("base64url");

/** The claims we read from a JWT payload, unverified: only for our own bookkeeping (expiry, account id), never trust. */
function jwtClaims(jwt: unknown): Record<string, unknown> | undefined {
  if (typeof jwt !== "string") return undefined;
  const p = jwt.split(".")[1];
  if (!p) return undefined;
  try { const j = JSON.parse(Buffer.from(p, "base64url").toString("utf8")) as unknown; return typeof j === "object" && j !== null ? j as Record<string, unknown> : undefined; } catch { return undefined; }
}
function accountIdOf(idToken: unknown, accessToken: unknown): string | undefined {
  for (const t of [idToken, accessToken]) {
    const auth = jwtClaims(t)?.["https://api.openai.com/auth"];
    const id = typeof auth === "object" && auth !== null ? (auth as Record<string, unknown>)["chatgpt_account_id"] : undefined;
    if (typeof id === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(id)) return id;
  }
  return undefined;
}
function expiryOf(accessToken: string, expiresIn: unknown, now: number): number | undefined {
  const exp = jwtClaims(accessToken)?.["exp"];
  if (typeof exp === "number" && Number.isFinite(exp)) return exp * 1000;
  return typeof expiresIn === "number" && expiresIn > 0 ? now + expiresIn * 1000 : undefined;
}

interface TokenResponse { access_token?: unknown; refresh_token?: unknown; id_token?: unknown; expires_in?: unknown }

/** Builds the stored credential from a token response; undefined if it isn't a usable ChatGPT sign-in. */
export function credentialFrom(t: TokenResponse, now: number, previous?: OpenAICredential): OpenAICredential | undefined {
  if (typeof t.access_token !== "string") return undefined;
  const accountId = accountIdOf(t.id_token, t.access_token) ?? (previous?.kind === "chatgpt" ? previous.accountId : undefined);
  if (!accountId) return undefined;
  const refreshToken = typeof t.refresh_token === "string" ? t.refresh_token : previous?.kind === "chatgpt" ? previous.refreshToken : undefined;
  const expiresAt = expiryOf(t.access_token, t.expires_in, now);
  const c: OpenAICredential = { kind: "chatgpt", accessToken: t.access_token, accountId, ...(refreshToken ? { refreshToken } : {}), ...(expiresAt ? { expiresAt } : {}) };
  // Stored only if it reads back: the same check the tunnel applies.
  return parseOpenAICredential(JSON.stringify(c)) ? c : undefined;
}

export interface ChatGPTLoginOptions {
  credentials: CredentialStore;
  fetch?: typeof fetch;
  /** Only for tests: a fake issuer, and port 0. */
  issuer?: string;
  port?: number;
  now?(): number;
}
export interface ChatGPTLogin {
  /** Open this in a browser on this machine. */
  readonly url: string;
  /** Settles when the sign-in is stored (resolves) or failed, timed out or was cancelled (rejects, with no token in the error). */
  readonly done: Promise<void>;
  cancel(): void;
}

let active: { cancel(): void } | undefined;

/**
 * Starts the browser sign-in: listens on 127.0.0.1:1455 for OpenAI's redirect, for up to 10 minutes. One at a time: a new
 * one cancels the last. The callback must carry our `state`; the code is exchanged with our PKCE verifier, so a code alone
 * (from another flow or a guess) is useless.
 */
export async function startChatGPTLogin(o: ChatGPTLoginOptions): Promise<ChatGPTLogin> {
  active?.cancel();
  const doFetch = o.fetch ?? fetch;
  const issuer = (o.issuer ?? AUTH_ISSUER).replace(/\/+$/, "");
  const now = o.now ?? Date.now;
  const verifier = b64url(randomBytes(64));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const state = b64url(randomBytes(32));

  let settle!: { ok: () => void; fail: (why: string) => void };
  const done = new Promise<void>((ok, fail) => { settle = { ok, fail: (why) => fail(new Error(why)) }; });
  done.catch(() => undefined);
  let finished = false;
  let server: Server | undefined;
  const finish = (why?: string) => {
    if (finished) return; finished = true;
    clearTimeout(timer); server?.close(); if (active === handle) active = undefined;
    if (why) settle.fail(why); else settle.ok();
  };
  const handle = { cancel: () => finish("the ChatGPT sign-in was cancelled") };
  const timer = setTimeout(() => finish("the ChatGPT sign-in timed out (10 minutes); start it again"), LOGIN_TTL_MS);
  timer.unref?.();

  const page = (res: import("node:http").ServerResponse, code: number, text: string) => {
    res.writeHead(code, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff" });
    res.end(`<!doctype html><meta charset="utf-8"><title>Orcie</title><p style="font:16px system-ui;margin:3em">${text}</p>`);
  };
  server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method !== "GET" || u.pathname !== "/auth/callback") return page(res, 404, "Not found.");
    // A wrong state is someone else's request: refuse it without ending this sign-in.
    if (u.searchParams.get("state") !== state) return page(res, 400, "This sign-in link is not the one Orcie started. Start the sign-in again from Orcie.");
    const code = u.searchParams.get("code");
    if (!code) { page(res, 400, "ChatGPT sign-in did not finish. You can close this tab and try again."); return finish("ChatGPT sign-in was not completed"); }
    void (async () => {
      let t: TokenResponse | undefined;
      try {
        const r = await doFetch(`${issuer}/oauth/token`, {
          method: "POST", redirect: "manual", signal: AbortSignal.timeout(30_000),
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: CODEX_CLIENT_ID, code_verifier: verifier }).toString(),
        });
        if (r.ok) t = await r.json() as TokenResponse; else await r.body?.cancel().catch(() => undefined);
      } catch { /* below */ }
      const c = t ? credentialFrom(t, now()) : undefined;
      if (!c) { page(res, 502, "OpenAI did not complete the sign-in. You can close this tab and try again."); return finish("OpenAI did not complete the sign-in; nothing was saved"); }
      o.credentials.put("provider", OPENAI_PROVIDER, JSON.stringify(c));
      page(res, 200, "Signed in to ChatGPT. You can close this tab and go back to Orcie.");
      finish();
    })();
  });
  await new Promise<void>((ok, fail) => { server!.once("error", fail); server!.listen(o.port ?? CALLBACK_PORT, "127.0.0.1", () => ok()); }).catch((e: unknown) => {
    finish("port in use");
    throw new Error((e as NodeJS.ErrnoException)?.code === "EADDRINUSE" ? `port ${o.port ?? CALLBACK_PORT} is in use (another ChatGPT or Codex sign-in running?); close it and try again` : "could not start the sign-in listener");
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : CALLBACK_PORT;
  const redirectUri = `http://127.0.0.1:${port}/auth/callback`;
  const q = new URLSearchParams({
    response_type: "code", client_id: CODEX_CLIENT_ID, redirect_uri: redirectUri, scope: SCOPE,
    code_challenge: challenge, code_challenge_method: "S256", state,
    id_token_add_organizations: "true", codex_cli_simplified_flow: "true", originator: "codex_cli_rs",
  });
  active = handle;
  return { url: `${issuer}/oauth/authorize?${q.toString()}`, done, cancel: handle.cancel };
}

const refreshing = new WeakMap<CredentialStore, Promise<string | undefined>>();

/**
 * The stored ChatGPT credential, refreshed first if its access token expires within 5 minutes. Refresh tokens are single-use
 * (rotated), so concurrent callers share one refresh. Undefined when not signed in or the refresh was refused (sign in again).
 */
export async function freshChatGPTCredential(credentials: CredentialStore, o: { fetch?: typeof fetch; issuer?: string; now?(): number } = {}): Promise<string | undefined> {
  const stored = credentials.get("provider", OPENAI_PROVIDER);
  if (stored === undefined) return undefined;
  const c = parseOpenAICredential(stored);
  if (!c) return undefined;
  const now = (o.now ?? Date.now)();
  if (c.expiresAt === undefined || c.expiresAt - now > REFRESH_WINDOW_MS) return stored;
  if (!c.refreshToken) return c.expiresAt > now ? stored : undefined;
  const pending = refreshing.get(credentials);
  if (pending) return pending;
  const p = (async () => {
    try {
      const r = await (o.fetch ?? fetch)(`${(o.issuer ?? AUTH_ISSUER).replace(/\/+$/, "")}/oauth/token`, {
        method: "POST", redirect: "manual", signal: AbortSignal.timeout(45_000), headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_id: CODEX_CLIENT_ID, grant_type: "refresh_token", refresh_token: c.refreshToken }),
      });
      if (!r.ok) { await r.body?.cancel().catch(() => undefined); return c.expiresAt! > now ? stored : undefined; }
      const next = credentialFrom(await r.json() as TokenResponse, now, c);
      if (!next) return c.expiresAt! > now ? stored : undefined;
      const s = JSON.stringify(next);
      credentials.put("provider", OPENAI_PROVIDER, s);
      return s;
    } catch { return c.expiresAt! > now ? stored : undefined; }
    finally { refreshing.delete(credentials); }
  })();
  refreshing.set(credentials, p);
  return p;
}
