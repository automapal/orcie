/**
 * #1538 step 2 [automapal-orcie-be]: the plugin store's downloads (docs/design/plugin-store.md §3.1). The index, its signature and
 * the packages come only from allowlisted hosts over https on 443, with no userinfo, through the private-address guard and a
 * connection pinned to the checked address. Redirects (GitHub release assets always redirect) are followed by hand, at most 3 hops,
 * and each hop is checked again. Each request has 15 s and a byte cap.
 */
import { isIP } from "node:net";
import { httpsHost } from "../domain/vault-egress.js";
import { pinnedRequest, type LocalFetchInit } from "./local-fetch.js";
import { ownAddresses, refusedAddress, type EgressTls, type Resolve } from "./mcp-egress.js";

/** The hosts every server allows (§3.1). A mirror adds its own host. */
export const STORE_HOSTS = ["github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"] as const;
export const STORE_FETCH_LIMITS = { timeoutMs: 15_000, redirects: 3, indexBytes: 2 * 1024 * 1024 } as const;

export type StoreFetchCode =
  | "store_host_refused" | "private_address" | "unreachable" | "timeout" | "too_big" | "bad_status" | "too_many_redirects";
export class StoreFetchError extends Error {
  constructor(readonly code: StoreFetchCode, readonly host?: string) { super(code); this.name = "StoreFetchError"; }
}
export interface StoreFetchResult { readonly bytes: Uint8Array; readonly host: string; readonly status: number; readonly ms: number }
/** Downloads `url` (at most `maxBytes`); throws StoreFetchError. `host` is the first hop's host, for the audit line. */
export type StoreFetch = (url: string, maxBytes: number) => Promise<StoreFetchResult>;

type PinnedRequest = (a: { ip: string; port: number; https: boolean; host: string }, u: URL, init: LocalFetchInit, tls?: EgressTls) => Promise<Response>;

/** The host of an https URL on 443 with no userinfo, or undefined. An IP literal never passes. `loopback` (e2e only, with test
 *  login: adapters/test-plugin-store.ts) also passes `https://localhost:<port>`, as "localhost". */
export function storeUrlHost(url: string, loopback = false): string | undefined {
  let u: URL;
  try { u = new URL(url); } catch { return undefined; }
  if (loopback && u.protocol === "https:" && u.hostname === "localhost" && u.username === "" && u.password === "") return "localhost";
  if (u.protocol !== "https:" || u.port !== "" || u.username !== "" || u.password !== "") return undefined;
  const h = httpsHost(u.href);
  if (!h || isIP(h.replace(/^\[|\]$/g, ""))) return undefined;
  return h;
}

export function createStoreFetch(o: {
  readonly hosts: readonly string[];
  readonly resolve: Resolve;
  readonly request?: PinnedRequest;
  readonly own?: ReadonlySet<string>;
  readonly tls?: EgressTls;
  readonly timeoutMs?: number;
  readonly now?: () => number;
  /** e2e only, with test login (adapters/test-plugin-store.ts): `https://localhost:<port>` goes to 127.0.0.1 on that port, past the
   *  address check, with the process's CAs (NODE_EXTRA_CA_CERTS). Every other host is unchanged. */
  readonly loopback?: boolean;
}): StoreFetch {
  const allowed = new Set(o.hosts.map((h) => h.toLowerCase()));
  const send = o.request ?? pinnedRequest;
  const now = o.now ?? Date.now;
  return async (url, maxBytes) => {
    const t0 = now();
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), o.timeoutMs ?? STORE_FETCH_LIMITS.timeoutMs);
    const aborted = new Promise<never>((_ok, fail) => ac.signal.addEventListener("abort", () => fail(new Error("aborted")), { once: true }));
    aborted.catch(() => undefined);
    const lost = (): never => { throw new StoreFetchError(ac.signal.aborted ? "timeout" : "unreachable"); };
    let first: string | undefined;
    /** A redirect's next URL, or the body. */
    const take = async (res: Response, h: string, hop: number, cur: string): Promise<string | StoreFetchResult> => {
      if (res.status >= 300 && res.status < 400 && res.status !== 304) {
        void res.body?.cancel().catch(() => undefined);
        const loc = res.headers.get("location");
        if (!loc) throw new StoreFetchError("bad_status", h);
        if (hop >= STORE_FETCH_LIMITS.redirects) throw new StoreFetchError("too_many_redirects", h);
        try { return new URL(loc, cur).href; } catch { throw new StoreFetchError("store_host_refused"); }
      }
      if (res.status !== 200) { void res.body?.cancel().catch(() => undefined); throw new StoreFetchError("bad_status", h); }
      const len = Number(res.headers.get("content-length") ?? "0");
      if (len > maxBytes) { void res.body?.cancel().catch(() => undefined); throw new StoreFetchError("too_big", h); }
      const chunks: Buffer[] = [];
      let n = 0;
      if (res.body) {
        const reader = res.body.getReader();
        try {
          for (;;) {
            const r = await Promise.race([reader.read(), aborted]);
            if (r.done) break;
            n += r.value.byteLength;
            if (n > maxBytes) { void reader.cancel().catch(() => undefined); throw new StoreFetchError("too_big", h); }
            chunks.push(Buffer.from(r.value));
          }
        } catch (e) {
          if (e instanceof StoreFetchError) throw e;
          void reader.cancel().catch(() => undefined);
          return lost();
        }
      }
      return { bytes: new Uint8Array(Buffer.concat(chunks)), host: first!, status: res.status, ms: now() - t0 };
    };
    try {
      let next = url;
      for (let hop = 0; ; hop++) {
        const h = storeUrlHost(next, o.loopback);
        if (!h || !allowed.has(h)) throw new StoreFetchError("store_host_refused", h);
        first ??= h;
        const u = new URL(next);
        const test = o.loopback && h === "localhost";
        let ip = "127.0.0.1";
        if (!test) {
          let ips: string[];
          try { ips = await Promise.race([o.resolve(h), aborted]); } catch { return lost(); }
          if (ips.length === 0) lost();
          const own = o.own ?? ownAddresses();
          if (ips.some((a) => refusedAddress(a, false, own) !== undefined)) throw new StoreFetchError("private_address", h);
          ip = ips[0]!;
        }
        let res: Response;
        try {
          res = await Promise.race([send({ ip, port: test ? Number(u.port || 443) : 443, https: true, host: h }, u, { method: "GET", headers: { accept: "*/*" }, signal: ac.signal }, test ? undefined : o.tls), aborted]);
        } catch { return lost(); }
        const r = await take(res, h, hop, next);
        if (typeof r === "string") { next = r; continue; }
        return r;
      }
    } finally { clearTimeout(timer); }
  };
}
