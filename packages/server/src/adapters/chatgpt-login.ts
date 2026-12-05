// P1, request #7 (owner, 2026-12-05), D49: OpenAI (Codex) agents sign in only with the owner's ChatGPT account, never an
// API key. The sign-in is the pinned Codex 0.174 CLI's own device-code flow (codex-rs/login/src/device_code_auth.rs), so it
// works from any browser, a phone included: the server asks OpenAI for a one-time code, the owner enters it at OpenAI's page,
// the server polls and exchanges. The CLI's browser flow (server.rs, a callback on 127.0.0.1:1455) is kept only for
// `orcie provider signin openai --browser` on the machine itself, never as a quiet fallback. Token refresh as Codex does it
// (auth/manager.rs). The tokens are kept only in the CredentialStore and used only by the server's model tunnel (D46, D49).
// No container, tool, log, response or audit row ever holds them.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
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
 * The CLI's browser sign-in, for `orcie provider signin openai --browser` on the server's machine only (D49: the web uses
 * device code). Listens on 127.0.0.1:1455 for OpenAI's redirect, for up to 10 minutes. One at a time: a new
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
    const got = Buffer.from(u.searchParams.get("state") ?? ""); const want = Buffer.from(state);
    if (got.length !== want.length || !timingSafeEqual(got, want)) return page(res, 400, "This sign-in link is not the one Orcie started. Start the sign-in again from Orcie.");
    const code = u.searchParams.get("code");
    if (!code) { page(res, 400, "ChatGPT sign-in did not finish. You can close this tab and try again."); return finish("ChatGPT sign-in was not completed"); }
    void (async () => {
      const c = await exchange(doFetch, issuer, code, redirectUri, verifier, now());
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

// ---------------------------------------------------------------- device code (D49)

/** The only host a verification link may be on (QA, D49): anything else is refused, never shown. */
export const SIGNIN_HOST = "auth.openai.com";
const DEVICE_TTL_MS = 15 * 60_000; // Codex: the code expires in 15 minutes

export type DeviceStatus = "waiting" | "done" | "expired" | "denied";
export type DeviceStartRefusal = "signin_in_progress" | "device_code_unavailable" | "provider_unreachable";
export interface DeviceStart { id: string; verificationUrl: string; userCode: string; expiresAt: string }

export interface DeviceSignInOptions {
  credentials: CredentialStore;
  fetch?: typeof fetch;
  now?(): number;
  /**
   * Only for tests: a fake issuer for the device-code calls and the exchange (the e2e override, ORCIE_TEST_OPENAI_ISSUER,
   * changes only this); the base the link is built from (default OpenAI's own, whatever the issuer is) and the host it must
   * be on; and fast polling.
   */
  issuer?: string;
  linkIssuer?: string;
  signinHost?: string;
  minIntervalMs?: number;
  /** Audit: started, signed_in, expired, denied (never the code or a token). */
  onEvent?(kind: "provider.signin_started" | "provider.signed_in" | "provider.signin_expired" | "provider.signin_denied"): void;
}

/**
 * The server's device-code sign-ins (D49). One runs at a time; it belongs to the session that started it (another gets
 * undefined, i.e. 404) and ends when OpenAI's code does. The user code is returned once, by start, and kept only in memory
 * for polling OpenAI; the page polls status only.
 */
export function createDeviceSignIns(o: DeviceSignInOptions) {
  const doFetch = o.fetch ?? fetch;
  const now = o.now ?? Date.now;
  const issuer = (o.issuer ?? AUTH_ISSUER).replace(/\/+$/, "");
  const accounts = `${issuer}/api/accounts`;
  type Flow = { id: string; session: string; status: DeviceStatus; expires: number; stop: () => void };
  let current: Flow | undefined;
  // Byte lengths, not string lengths: a non-ASCII id of the right length would make timingSafeEqual throw (500, not 404; QA).
  const sameId = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
  const mine = (id: string, session: string) => (current && sameId(current.id, id) && sameId(current.session, session) ? current : undefined);
  const statusOf = (f: Flow): DeviceStatus => (f.status === "waiting" && now() >= f.expires ? "expired" : f.status);

  async function start(session: string): Promise<{ ok: true; value: DeviceStart } | { ok: false; code: DeviceStartRefusal }> {
    if (current && statusOf(current) === "waiting") return { ok: false, code: "signin_in_progress" };
    let uc: { device_auth_id?: unknown; user_code?: unknown; usercode?: unknown; interval?: unknown };
    try {
      const r = await doFetch(`${accounts}/deviceauth/usercode`, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(30_000), headers: { "content-type": "application/json" }, body: JSON.stringify({ client_id: CODEX_CLIENT_ID }) });
      if (r.status === 404) { await r.body?.cancel().catch(() => undefined); return { ok: false, code: "device_code_unavailable" }; }
      if (!r.ok) { await r.body?.cancel().catch(() => undefined); return { ok: false, code: "provider_unreachable" }; }
      uc = await r.json() as typeof uc;
    } catch { return { ok: false, code: "provider_unreachable" }; }
    const deviceAuthId = uc.device_auth_id; const userCode = uc.user_code ?? uc.usercode;
    if (typeof deviceAuthId !== "string" || !/^[\x21-\x7e]{1,500}$/.test(deviceAuthId) || typeof userCode !== "string" || !/^[A-Za-z0-9-]{4,32}$/.test(userCode)) return { ok: false, code: "provider_unreachable" };
    // The link the owner is sent to: https on OpenAI's own sign-in host only (QA, D49), as the pinned CLI builds it.
    // Built from OpenAI's own address, never from the issuer the calls go to: a test issuer can't change the link (D49).
    const verificationUrl = `${(o.linkIssuer ?? AUTH_ISSUER).replace(/\/+$/, "")}/codex/device`;
    let vu: URL; try { vu = new URL(verificationUrl); } catch { return { ok: false, code: "provider_unreachable" }; }
    const host = o.signinHost ?? SIGNIN_HOST;
    if (vu.hostname !== host || (vu.protocol !== "https:" && o.signinHost === undefined)) return { ok: false, code: "provider_unreachable" };
    // A race with another start while we waited on OpenAI: the first one wins.
    if (current && statusOf(current) === "waiting") return { ok: false, code: "signin_in_progress" };
    const n = Number(typeof uc.interval === "string" ? uc.interval.trim() : uc.interval);
    const interval = Math.max(o.minIntervalMs ?? 1000, (uc.interval !== undefined && Number.isFinite(n) && n >= 0 ? Math.min(n, 60) : 5) * 1000);
    let stopped = false; let timer: NodeJS.Timeout | undefined;
    const flow: Flow = { id: randomBytes(24).toString("base64url"), session, status: "waiting", expires: now() + DEVICE_TTL_MS, stop: () => { stopped = true; if (timer) clearTimeout(timer); } };
    current = flow;
    o.onEvent?.("provider.signin_started");
    const end = (s: Exclude<DeviceStatus, "waiting">) => {
      if (flow.status !== "waiting") return;
      flow.status = s; flow.stop();
      o.onEvent?.(s === "done" ? "provider.signed_in" : s === "expired" ? "provider.signin_expired" : "provider.signin_denied");
    };
    const poll = async () => {
      if (stopped) return;
      if (now() >= flow.expires) return end("expired");
      let r: Response;
      try { r = await doFetch(`${accounts}/deviceauth/token`, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(30_000), headers: { "content-type": "application/json" }, body: JSON.stringify({ device_auth_id: deviceAuthId, user_code: userCode }) }); }
      catch { if (!stopped) { timer = setTimeout(() => void poll(), interval); timer.unref?.(); } return; } // a network blip: keep waiting until the code expires
      if (stopped) { await r.body?.cancel().catch(() => undefined); return; }
      if (r.status === 403 || r.status === 404) { await r.body?.cancel().catch(() => undefined); timer = setTimeout(() => void poll(), interval); timer.unref?.(); return; }
      if (!r.ok) { await r.body?.cancel().catch(() => undefined); return end("denied"); }
      let code: { authorization_code?: unknown; code_verifier?: unknown };
      try { code = await r.json() as typeof code; } catch { return end("denied"); }
      if (typeof code.authorization_code !== "string" || typeof code.code_verifier !== "string") return end("denied");
      const c = await exchange(doFetch, issuer, code.authorization_code, `${issuer}/deviceauth/callback`, code.code_verifier, now());
      if (stopped) return;
      if (!c) return end("denied");
      o.credentials.put("provider", OPENAI_PROVIDER, JSON.stringify(c));
      end("done");
    };
    timer = setTimeout(() => void poll(), interval);
    timer.unref?.();
    return { ok: true, value: { id: flow.id, verificationUrl, userCode, expiresAt: new Date(flow.expires).toISOString() } };
  }

  return {
    start,
    /** The flow's status for the session that started it; undefined (404) for any other id or session. */
    status(id: string, session: string): DeviceStatus | undefined {
      const f = mine(id, session); if (!f) return undefined;
      const s = statusOf(f);
      if (s === "expired" && f.status === "waiting") { f.status = "expired"; f.stop(); o.onEvent?.("provider.signin_expired"); }
      return s;
    },
    /** Cancels the session's own flow; false (404) for any other id or session. */
    cancel(id: string, session: string): boolean {
      const f = mine(id, session); if (!f) return false;
      f.stop(); if (current === f) current = undefined;
      return true;
    },
    /** Cancels this session's own waiting flow, without its id (a reloaded page); false (404) if it has none. */
    cancelMine(session: string): boolean {
      const f = current;
      if (!f || !sameId(f.session, session) || statusOf(f) !== "waiting") return false;
      f.stop(); current = undefined;
      return true;
    },
    /** Stops polling (server shutdown). */
    close() { current?.stop(); },
  };
}
export type DeviceSignIns = ReturnType<typeof createDeviceSignIns>;

