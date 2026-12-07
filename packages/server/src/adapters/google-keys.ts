// D84: Google's signing keys for ID tokens, fetched only from Google's fixed JWKS address over TLS, no redirects followed,
// cached by `kid`. An unknown `kid` refreshes the set at most once a minute, so random `kid`s can't make the instance hammer
// Google; otherwise the token is refused (`unknown_kid`).
import { createPublicKey, type KeyObject } from "node:crypto";
import { idTokenKid, verifyGoogleIdToken, type IdTokenCheck } from "../domain/google-idtoken.js";

export const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
export const JWKS_MIN_REFRESH_MS = 60_000;
const MAX_BYTES = 64 * 1024;

export interface GoogleKeys {
  /** Checks a token, refreshing the key set first when it names a `kid` not held (at most once a minute). */
  check(token: string, o: { clientId: string; nonce: string; nowS: number }): Promise<IdTokenCheck>;
  /** How many fetches have been made (tests). */
  fetches(): number;
}

export function openGoogleKeys(o: { fetch?: typeof fetch; nowMs?: () => number } = {}): GoogleKeys {
  const doFetch = o.fetch ?? fetch;
  const now = o.nowMs ?? Date.now;
  let keys = new Map<string, KeyObject>();
  let lastFetch = -Infinity, count = 0;
  const refresh = async () => {
    if (now() - lastFetch < JWKS_MIN_REFRESH_MS) return;
    lastFetch = now(); count++;
    try {
      const r = await doFetch(GOOGLE_JWKS_URL, { redirect: "error", signal: AbortSignal.timeout(10_000) });
      if (r.status !== 200) { await r.body?.cancel().catch(() => undefined); return; }
      const text = await r.text();
      if (text.length > MAX_BYTES) return;
      const set = JSON.parse(text) as { keys?: unknown };
      if (!Array.isArray(set.keys)) return;
      const next = new Map<string, KeyObject>();
      for (const k of set.keys as Array<Record<string, unknown>>) {
        if (k["kty"] !== "RSA" || (k["alg"] !== undefined && k["alg"] !== "RS256") || (k["use"] !== undefined && k["use"] !== "sig")) continue;
        if (typeof k["kid"] !== "string" || typeof k["n"] !== "string" || typeof k["e"] !== "string") continue;
        try { next.set(k["kid"], createPublicKey({ key: { kty: "RSA", n: k["n"], e: k["e"] }, format: "jwk" })); } catch { /* skip a bad key */ }
      }
      if (next.size) keys = next;
    } catch { /* keep the keys held */ }
  };
  return {
    async check(token, c) {
      const kid = idTokenKid(token);
      if (kid && !keys.has(kid)) await refresh();
      return verifyGoogleIdToken(token, { keys, clientId: c.clientId, nonce: c.nonce, nowS: c.nowS });
    },
    fetches: () => count,
  };
}
