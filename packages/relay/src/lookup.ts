// C1 owner lookup, relay to cloud (cloud-connect.md, "Owner lookup"): GET {cloud}/api/v1/names/{name}, signed by the relay's
// own key over `orcie-c1-lookup\n{name}\n{iat}`. An answer is kept at most 60 s; if the cloud errors or can't be reached, the
// answer is "unreachable" and nothing stale is ever used.
import type { KeyObject } from "node:crypto";
import { lookupMessage, rawKey, signWith } from "./proof.js";

export interface NameRecord {
  readonly name: string; readonly instanceId: string; readonly publicKey: KeyObject; readonly revoked: boolean;
  /** #644: when the cloud last heard of a tunnel open for this instance (epoch ms); absent: never, or a cloud that doesn't say. */
  readonly tunnelSeenMs?: number;
}
export type Lookup = { kind: "ok"; rec: NameRecord } | { kind: "unknown" } | { kind: "unreachable" };
export interface Lookups {
  get(name: string): Promise<Lookup>;
  forget(name: string): void;
  /** Whether an answer for `name` is held now (asking again costs nothing at the cloud). */
  cached(name: string): boolean;
  /** A visitor's lookup of a name not held: at most `newPerMinute` a minute per address. True: allowed (and counted). */
  allowNew(ip: string): boolean;
  /** Whether the answer held for `name` is "unknown". A tunnel's HELLO never trusts it: a name claimed a moment ago would
   *  otherwise be refused for up to a minute (0.0.102). */
  cachedUnknown?(name: string): boolean;
}

export const LOOKUP_TTL_MS = 60_000;
/** Answers held at most (found and not found alike); past it the least recently used go first. */
export const LOOKUP_CACHE_MAX = 10_000;
export const NEW_NAMES_PER_MINUTE = 20;

export function createLookups(o: { cloud: string; key: KeyObject; fetch?: typeof fetch; nowMs?: () => number; ttlMs?: number; maxEntries?: number; newPerMinute?: number; log?: (line: Record<string, unknown>) => void }): Lookups {
  const doFetch = o.fetch ?? fetch;
  const now = o.nowMs ?? Date.now;
  const ttl = o.ttlMs ?? LOOKUP_TTL_MS;
  const max = o.maxEntries ?? LOOKUP_CACHE_MAX;
  const cache = new Map<string, { at: number; v: Lookup }>();
  const hits = new Map<string, number[]>();
  let lastAuthLog = -Infinity;
  const base = o.cloud.replace(/\/+$/, "");
  const ask = async (name: string): Promise<Lookup> => {
    const iat = Math.floor(now() / 1000);
    let r: Response;
    try {
      r = await doFetch(`${base}/api/v1/names/${encodeURIComponent(name)}`, { redirect: "manual", signal: AbortSignal.timeout(5_000),
        headers: { accept: "application/json", "orcie-relay-iat": String(iat), "orcie-relay-signature": signWith(o.key, lookupMessage(name, iat)) } });
    } catch { return { kind: "unreachable" }; }
    if (r.status === 404) { await r.body?.cancel().catch(() => undefined); return { kind: "unknown" }; }
    // 401 relay_auth: the cloud didn't accept this relay's signature (wrong key pinned, or the clock off). Fail closed as
    // unreachable, never as "unknown" (which would close every tunnel), and say so in the log, once a minute.
    if (r.status === 401) {
      await r.body?.cancel().catch(() => undefined);
      if (now() - lastAuthLog >= 60_000) { lastAuthLog = now(); (o.log ?? ((l) => console.log(JSON.stringify({ t: new Date().toISOString(), ...l }))))({ ev: "relay_auth", why: "the cloud refused this relay's signed lookup: check ORCIE_CLOUD_RELAY_PUBLIC and the clock" }); }
      return { kind: "unreachable" };
    }
    if (r.status !== 200) { await r.body?.cancel().catch(() => undefined); return { kind: "unreachable" }; }
    let j: Record<string, unknown>;
    try { j = await r.json() as Record<string, unknown>; } catch { return { kind: "unreachable" }; }
    const key = rawKey(j["public_key"]);
    if (j["name"] !== name || typeof j["instance_id"] !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(j["instance_id"]) || !key || typeof j["revoked"] !== "boolean") return { kind: "unreachable" };
    // revoked is treated as 404 (cloud-connect.md): no new routes, and an open tunnel for the name is closed.
    if (j["revoked"]) return { kind: "unknown" };
    // tunnel_seen (epoch seconds, or null) only words the offline page: a value that isn't one is ignored, never a refusal.
    const seen = j["tunnel_seen"];
    const tunnelSeenMs = typeof seen === "number" && Number.isFinite(seen) && seen > 0 ? seen * 1000 : undefined;
    return { kind: "ok", rec: { name, instanceId: j["instance_id"], publicKey: key, revoked: false, ...(tunnelSeenMs !== undefined ? { tunnelSeenMs } : {}) } };
  };
  return {
    async get(name) {
      const c = cache.get(name);
      if (c && now() - c.at < ttl) { cache.delete(name); cache.set(name, c); return c.v; } // most recently used goes last
      const v = await ask(name);
      cache.delete(name);
      if (v.kind !== "unreachable") cache.set(name, { at: now(), v });
      // A hard cap: the oldest (least recently used) answers go first, expired or not.
      while (cache.size > max) cache.delete(cache.keys().next().value as string);
      return v;
    },
    forget(name) { cache.delete(name); },
    cached(name) { const c = cache.get(name); return c !== undefined && now() - c.at < ttl; },
    cachedUnknown(name) { const c = cache.get(name); return c !== undefined && now() - c.at < ttl && c.v.kind === "unknown"; },
    allowNew(ip) {
      const t = now();
      const list = (hits.get(ip) ?? []).filter((x) => x > t - 60_000);
      if (list.length >= (o.newPerMinute ?? NEW_NAMES_PER_MINUTE)) { hits.delete(ip); hits.set(ip, list); return false; }
      list.push(t); hits.delete(ip); hits.set(ip, list);
      while (hits.size > max) hits.delete(hits.keys().next().value as string);
      return true;
    },
  };
}
