// D143: Identity Platform (email and password) ID tokens, checked by the instance itself (design docs/design/d143-server-device-link.md,
// "Trust (A)"). A COPY of packages/cloud/src/idp.ts (Author: automapal-backend-dev); the server can't import the private cloud package and
// the contract has no node:crypto. test/signin/idp-checker-fixtures.test.ts runs the same fixture tokens through both copies' rules so they
// don't drift. The owner is bound as `idp:<uid>`, never by email.
import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";

/**
 * The Identity Platform project whose tokens this release accepts: public, pinned like GOOGLE_CLIENT_ID. Unset until the deploy's value
 * is the cloud's (docs/ops/google-cloud-setup.md; ORCIE_IDP_PROJECT overrides it for a self-hosted cloud). Unset means no email owner can be bound: the token is refused, never trusted.
 */
export const IDP_PROJECT: string | undefined = "automapal-orcie";
/** Whether a token claims to come from Identity Platform (its issuer), so the right checker runs. Says nothing about validity. */
export const isIdpToken = (token: string): boolean => { const b = part(token.split(".")[1] ?? ""); return typeof b?.["iss"] === "string" && b["iss"].startsWith("https://securetoken.google.com/"); };
export type IdpChecker = { check(token: string, c?: { notBeforeS?: number }): Promise<IdpIdentity | undefined> };

export interface IdpIdentity {
  /** Identity Platform's user id. The cloud keys the account by `idp:<uid>`, never by the email. */
  readonly uid: string;
  readonly email: string;
  readonly name?: string;
}

/** Google's published securetoken keys (JWK), the only keys an Identity Platform ID token may be signed with. */
export const IDP_KEYS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const DRIFT_S = 30;
/** The person must have just typed the password: a token from an older sign-in is refused, however long it has left. */
export const IDP_MAX_AUTH_AGE_S = 5 * 60;
/** D143: the token itself must be at most this old (the lead's rule; the cloud's copy checks auth_time only). */
export const IDP_MAX_IAT_AGE_S = 10 * 60;

const part = (s: string): Record<string, unknown> | undefined => {
  try { const v: unknown = JSON.parse(Buffer.from(s, "base64url").toString("utf8")); return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : undefined; } catch { return undefined; }
};
/** Exactly the base64url text its own bytes encode to: no padding, no other characters, no spare bits set. */
const canonical = (p: string): boolean => p !== "" && /^[A-Za-z0-9_-]+$/.test(p) && Buffer.from(p, "base64url").toString("base64url") === p;
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/**
 * The token's identity if every check holds, else undefined (one answer for every failure). Pure apart from the keys passed in.
 * 1. three parts; header alg exactly RS256 and a kid in the key set (never `none`, `HS*` or a key carried by the token);
 * 2. an RS256 signature by that key;
 * 3. iss `https://securetoken.google.com/<project>` and aud `<project>`, exact strings (aud never an array);
 * 4. exp in the future, iat and auth_time not in the future (30 s drift), auth_time no older than 5 minutes;
 * 5. sub 1 to 128 characters and equal to user_id;
 * 6. email a string of at most 254 characters, email_verified exactly true;
 * 7. firebase.sign_in_provider exactly "password";
 * 8. given `notBeforeS`, auth_time no earlier than it (30 s drift).
 *
 * D149 PR 2 (commander's nonce nit): an Identity Platform password sign-in (accounts:signInWithPassword) takes no caller nonce and
 * its ID token carries none, so the token cannot be bound to this browser's flow nonce the way a Google OIDC token is. Instead the
 * caller passes the flow's start as `notBeforeS`: a token from a sign-in before this flow began is refused, so only a sign-in made
 * during this flow (within its 10 minutes) is accepted, once, on top of the flow's own nonce/state the cloud assertion is bound to.
 */