/** The authorization-code exchange both flows share (form-encoded, as the Codex CLI sends it). Undefined if refused. */
async function exchange(doFetch: typeof fetch, issuer: string, code: string, redirectUri: string, verifier: string, now: number): Promise<OpenAICredential | undefined> {
  try {
    const r = await doFetch(`${issuer}/oauth/token`, {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(30_000), headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: CODEX_CLIENT_ID, code_verifier: verifier }).toString(),
    });
    if (!r.ok) { await r.body?.cancel().catch(() => undefined); return undefined; }
    return credentialFrom(await r.json() as TokenResponse, now);
  } catch { return undefined; }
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

/**
 * ORCIE_TEST_OPENAI_ISSUER (e2e only, D49): where the device-code calls, the exchange and the refresh go instead of
 * auth.openai.com. Honoured only with ORCIE_TEST_LOGIN=1 and only on a loopback http(s) address; otherwise ignored, so a real
 * install always talks to OpenAI. A release build refuses to start with any ORCIE_TEST_ setting at all (main.ts).
 */
export function testOpenAIIssuer(env: Readonly<Record<string, string | undefined>>): string | undefined {
  const v = env["ORCIE_TEST_OPENAI_ISSUER"];
  if (v === undefined || env["ORCIE_TEST_LOGIN"] !== "1") return undefined;
  let u: URL; try { u = new URL(v); } catch { return undefined; }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || !["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) || u.username || u.password || u.search || u.hash) return undefined;
  return u.origin;
}
