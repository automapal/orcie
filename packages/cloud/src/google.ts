// C0: the cloud's Google step (docs/design/cloud-connect.md). The cloud is the only holder of the Google OAuth client; its
// secret is read from a mode-600 file at start and is only ever sent to Google's token endpoint, never logged or returned.
//
// Authorization code flow with PKCE (S256), a fresh state and nonce per flow. The ID token comes back from Google's token
// endpoint over TLS, and is still checked in full: RS256 signature by a current Google key, issuer, audience, expiry, the
// flow's nonce and a verified email.
import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";

export interface GoogleIdentity {
  readonly sub: string; readonly email: string; readonly name: string;
  /** D84: Google's ID token exactly as Google issued it (already checked here), for an instance that checks it itself. */
  readonly idToken?: string;
}

export interface GoogleClient {
  authorizeUrl(p: { state: string; nonce: string; codeChallenge: string; redirectUri: string }): string;
  /** The verified identity for a code, or undefined for any failure (no reason leaves this function). */
  identify(p: { code: string; codeVerifier: string; redirectUri: string; nonce: string; nowS: number }): Promise<GoogleIdentity | undefined>;
}

export const pkceChallenge = (verifier: string): string => createHash("sha256").update(verifier).digest("base64url");
export const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
const SUB = /^[A-Za-z0-9_-]{1,255}$/;

/** The ID token's claims, if every check holds. Pure apart from the keys passed in. */
export function checkIdToken(token: string, o: { keys: ReadonlyMap<string, KeyObject>; clientId: string; nonce: string; nowS: number }): GoogleIdentity | undefined {
  if (typeof token !== "string" || token.length > 16_384) return undefined;
  const parts = token.split(".");
  if (parts.length !== 3) return undefined;
  let h: Record<string, unknown>, b: Record<string, unknown>;
  try { h = JSON.parse(Buffer.from(parts[0]!, "base64url").toString("utf8")); b = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")); } catch { return undefined; }
  if (!h || !b || typeof h !== "object" || typeof b !== "object") return undefined;
  if (h["alg"] !== "RS256" || typeof h["kid"] !== "string") return undefined;
  const key = o.keys.get(h["kid"]);
  if (!key) return undefined;
  try { if (!verify("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2]!, "base64url"))) return undefined; } catch { return undefined; }
  if (!GOOGLE_ISSUERS.includes(b["iss"] as string)) return undefined;
  const aud = b["aud"];
  if (!(aud === o.clientId || (Array.isArray(aud) && aud.includes(o.clientId) && b["azp"] === o.clientId))) return undefined;
  if (typeof b["exp"] !== "number" || b["exp"] <= o.nowS) return undefined;
  if (typeof b["iat"] === "number" && b["iat"] > o.nowS + 300) return undefined;
  if (typeof b["nonce"] !== "string" || b["nonce"] !== o.nonce) return undefined;
  if (typeof b["sub"] !== "string" || !SUB.test(b["sub"])) return undefined;
  const email = b["email"];
  if (typeof email !== "string" || email.length > 320 || !/^[^@\s]+@[^@\s]+$/.test(email)) return undefined;
  // Only a verified address: the instance shows it and the owner approves people by it.
  if (b["email_verified"] !== true && b["email_verified"] !== "true") return undefined;
  const name = typeof b["name"] === "string" && b["name"].trim() ? b["name"].trim().slice(0, 80) : email.split("@")[0]!;
  return { sub: b["sub"], email: email.toLowerCase(), name };
}

/**
 * Google's endpoints. `doFetch` is only replaced in tests. No redirects are followed; Google's keys are cached for an hour and
 * fetched again once if a token names a key not in the cache.
 */
export function createGoogleClient(o: { clientId: string; clientSecret: () => string; doFetch?: typeof fetch; nowMs?: () => number }): GoogleClient {
  const doFetch = o.doFetch ?? fetch;
  const nowMs = o.nowMs ?? Date.now;
  let cache: { at: number; keys: Map<string, KeyObject> } | undefined;
  const fetchKeys = async (): Promise<Map<string, KeyObject>> => {
    const r = await doFetch("https://www.googleapis.com/oauth2/v3/certs", { redirect: "manual", signal: AbortSignal.timeout(10_000) });
    if (r.status !== 200) throw new Error("keys");
    const j = (await r.json()) as { keys?: Array<Record<string, unknown>> };
    const keys = new Map<string, KeyObject>();
    for (const k of j.keys ?? []) {
      if (typeof k["kid"] !== "string" || k["kty"] !== "RSA") continue;
      try { keys.set(k["kid"], createPublicKey({ key: { kty: "RSA", n: k["n"], e: k["e"] } as never, format: "jwk" })); } catch { /* skipped */ }
    }
    cache = { at: nowMs(), keys };
    return keys;
  };
  const keysFor = async (token: string): Promise<Map<string, KeyObject>> => {
    let kid: unknown;
    try { kid = (JSON.parse(Buffer.from(token.split(".")[0] ?? "", "base64url").toString("utf8")) as { kid?: unknown }).kid; } catch { kid = undefined; }
    if (cache && nowMs() - cache.at < 3_600_000 && (typeof kid !== "string" || cache.keys.has(kid))) return cache.keys;
    // A kid we don't know: fetch again, at most once a minute, so junk tokens can't make us hammer Google.
    if (cache && nowMs() - cache.at < 60_000) return cache.keys;
    return fetchKeys();
  };
  return {
    authorizeUrl(p) {
      const q = new URLSearchParams({
        response_type: "code", client_id: o.clientId, redirect_uri: p.redirectUri, scope: "openid email profile",
        state: p.state, nonce: p.nonce, code_challenge: p.codeChallenge, code_challenge_method: "S256", prompt: "select_account",
      });
      return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
    },
    async identify(p) {
      try {
        const r = await doFetch("https://oauth2.googleapis.com/token", {
          method: "POST", redirect: "manual", signal: AbortSignal.timeout(10_000),
          headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
          body: new URLSearchParams({ grant_type: "authorization_code", code: p.code, code_verifier: p.codeVerifier, client_id: o.clientId, client_secret: o.clientSecret(), redirect_uri: p.redirectUri }),
        });
        if (r.status !== 200) { await r.body?.cancel().catch(() => undefined); return undefined; }
        const j = (await r.json()) as { id_token?: unknown };
        if (typeof j.id_token !== "string") return undefined;
        const who = checkIdToken(j.id_token, { keys: await keysFor(j.id_token), clientId: o.clientId, nonce: p.nonce, nowS: p.nowS });
        return who ? { ...who, idToken: j.id_token } : undefined;
      } catch { return undefined; }
    },
  };
}