export function checkIdpToken(token: string, o: { keys: ReadonlyMap<string, KeyObject>; project: string; nowS: number; notBeforeS?: number }): IdpIdentity | undefined {
  if (typeof token !== "string" || token.length > 16_384 || !o.project) return undefined;
  const parts = token.split(".");
  // Canonical base64url only (QA on d2c81ef3): Node's decoder ignores '=', stray characters and the spare bits of the last
  // character, so a padded or tweaked copy of a token would still verify and slip past the replay set, which keys on the string.
  if (parts.length !== 3 || !parts.every(canonical)) return undefined;
  const h = part(parts[0]!), b = part(parts[1]!);
  if (!h || !b) return undefined;
  if (h["alg"] !== "RS256" || typeof h["kid"] !== "string") return undefined;
  const key = o.keys.get(h["kid"]);
  if (!key) return undefined;
  try { if (!verify("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2]!, "base64url"))) return undefined; } catch { return undefined; }
  if (b["iss"] !== `https://securetoken.google.com/${o.project}` || b["aud"] !== o.project) return undefined;
  if (!num(b["exp"]) || b["exp"] <= o.nowS - DRIFT_S) return undefined;
  if (!num(b["iat"]) || b["iat"] > o.nowS + DRIFT_S || b["iat"] < o.nowS - IDP_MAX_IAT_AGE_S) return undefined; // D143 (lead): at most 10 minutes old
  if (!num(b["auth_time"]) || b["auth_time"] > o.nowS + DRIFT_S || b["auth_time"] < o.nowS - IDP_MAX_AUTH_AGE_S) return undefined;
  if (o.notBeforeS !== undefined && b["auth_time"] < o.notBeforeS - DRIFT_S) return undefined;
  const sub = b["sub"];
  if (typeof sub !== "string" || sub.length < 1 || sub.length > 128 || b["user_id"] !== sub) return undefined;
  const email = b["email"];
  if (typeof email !== "string" || email.length > 254 || !/^[^@\s]+@[^@\s]+$/.test(email)) return undefined;
  if (b["email_verified"] !== true) return undefined;
  const fb = b["firebase"];
  if (!fb || typeof fb !== "object" || (fb as Record<string, unknown>)["sign_in_provider"] !== "password") return undefined;
  const name = typeof b["name"] === "string" && b["name"].trim() ? b["name"].trim().slice(0, 80) : undefined;
  return { uid: sub, email: email.toLowerCase(), ...(name ? { name } : {}) };
}

/**
 * Accepts each token once: its SHA-256 is kept until the token would have expired, so the same token posted twice is refused the
 * second time. Memory only (a restart forgets, and the 5-minute auth_time window bounds what a restart could let through again).
 */
export function createReplaySet(max = 100_000) {
  const seen = new Map<string, number>();
  return {
    /** True the first time this token is seen (and records it); false after that. */
    once(token: string, expS: number, nowS: number): boolean {
      for (const [k, exp] of seen) { if (exp > nowS) break; seen.delete(k); } // insertion order is close to expiry order
      const k = createHash("sha256").update(token).digest("base64url");
      if (seen.has(k)) return false;
      while (seen.size >= max) seen.delete(seen.keys().next().value as string);
      seen.set(k, expS);
      return true;
    },
    size: () => seen.size,
  };
}

/** The exp claim, unchecked (for the replay set, after checkIdpToken has passed). */
export const idpTokenExp = (token: string): number | undefined => { const b = part(token.split(".")[1] ?? ""); return b && num(b["exp"]) ? b["exp"] : undefined; };

/**
 * Checks Identity Platform ID tokens with Google's keys: cached for an hour, fetched again once when a token names a key not in the
 * cache (at most once a minute, so junk tokens can't make us hammer Google), no redirects followed, then once-only per token.
 */
export function createIdpChecker(o: { project: string; doFetch?: typeof fetch; nowMs?: () => number }) {
  const doFetch = o.doFetch ?? fetch;
  const nowMs = o.nowMs ?? Date.now;
  const replay = createReplaySet();
  let cache: { at: number; keys: Map<string, KeyObject> } | undefined;
  const fetchKeys = async (): Promise<Map<string, KeyObject>> => {
    const r = await doFetch(IDP_KEYS_URL, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
    if (r.status !== 200) { await r.body?.cancel().catch(() => undefined); throw new Error("keys"); }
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
    const kid = part(token.split(".")[0] ?? "")?.["kid"];
    if (cache && nowMs() - cache.at < 3_600_000 && (typeof kid !== "string" || cache.keys.has(kid))) return cache.keys;
    if (cache && nowMs() - cache.at < 60_000) return cache.keys;
    return fetchKeys();
  };
  return {
    /** The identity for a token Google issued just now, once; undefined for any failure, a replay or Google's keys unreachable. */
    async check(token: string, c: { notBeforeS?: number } = {}): Promise<IdpIdentity | undefined> {
      if (typeof token !== "string" || token.length > 16_384) return undefined;
      const nowS = Math.floor(nowMs() / 1000);
      let keys: Map<string, KeyObject>;
      try { keys = await keysFor(token); } catch { return undefined; }
      const who = checkIdpToken(token, { keys, project: o.project, nowS, ...(c.notBeforeS !== undefined ? { notBeforeS: c.notBeforeS } : {}) });
      if (!who) return undefined;
      return replay.once(token, idpTokenExp(token) ?? nowS, nowS) ? who : undefined;
    },
  };
}
