// #558 local model provider: the address rules for an owner's own LLM server. Author: automapal-orcie-be.
// https anywhere; plain http only to private, loopback or .local addresses; link-local and metadata addresses never.
// The name is resolved once and the call is pinned to that IP, so DNS rebinding cannot move it.
import { isIP } from "node:net";

export type LocalAddress = { ok: true; url: string; host: string; ip: string; port: number; https: boolean } | { ok: false; code: "local_bad_url" };
const BAD = { ok: false, code: "local_bad_url" } as const;

const v4 = (ip: string): number[] | undefined => { const p = ip.split(".").map(Number); return p.length === 4 && p.every((n) => Number.isInteger(n) && n >= 0 && n < 256) ? p : undefined; };
/** The IPv4 inside an IPv4-mapped IPv6 address (::ffff:a.b.c.d or ::ffff:abcd:efgh), if it is one. */
function mapped(ip: string): string | undefined {
  const m = /^::ffff:(.+)$/i.exec(ip); if (!m) return undefined;
  if (v4(m[1]!)) return m[1];
  const h = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(m[1]!); if (!h) return undefined;
  const a = parseInt(h[1]!, 16), b = parseInt(h[2]!, 16);
  return `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
}
/** Never reachable: link-local (incl. cloud metadata 169.254.169.254, fd00:ec2::254), unspecified, multicast. */
export function isForbiddenIp(ip: string): boolean {
  const m = mapped(ip); if (m) return isForbiddenIp(m);
  const a = v4(ip);
  if (a) return a[0] === 169 && a[1] === 254 || a[0] === 0 || a[0]! >= 224;
  const l = ip.toLowerCase();
  return l === "::" || /^fe[89ab]/.test(l) || /^ff/.test(l) || l.startsWith("fd00:ec2:");
}
/** Loopback or private (RFC 1918, CGNAT, ULA): where plain http is allowed. */
export function isPrivateIp(ip: string): boolean {
  const m = mapped(ip); if (m) return isPrivateIp(m);
  const a = v4(ip);
  if (a) return a[0] === 127 || a[0] === 10 || a[0] === 172 && a[1]! >= 16 && a[1]! <= 31 || a[0] === 192 && a[1] === 168 || a[0] === 100 && a[1]! >= 64 && a[1]! <= 127;
  const l = ip.toLowerCase();
  return l === "::1" || /^f[cd]/.test(l);
}

/** Checks the address an owner registered, resolving the host once. `resolve` returns the addresses of a name (injected for tests). */
export async function checkLocalAddress(baseUrl: string, resolve: (host: string) => Promise<string[]>): Promise<LocalAddress> {
  let u: URL;
  try { u = new URL(baseUrl); } catch { return BAD; }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password || u.search || u.hash) return BAD;
  const https = u.protocol === "https:";
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host) return BAD;
  let ips: string[];
  if (isIP(host)) ips = [host];
  else { try { ips = await resolve(host); } catch { return BAD; } }
  if (ips.length === 0 || ips.some((i) => !isIP(i) || isForbiddenIp(i))) return BAD; // every answer must be allowed: a mixed answer is a rebinding trick
  const ip = ips[0]!;
  if (!https && !(host.endsWith(".local") || ips.every(isPrivateIp))) return BAD;
  const port = u.port ? Number(u.port) : https ? 443 : 80;
  return { ok: true, url: `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, "")}`, host, ip, port, https };
}
