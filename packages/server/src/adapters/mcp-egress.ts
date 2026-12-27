// #1364 slice 3: the private-address guard for MCP connectors the owner adds by URL in Orcie (docs/design/agent-skills-mcp.md
// §10.1). The host is resolved before each call; every address it resolves to must pass, and the call connects to the checked
// address (no second lookup, so a name can't move between the check and the connection). Config-sourced connectors don't use
// this. Author: [automapal-orcie-be-2].
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { McpError, type Fetch } from "../domain/mcp-connectors.js";
import { canonicalIp, isForbiddenIp, isLoopbackIp, isPrivateIp, isReservedIp } from "./local-address.js";
import { pinnedRequest } from "./local-fetch.js";

export type Resolve = (host: string) => Promise<string[]>;
export type EgressTls = { readonly ca?: string; readonly rejectUnauthorized?: boolean };

/** The Orcie host's own addresses, in canonical spelling. */
export function ownAddresses(): Set<string> {
  const out = new Set<string>();
  for (const list of Object.values(networkInterfaces())) for (const a of list ?? []) { const c = canonicalIp(a.address); if (c) out.add(c); }
  return out;
}

/**
 * Why an address is refused, or undefined when it may be called. Never: unspecified, "this network", loopback, link-local
 * (cloud metadata), multicast, broadcast, the special-purpose ranges and the host's own addresses. Private (RFC 1918, CGNAT,
 * ULA) only with `allowPrivate`.
 */
export function refusedAddress(ip: string, allowPrivate: boolean, own: ReadonlySet<string> = ownAddresses()): string | undefined {
  if (!isIP(ip) || isForbiddenIp(ip) || isReservedIp(ip)) return "a link-local, metadata, multicast or reserved address";
  if (isLoopbackIp(ip)) return "a loopback address";
  const c = canonicalIp(ip);
  if (c && own.has(c)) return "an address of this computer";
  if (isPrivateIp(ip) && !allowPrivate) return "a private address";
  return undefined;
}

/** Resolves `u`'s host once and checks every answer. The checked address to connect to, or McpError `private_address` / `unreachable`. */
export async function checkMcpAddress(u: URL, resolve: Resolve, allowPrivate: boolean, own?: ReadonlySet<string>): Promise<string> {
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  let ips: string[];
  if (isIP(host)) ips = [host];
  else { try { ips = await resolve(host); } catch { throw new McpError("the connector's name does not resolve", "unreachable"); } }
  if (ips.length === 0) throw new McpError("the connector's name does not resolve", "unreachable");
  const mine = own ?? ownAddresses();
  for (const ip of ips) { // every answer must pass: a mixed answer is a rebinding trick
    const why = refusedAddress(ip, allowPrivate, mine);
    if (why) throw new McpError(`the connector's address is ${why}, which a connector added in Orcie may not reach`, "private_address");
  }
  return ips[0]!;
}

/** A Fetch that connects to exactly `ip` for `origin` only (TLS name and Host header kept); a redirect comes back as is, never followed. */
export function pinnedMcpFetch(ip: string, origin: string, tls?: EgressTls): Fetch {
  return async (url, init) => {
    const u = new URL(url);
    if (u.origin !== origin) throw new McpError("the connector asked for another server", "unreachable");
    const host = u.hostname.replace(/^\[|\]$/g, "");
    return pinnedRequest({ ip, port: u.port ? Number(u.port) : 443, https: true, host }, u,
      { method: init.method, headers: init.headers, ...(init.body !== undefined ? { body: init.body } : {}), ...(init.signal ? { signal: init.signal } : {}) }, tls);
  };
}
