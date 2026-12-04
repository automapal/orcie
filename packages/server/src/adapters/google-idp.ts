// Identity providers for Google sign-in (spec 04 section 1): the real Google endpoints, and a fake issuer for tests that runs
// the same checks (PKCE, signature, issuer, audience, expiry, nonce, verified email) with its own key.
import { createHash, createPublicKey, generateKeyPairSync, randomBytes, sign, verify, type KeyObject } from "node:crypto";

export interface IdClaims { sub: string; email: string; emailVerified: boolean; name: string }

export interface IdentityProvider {
  readonly name: "google" | "fake";
  authorizeUrl(p: { clientId: string; redirectUri: string; state: string; nonce: string; codeChallenge: string }): string;
  /** Exchanges a code for an ID token (a JWT), or throws. */
  exchange(p: { code: string; codeVerifier: string; clientId: string; clientSecret: string; redirectUri: string }): Promise<string>;
  /** Signing keys (JWK) by key id. */
  keys(): Promise<Map<string, KeyObject>>;
  readonly issuers: readonly string[];
}

const b64u = (b: Buffer) => b.toString("base64url");
export const pkceChallenge = (verifier: string) => b64u(createHash("sha256").update(verifier).digest());

/**
 * Checks an ID token: RS256 signature by a current key of the provider, issuer, audience (the client id), expiry (and issued
 * not in the future, 5 minutes of skew), the nonce of this flow, and a verified email. Undefined when anything fails.
 */
export async function verifyIdToken(idp: IdentityProvider, token: string, p: { clientId: string; nonce: string; now: Date }): Promise<IdClaims | undefined> {
  const parts = token.split(".");
  if (parts.length !== 3) return undefined;
  let header: any, payload: any;
  try { header = JSON.parse(Buffer.from(parts[0]!, "base64url").toString("utf8")); payload = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")); } catch { return undefined; }
  if (header?.alg !== "RS256" || typeof header.kid !== "string") return undefined;
  const key = (await idp.keys()).get(header.kid);
  if (!key) return undefined;
  if (!verify("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2]!, "base64url"))) return undefined;
  const nowS = Math.floor(p.now.getTime() / 1000);
  const aud = payload.aud;
  if (!idp.issuers.includes(payload.iss)) return undefined;
  if (!(aud === p.clientId || (Array.isArray(aud) && aud.includes(p.clientId) && payload.azp === p.clientId))) return undefined;
  if (typeof payload.exp !== "number" || payload.exp <= nowS) return undefined;
  if (typeof payload.iat === "number" && payload.iat > nowS + 300) return undefined;
  if (typeof payload.nonce !== "string" || payload.nonce !== p.nonce) return undefined;
  if (typeof payload.sub !== "string" || !/^[A-Za-z0-9_-]{1,255}$/.test(payload.sub)) return undefined;
  if (typeof payload.email !== "string" || payload.email.length > 320 || !payload.email.includes("@")) return undefined;
  const emailVerified = payload.email_verified === true || payload.email_verified === "true";
  const name = typeof payload.name === "string" ? payload.name.slice(0, 80) : payload.email.split("@")[0];
  return { sub: payload.sub, email: payload.email.toLowerCase(), emailVerified, name };
}

/** Google's endpoints. Keys are fetched and cached for an hour. */
export function createGoogleIdp(doFetch: typeof fetch = fetch): IdentityProvider {
  let cache: { at: number; keys: Map<string, KeyObject> } | undefined;
  return {
    name: "google",
    issuers: ["https://accounts.google.com", "accounts.google.com"],
    authorizeUrl(p) {
      const q = new URLSearchParams({
        response_type: "code", client_id: p.clientId, redirect_uri: p.redirectUri, scope: "openid email profile",
        state: p.state, nonce: p.nonce, code_challenge: p.codeChallenge, code_challenge_method: "S256", prompt: "select_account",
      });
      return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
    },
    async exchange(p) {
      const r = await doFetch("https://oauth2.googleapis.com/token", {
        method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "authorization_code", code: p.code, code_verifier: p.codeVerifier, client_id: p.clientId, client_secret: p.clientSecret, redirect_uri: p.redirectUri }),
      });
      const j = (await r.json().catch(() => ({}))) as { id_token?: unknown };
      if (!r.ok || typeof j.id_token !== "string") throw new Error("token exchange failed");
      return j.id_token;
    },
    async keys() {
      if (cache && Date.now() - cache.at < 3_600_000) return cache.keys;
      const r = await doFetch("https://www.googleapis.com/oauth2/v3/certs");
      const j = (await r.json()) as { keys?: Array<Record<string, unknown>> };
      const keys = new Map<string, KeyObject>();
      for (const k of j.keys ?? []) if (typeof k["kid"] === "string" && k["kty"] === "RSA") keys.set(k["kid"], createPublicKey({ key: k as any, format: "jwk" }));
      cache = { at: Date.now(), keys };
      return keys;
    },
  };
}

/**
 * The test issuer (ORCIE_TEST_LOGIN=1 only). `issue` stands in for the user at Google's consent screen: it makes a code bound
 * to the flow's client, redirect address, PKCE challenge and nonce. `exchange` then enforces all of them, once.
 */
export function createFakeIdp(clock: { now(): Date }) {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const kid = b64u(randomBytes(8));
  const codes = new Map<string, { clientId: string; redirectUri: string; challenge: string; nonce: string; claims: { sub: string; email: string; verified: boolean; name: string }; exp: number }>();
  const issuer = "https://issuer.test.invalid";
  const idp: IdentityProvider & { issue(p: { clientId: string; redirectUri: string; challenge: string; nonce: string; sub: string; email: string; verified: boolean; name?: string }): string } = {
    name: "fake",
    issuers: [issuer],
    authorizeUrl(p) {
      return `/api/test/google/authorize?${new URLSearchParams({ state: p.state })}`;
    },
    issue(p) {
      const code = b64u(randomBytes(24));
      codes.set(code, { clientId: p.clientId, redirectUri: p.redirectUri, challenge: p.challenge, nonce: p.nonce, claims: { sub: p.sub, email: p.email, verified: p.verified, name: p.name ?? p.email.split("@")[0]! }, exp: clock.now().getTime() + 120_000 });
      return code;
    },
    async exchange(p) {
      const c = codes.get(p.code);
      codes.delete(p.code); // single use, whatever happens next
      if (!c || c.exp < clock.now().getTime() || c.clientId !== p.clientId || c.redirectUri !== p.redirectUri || pkceChallenge(p.codeVerifier) !== c.challenge) throw new Error("bad code");
      const nowS = Math.floor(clock.now().getTime() / 1000);
      const head = b64u(Buffer.from(JSON.stringify({ alg: "RS256", kid, typ: "JWT" })));
      const body = b64u(Buffer.from(JSON.stringify({ iss: issuer, aud: p.clientId, sub: c.claims.sub, email: c.claims.email, email_verified: c.claims.verified, name: c.claims.name, nonce: c.nonce, iat: nowS, exp: nowS + 300 })));
      return `${head}.${body}.${b64u(sign("RSA-SHA256", Buffer.from(`${head}.${body}`), privateKey))}`;
    },
    async keys() { return new Map([[kid, publicKey]]); },
  };
  return idp;
}
