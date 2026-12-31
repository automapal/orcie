// #1795 slice (b) [automapal-orcie-be]: `hook.verify` scheme `jwt-rs256` (docs/design/d1662-chat-channels.md §14.2): the token
// checks and the key-set cache. Keys and issuer come only from the approved manifest's `jwt`; the audience is the binding's own slot.
// The fetch is injected (adapters/plugin-jwks-fetch.ts holds the plugin-host.md §5 guard), so this module makes no request itself.
import { createPublicKey, verify as rsaVerify, type KeyObject } from "node:crypto";
import { PLUGIN_CHAT_CHANNEL_LIMITS as L, type PluginChannelJwt, type PluginHookVerifyCode } from "@orcie/contract";

/** One GET of a key set: the status, the body (capped by the adapter) and the `Cache-Control` value. Throws `{code}` when there is
 *  no answer (a refused address, a timeout, a redirect, an oversized body). */
export type JwksFetch = (url: string) => Promise<{ status: number; body: Buffer; cacheControl?: string }>;

export interface JwksDeps {
  readonly fetch?: JwksFetch;
  now(): number;
  audit(kind: string, detail: string): void;
}

export interface JwtCheck {
  readonly installId: string;
  readonly pluginId: string;
  readonly jwt: PluginChannelJwt;
  /** The binding's audience value. */
  readonly audience: string;
  /** The request's header value, undefined when absent. */
  readonly header: string | undefined;
  readonly prefix?: string;
}

interface SetEntry {
  readonly pluginId: string;
  /** kid → the usable key, or null when the set's key of that kid fails §14.2 step 3. */
  keys?: Map<string, KeyObject | null>;
  fetchedAt: number;
  expiresAt: number;
  /** The last fetch attempt, good or failed: refetches are at most one a minute per set. */
  lastAttempt: number;
  inFlight?: Promise<void>;
}

const TOKEN = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]*)$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const json = (part: string): unknown => { try { return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as unknown; } catch { return undefined; } };

/** §14.2 step 3: a key the set may use, or null. Only the public parts are read. */
function usableKey(k: Record<string, unknown>): KeyObject | null {
  if (k.kty !== "RSA" || (k.use !== undefined && k.use !== "sig") || (k.alg !== undefined && k.alg !== "RS256")) return null;
  if (typeof k.n !== "string" || typeof k.e !== "string") return null;
  try {
    const key = createPublicKey({ key: { kty: "RSA", n: k.n, e: k.e }, format: "jwk" });
    const bits = key.asymmetricKeyDetails?.modulusLength ?? 0;
    return bits >= 2048 && bits <= 4096 ? key : null;
  } catch { return null; }
}

/** `Cache-Control: max-age`, clamped to 5 min – 24 h; 1 h when absent. */
function ttlOf(cc: string | undefined): number {
  const m = cc ? /(?:^|[\s,])max-age\s*=\s*"?(\d{1,10})"?/i.exec(cc) : null;
  if (!m) return L.jwksDefaultMs;
  return Math.min(L.jwksMaxMs, Math.max(L.jwksMinMs, Number(m[1]) * 1000));
}

