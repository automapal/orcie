// #1795 slice (b) [automapal-orcie-be]: core's one GET of a manifest's `jwksUrl` (docs/design/d1662-chat-channels.md §14.2), with
// the plugin-host.md §5 guard: https on 443 only, no userinfo, every resolved address public, pinned to the checked address, no
// redirect followed, 10 s for the whole call, a 64 KB body cap, and no plugin secret or header in the request. It is not a plugin
// `fetch`, so it doesn't count toward the plugin's 60 a minute. A refusal throws `{code}`; the cache audits it as `plugin.keys`.
import { isIP } from "node:net";
import { PLUGIN_CHAT_CHANNEL_LIMITS as L } from "@orcie/contract";
import type { JwksFetch } from "../domain/plugin-jwks.js";
import { httpsHost } from "../domain/vault-egress.js";
import { pinnedRequest, type LocalFetchInit } from "./local-fetch.js";
import { ownAddresses, refusedAddress, type EgressTls, type Resolve } from "./mcp-egress.js";

type PinnedRequest = (a: { ip: string; port: number; https: boolean; host: string }, u: URL, init: LocalFetchInit, tls?: EgressTls) => Promise<Response>;

export interface JwksFetchOptions {
  readonly resolve: Resolve;
  /** The server's own addresses (refused); defaults to the network interfaces. */
  readonly own?: ReadonlySet<string>;
  /** For tests: replaces `pinnedRequest` (connect to `a.ip`, keep the name's Host and TLS name, never follow a redirect). */
  readonly request?: PinnedRequest;
  readonly tls?: EgressTls;
  readonly timeoutMs?: number;
}

export const JWKS_FETCH_TIMEOUT_MS = 10_000;

class JwksFetchError extends Error {
  constructor(readonly code: string) { super(code); }
}

export function createJwksFetch(o: JwksFetchOptions): JwksFetch {
  const send = o.request ?? pinnedRequest;
  return async (url) => {
    const refuse = (code: string): never => { throw new JwksFetchError(code); };
    let u: URL;
    try { u = new URL(url); } catch { return refuse("bad_url"); }
    if (u.protocol !== "https:") refuse("not_https");
    if (u.username !== "" || u.password !== "") refuse("userinfo");
    if (u.port !== "") refuse("bad_port");
    const host = httpsHost(u.href);
    if (!host || isIP(host.replace(/^\[|\]$/g, ""))) return refuse("bad_url");

    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), o.timeoutMs ?? JWKS_FETCH_TIMEOUT_MS);
    const aborted = new Promise<never>((_ok, fail) => ac.signal.addEventListener("abort", () => fail(new Error("aborted")), { once: true }));
    aborted.catch(() => undefined);
    const lost = (): never => refuse(ac.signal.aborted ? "timeout" : "unreachable");
    try {
      let ips: string[];
      try { ips = await Promise.race([o.resolve(host), aborted]); } catch { return lost(); }
      if (ips.length === 0) refuse("unreachable");
      const own = o.own ?? ownAddresses();
      if (ips.some((ip) => refusedAddress(ip, false, own) !== undefined)) refuse("private_address");
      let res: Response;
      try {
        res = await send({ ip: ips[0]!, port: 443, https: true, host }, u, { method: "GET", headers: { accept: "application/json" }, signal: ac.signal }, o.tls);
      } catch { return lost(); }
      if (res.status >= 300 && res.status < 400) { void res.body?.cancel().catch(() => undefined); return refuse("redirect"); }
      const chunks: Buffer[] = [];
      let n = 0;
      if (res.body) {
        const reader = res.body.getReader();
        try {
          for (;;) {
            const r = await Promise.race([reader.read(), aborted]);
            if (r.done) break;
            n += r.value.byteLength;
            if (n > L.jwksBytes) { ac.abort(); void reader.cancel().catch(() => undefined); return refuse("too_large"); }
            chunks.push(Buffer.from(r.value));
          }
        } catch (e) {
          if (e instanceof JwksFetchError) throw e;
          void reader.cancel().catch(() => undefined);
          return lost();
        }
      }
      const cc = res.headers.get("cache-control");
      return { status: res.status, body: Buffer.concat(chunks), ...(cc !== null ? { cacheControl: cc } : {}) };
    } finally { clearTimeout(timer); }
  };
}
