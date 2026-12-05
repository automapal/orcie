import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from "node:crypto";

export type OidcConfig = { clientId: string; clientSecret: string; redirectUri: string; authUrl: string; tokenUrl: string; jwksUrl: string; issuers: string[] };
export const GOOGLE_DEFAULTS = { authUrl: "https://accounts.google.com/o/oauth2/v2/auth", tokenUrl: "https://oauth2.googleapis.com/token", jwksUrl: "https://www.googleapis.com/oauth2/v3/certs", issuers: ["https://accounts.google.com", "accounts.google.com"] };
export type Fetcher = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>;

const b64u = (n: number) => randomBytes(n).toString("base64url");
export const sha256b64u = (s: string) => createHash("sha256").update(s).digest("base64url");
export const safeEqual = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

export function loginStore(ttlMs = 10 * 60e3, now = () => Date.now()) {
  const m = new Map<string, { nonce: string; verifier: string; exp: number; via: string; app?: string }>();
  return {
    create(via = "local", app?: string) { for (const [k, v] of m) if (v.exp < now()) m.delete(k); if (m.size > 1000) throw new Error("too many logins in progress");
      const state = b64u(24), nonce = b64u(24), verifier = b64u(48); m.set(state, { nonce, verifier, exp: now() + ttlMs, via, app }); return { state, nonce, verifier, challenge: sha256b64u(verifier) }; },
    take(state: string, via = "local") { const v = m.get(state); m.delete(state); return v && v.exp >= now() && v.via === via ? v : null; }, 
    get size() { return m.size; },
  };
}

export function authorizeUrl(c: OidcConfig, p: { state: string; nonce: string; challenge: string }) {
  const u = new URL(c.authUrl);
  for (const [k, v] of Object.entries({ client_id: c.clientId, redirect_uri: c.redirectUri, response_type: "code", scope: "openid email profile", state: p.state, nonce: p.nonce, code_challenge: p.challenge, code_challenge_method: "S256", prompt: "select_account" })) u.searchParams.set(k, v);
  return u.toString();
}

export async function exchangeCode(c: OidcConfig, code: string, verifier: string, f: Fetcher): Promise<string> {
  const r = await f(c.tokenUrl, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: c.clientId, client_secret: c.clientSecret, redirect_uri: c.redirectUri, grant_type: "authorization_code", code_verifier: verifier }).toString() });
  const j = r.ok ? await r.json() : null; if (!j || typeof j.id_token !== "string") throw new Error("token exchange failed"); return j.id_token;
}

export type Profile = { sub: string; email: string; emailVerified: boolean; name: string; picture: string };
export async function verifyIdToken(c: OidcConfig, token: string, expect: { nonce: string }, f: Fetcher, now = () => Date.now()): Promise<Profile> {
  const parts = String(token).split("."); if (parts.length !== 3) throw new Error("malformed token");
  let header: any, claims: any; try { header = JSON.parse(Buffer.from(parts[0], "base64url").toString()); claims = JSON.parse(Buffer.from(parts[1], "base64url").toString()); } catch { throw new Error("malformed token"); }
  if (header.alg !== "RS256") throw new Error("unsupported alg"); 
  const r = await f(c.jwksUrl); const jwks = r.ok ? await r.json() : null; const jwk = jwks?.keys?.find((k: any) => k.kid === header.kid && k.kty === "RSA");
  if (!jwk) throw new Error("unknown signing key");
  const ok = verify("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), createPublicKey({ key: jwk, format: "jwk" }), Buffer.from(parts[2], "base64url")); if (!ok) throw new Error("bad signature");
  if (!c.issuers.includes(claims.iss)) throw new Error("bad issuer");
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud]; if (!aud.includes(c.clientId) || (aud.length > 1 && claims.azp !== c.clientId)) throw new Error("bad audience");
  const t = Math.floor(now() / 1000); if (typeof claims.exp !== "number" || claims.exp + 30 < t) throw new Error("token expired"); if (typeof claims.iat === "number" && claims.iat - 300 > t) throw new Error("token from the future");
  if (typeof claims.nonce !== "string" || !safeEqual(claims.nonce, expect.nonce)) throw new Error("bad nonce");
  if (typeof claims.sub !== "string" || !claims.sub || typeof claims.email !== "string") throw new Error("missing claims");
  return { sub: claims.sub, email: claims.email, emailVerified: claims.email_verified === true, name: String(claims.name ?? claims.email), picture: String(claims.picture ?? "") };
}

export const APP_CHALLENGE = /^[A-Za-z0-9_-]{43}$/, APP_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
export function appCodeStore(ttlMs = 60e3, now = () => Date.now()) {
  const m = new Map<string, { userId: number; challenge: string; exp: number }>();
  return {
    create(userId: number, challenge: string) { for (const [k, v] of m) if (v.exp < now()) m.delete(k); if (m.size > 1000) throw new Error("too many app logins in progress"); const code = b64u(32); m.set(sha256b64u(code), { userId, challenge, exp: now() + ttlMs }); return code; },
    redeem(code: string, verifier: string): number | null { const h = sha256b64u(code), v = m.get(h); m.delete(h); if (!v || v.exp < now() || !APP_VERIFIER.test(verifier) || !safeEqual(sha256b64u(verifier), v.challenge)) return null; return v.userId; },
    get size() { return m.size; },
  };
}
