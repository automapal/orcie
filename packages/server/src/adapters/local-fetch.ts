// #558 local model provider: one HTTP call to an owner's endpoint, pinned to the IP it resolved to. Author: automapal-orcie-be.
// The address is checked again on every call (resolve once, connect to exactly that IP), redirects are never followed, and the
// answer streams back as a Response. Nothing else in the server reaches a registered endpoint. #229: `pinnedRequest` is shared with
// the connector egress pin (connector-egress.ts) [automapal-orcie-be-3].
import http from "node:http";
import https from "node:https";
import { checkLocalAddress } from "./local-address.js";

export type Resolve = (host: string) => Promise<string[]>;
export interface LocalFetchInit { method?: string; headers?: Record<string, string>; body?: ArrayBuffer | string; signal?: AbortSignal }

/** Throws `local_bad_url` when the address now fails the rules (a name that moved), or the connection error when it can't be reached. */
export function createLocalFetch(resolve: Resolve): (url: string, init?: LocalFetchInit) => Promise<Response> {
  return async (url, init = {}) => {
    const u = new URL(url);
    const a = await checkLocalAddress(`${u.protocol}//${u.host}`, resolve);
    if (!a.ok) throw new Error("local_bad_url");
    return pinnedRequest(a, u, init);
  };
}

/** One request to `u`, connected to exactly `a.ip` (TLS name and Host header kept). Redirects are never followed: a 3xx comes back as is. */
export function pinnedRequest(a: { ip: string; port: number; https: boolean; host: string }, u: URL, init: LocalFetchInit = {}): Promise<Response> {
  const mod = a.https ? https : http;
  const body = init.body === undefined ? undefined : typeof init.body === "string" ? Buffer.from(init.body) : Buffer.from(init.body);
  return new Promise<Response>((ok, fail) => {
    const req = mod.request({
      host: a.ip, port: a.port, path: `${u.pathname}${u.search}`, method: init.method ?? "GET", signal: init.signal,
      headers: { host: u.host, ...(init.headers ?? {}), ...(body ? { "content-length": String(body.length) } : {}) },
      ...(a.https ? { servername: a.host } : {}),
    }, (res) => {
      const h = new Headers();
      for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) h.set(k, Array.isArray(v) ? v.join(", ") : v);
      const status = res.statusCode ?? 502;
      const nullBody = status === 204 || status === 304 || (status >= 100 && status < 200);
      ok(new Response(nullBody ? null : (new ReadableStream({
        start(c) { res.on("data", (d: Buffer) => c.enqueue(new Uint8Array(d))); res.on("end", () => c.close()); res.on("error", (e) => c.error(e)); },
        cancel() { res.destroy(); },
      })), { status, headers: h }));
    });
    req.on("error", fail);
    req.end(body);
  });
}
