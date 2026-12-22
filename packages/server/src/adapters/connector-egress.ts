// #229 slice 2: the connector egress pin. Author: automapal-orcie-be-3.
// A connected agent's adapter reaches one host only: the one recorded when the owner added the connector. https only, the name
// must resolve to public addresses only (no loopback, RFC 1918, CGNAT, ULA, link-local, metadata,
// 198.18.0.0/15 or 192.0.0.0/24), every call resolves again and
// is pinned to the IP it resolved to (no DNS rebinding), and a redirect is an error that is never followed, to any host.
import { isIP } from "node:net";
import { isForbiddenIp, isPrivateIp, isReservedIp } from "./local-address.js";
import { pinnedRequest, type LocalFetchInit, type Resolve } from "./local-fetch.js";

/** What is stored on the connector row at add time (`connectors.host`); the adapter is built from this, never from a later URL. */
export interface ConnectorPin { readonly host: string; readonly port: number; readonly base: string }
export type ConnectorEgressCode = "connector_bad_url" | "connector_private_host" | "connector_wrong_host" | "connector_redirect";
export class ConnectorEgressError extends Error {
  constructor(readonly code: ConnectorEgressCode) { super(code); this.name = "ConnectorEgressError"; }
}
export type PinResult = { ok: true; pin: ConnectorPin } | { ok: false; code: ConnectorEgressCode };

const publicOnly = (ips: readonly string[]): boolean => ips.length > 0 && ips.every((i) => isIP(i) !== 0 && !isForbiddenIp(i) && !isPrivateIp(i) && !isReservedIp(i));

async function resolvePublic(host: string, resolve: Resolve): Promise<string[] | undefined> {
  let ips: string[];
  try { ips = await resolve(host); } catch { return undefined; }
  return publicOnly(ips) ? ips : undefined; // a mixed answer (one public, one private) is a rebinding trick: refused whole
}

/**
 * Checks the endpoint the owner typed and returns the pin to store. Refused: anything but https, credentials, query or fragment in
 * the URL, an IP literal (a connector is a named service with a certificate for its name), and a name that resolves to any
 * non-public address.
 */
export async function pinConnectorEndpoint(endpoint: string, resolve: Resolve): Promise<PinResult> {
  let u: URL;
  try { u = new URL(endpoint); } catch { return { ok: false, code: "connector_bad_url" }; }
  if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash) return { ok: false, code: "connector_bad_url" };
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!host || isIP(host.replace(/^\[|\]$/g, "")) !== 0 || !host.includes(".")) return { ok: false, code: "connector_bad_url" };
  if (!(await resolvePublic(host, resolve))) return { ok: false, code: "connector_private_host" };
  const port = u.port ? Number(u.port) : 443;
  return { ok: true, pin: { host, port, base: `https://${host}${port === 443 ? "" : `:${port}`}${u.pathname.replace(/\/+$/, "")}` } };
}

export type Request = (a: { ip: string; port: number; https: boolean; host: string }, u: URL, init?: LocalFetchInit) => Promise<Response>;

/**
 * The only way a connector adapter makes a call. `url` must be on the pinned host and port over https (otherwise
 * `connector_wrong_host`, nothing sent); the name is resolved again and must still be public (`connector_private_host`); a 3xx
 * answer throws `connector_redirect` and its Location is not followed.
 */
export function createConnectorFetch(pin: ConnectorPin, resolve: Resolve, request: Request = pinnedRequest): (url: string, init?: LocalFetchInit) => Promise<Response> {
  return async (url, init = {}) => {
    let u: URL;
    try { u = new URL(url, `${pin.base}/`); } catch { throw new ConnectorEgressError("connector_bad_url"); }
    const port = u.port ? Number(u.port) : 443;
    if (u.protocol !== "https:" || u.username || u.password || u.hostname.toLowerCase().replace(/\.$/, "") !== pin.host || port !== pin.port) throw new ConnectorEgressError("connector_wrong_host");
    const ips = await resolvePublic(pin.host, resolve);
    if (!ips) throw new ConnectorEgressError("connector_private_host");
    const res = await request({ ip: ips[0]!, port, https: true, host: pin.host }, u, init);
    if (res.status >= 300 && res.status < 400) { await res.body?.cancel(); throw new ConnectorEgressError("connector_redirect"); }
    return res;
  };
}
