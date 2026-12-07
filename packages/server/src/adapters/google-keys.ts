// D84: Google's signing keys for ID tokens, fetched only from Google's fixed JWKS address over TLS, no redirects followed,
// cached by `kid`. An unknown `kid` refreshes the set at most once a minute, so random `kid`s can't make the instance hammer
// Google; otherwise the token is refused (`unknown_kid`).
import { createPublicKey, type KeyObject } from "node:crypto";
import { idTokenKid, verifyGoogleIdToken, type IdTokenCheck } from "../domain/google-idtoken.js";
import { capped } from "./cloud-client.js";

export const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
export const JWKS_MIN_REFRESH_MS = 60_000;
const MAX_BYTES = 64 * 1024;
/**
 * How long a fetched set is trusted. Google rotates its keys and stops publishing an old one; after this the set is fetched
 * again before the next check, and a key no longer published is gone. If that fetch fails the instance refuses tokens rather
 * than keep trusting a set it can't confirm (fail closed).
 */
export const JWKS_MAX_AGE_MS = 6 * 60 * 60_000;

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
  let lastFetch = -Infinity, fetchedAt = -Infinity, count = 0;
  let inFlight: Promise<void> | undefined;
  // One fetch at a time: a check that arrives while a refresh runs waits for it instead of being refused at once.
  const refresh = (): Promise<void> => {
    if (inFlight) return inFlight;
    if (now() - lastFetch < JWKS_MIN_REFRESH_MS) return Promise.resolve();
    inFlight = fetchKeys().finally(() => { inFlight = undefined; });
    return inFlight;
  };
  const fetchKeys = async () => {
    lastFetch = now(); count++;
    try {
      const r = await doFetch(GOOGLE_JWKS_URL, { redirect: "error", signal: AbortSignal.timeout(10_000) });
      if (r.status !== 200) { await r.body?.cancel().catch(() => undefined); return; }
      // Read at most MAX_BYTES: a huge body is dropped while streaming, never held whole.
      const text = await capped(r, MAX_BYTES);
      if (text === undefined) return;
      const set = JSON.parse(text) as { keys?: unknown };
      if (!Array.isArray(set.keys)) return;
      const next = new Map<string, KeyObject>();
      for (const k of set.keys as Array<Record<string, unknown>>) {
        if (k["kty"] !== "RSA" || (k["alg"] !== undefined && k["alg"] !== "RS256") || (k["use"] !== undefined && k["use"] !== "sig")) continue;
        if (typeof k["kid"] !== "string" || typeof k["n"] !== "string" || typeof k["e"] !== "string") continue;
        try { next.set(k["kid"], createPublicKey({ key: { kty: "RSA", n: k["n"], e: k["e"] }, format: "jwk" })); } catch { /* skip a bad key */ }
      }
      if (next.size) { keys = next; fetchedAt = now(); }
    } catch { /* keep the keys held */ }
  };
  return {
    async check(token, c) {
      const kid = idTokenKid(token);
      const old = now() - fetchedAt >= JWKS_MAX_AGE_MS;
      if (old || (kid && !keys.has(kid))) await refresh();
      // Still no fresh set (Google unreachable past the max age): drop the old keys rather than trust ones that may be retired,
      // so every token is refused (unknown_kid) until a fetch succeeds.
      if (now() - fetchedAt >= JWKS_MAX_AGE_MS) keys = new Map();
      return verifyGoogleIdToken(token, { keys, clientId: c.clientId, nonce: c.nonce, nowS: c.nowS });
    },
    fetches: () => count,
  };
}