export function createJwksCache(deps: JwksDeps) {
  const sets = new Map<string, SetEntry>();

  const fetchSet = async (e: SetEntry, url: string) => {
    const t = deps.now();
    e.lastAttempt = t;
    const host = (() => { try { return new URL(url).hostname; } catch { return "-"; } })();
    let failed: string | undefined;
    let keys: Map<string, KeyObject | null> | undefined;
    let ttl = L.jwksDefaultMs;
    let count = 0;
    if (!deps.fetch) failed = "unavailable";
    else {
      try {
        const res = await deps.fetch(url);
        const body = res.status === 200 && res.body.length <= L.jwksBytes ? (() => { try { return JSON.parse(res.body.toString("utf8")) as unknown; } catch { return undefined; } })() : undefined;
        if (res.status !== 200) failed = `status_${res.status}`;
        else if (res.body.length > L.jwksBytes) failed = "too_large";
        else if (!isObj(body) || !Array.isArray(body.keys)) failed = "bad_body";
        else {
          keys = new Map();
          count = body.keys.length;
          for (const k of body.keys) {
            if (!isObj(k) || typeof k.kid !== "string" || keys.get(k.kid)) continue;
            keys.set(k.kid, usableKey(k));
          }
          ttl = ttlOf(res.cacheControl);
        }
      } catch (err) {
        const code = (err as { code?: unknown } | null)?.code;
        failed = typeof code === "string" && /^[a-z_]{1,32}$/.test(code) ? code : "unreachable";
      }
    }
    if (keys) {
      const done = deps.now();
      e.keys = keys; e.fetchedAt = done; e.expiresAt = done + ttl;
      deps.audit("plugin.keys", `${e.pluginId} ${host} ok ${count}`);
    } else deps.audit("plugin.keys", `${e.pluginId} ${host} failed ${failed}`);
  };

  /** Refetch unless one ran in the last minute; racing callers share one request. */
  const refetch = async (e: SetEntry, url: string) => {
    if (e.inFlight) return e.inFlight;
    if (e.lastAttempt !== 0 && deps.now() - e.lastAttempt < L.jwksRefetchMs) return;
    e.inFlight = fetchSet(e, url).finally(() => { e.inFlight = undefined; });
    return e.inFlight;
  };

  /** The keys to use now, or undefined when there is no good set within 24 h of its fetch. */
  const current = (e: SetEntry) => (e.keys && deps.now() - e.fetchedAt < L.jwksStaleMs ? e.keys : undefined);

  /** §14.2 steps 1–6; the first failure decides the code. undefined when the token verifies. */
  const verify = async (c: JwtCheck): Promise<PluginHookVerifyCode | undefined> => {
    // 1. The header and the token's shape.
    if (c.header === undefined) return "no_header";
    let tok = c.header;
    if (c.prefix !== undefined) { if (!tok.startsWith(c.prefix)) return "bad_signature"; tok = tok.slice(c.prefix.length); }
    if (Buffer.byteLength(tok) > L.jwtTokenBytes) return "bad_signature";
    const m = TOKEN.exec(tok);
    if (!m) return "bad_signature";
    const [, h64, c64, s64] = m as unknown as [string, string, string, string];
    // 2. The token header: only RS256 with a string kid; jku, x5u, jwk and x5c are never read.
    const head = json(h64);
    if (!isObj(head) || head.alg !== "RS256" || typeof head.kid !== "string") return "bad_signature";
    const kid = head.kid;
    // 3. The key, from the manifest's jwksUrl only.
    const id = `${c.installId} ${c.jwt.jwksUrl}`;
    let e = sets.get(id);
    if (!e) { e = { pluginId: c.pluginId, fetchedAt: 0, expiresAt: 0, lastAttempt: 0 }; sets.set(id, e); }
    if (!e.keys || deps.now() >= e.expiresAt) await refetch(e, c.jwt.jwksUrl);
    let keys = current(e);
    if (keys && !keys.has(kid)) { await refetch(e, c.jwt.jwksUrl); keys = current(e); }
    if (!keys) return "no_keys";
    const key = keys.get(kid);
    if (!key) return "bad_signature";
    // 4. The signature over the first two parts.
    const sig = Buffer.from(s64, "base64url");
    let good = false;
    try { good = sig.length > 0 && rsaVerify("RSA-SHA256", Buffer.from(`${h64}.${c64}`), key, sig); } catch { good = false; }
    if (!good) return "bad_signature";
    // 5. The times, with 5 minutes of skew.
    const claims = json(c64);
    if (!isObj(claims)) return "bad_signature";
    const t = deps.now();
    const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
    if (!num(claims.exp) || (claims.nbf !== undefined && !num(claims.nbf)) || (claims.iat !== undefined && !num(claims.iat))) return "stale";
    if ((claims.exp as number) * 1000 + L.jwtSkewMs < t) return "stale";
    for (const k of ["nbf", "iat"] as const) if (claims[k] !== undefined && (claims[k] as number) * 1000 - L.jwtSkewMs > t) return "stale";
    // 6. The issuer, byte for byte, and the binding's own audience.
    if (claims.iss !== c.jwt.issuer) return "bad_signature";
    const aud = claims.aud;
    if (!(aud === c.audience || (Array.isArray(aud) && aud.some((a) => a === c.audience)))) return "bad_signature";
    return undefined;
  };

  /** Plugin remove: the plugin's cached sets go. */
  const drop = (pluginId: string) => { for (const [k, e] of sets) if (e.pluginId === pluginId) sets.delete(k); };

  return { verify, drop };
}
export type JwksCache = ReturnType<typeof createJwksCache>;
