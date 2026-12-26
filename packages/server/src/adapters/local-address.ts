// #558 local model provider: the address rules for an owner's own LLM server. Author: automapal-orcie-be.
// https anywhere; plain http only to private, loopback or .local addresses; link-local and metadata addresses never.
// The name is resolved once and the call is pinned to that IP, so DNS rebinding cannot move it.
import { isIP } from "node:net";

export type LocalAddress = { ok: true; url: string; host: string; ip: string; port: number; https: boolean } | { ok: false; code: "local_bad_url" };
const BAD = { ok: false, code: "local_bad_url" } as const;

const v4 = (ip: string): number[] | undefined => { const p = ip.split(".").map(Number); return p.length === 4 && p.every((n) => Number.isInteger(n) && n >= 0 && n < 256) ? p : undefined; };
/** An IPv6 address as eight 16-bit groups (any spelling: ::, embedded dotted v4, leading zeros), or undefined if it is not one. */
function groups(ip: string): number[] | undefined {
  if (!isIP(ip) || ip.includes(".") && !ip.includes(":")) return undefined;
  let s = ip.toLowerCase().replace(/%.*$/, "");
  const d = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (d) { const q = v4(d[2]!); if (!q) return undefined; s = `${d[1]}${((q[0]! << 8) | q[1]!).toString(16)}:${((q[2]! << 8) | q[3]!).toString(16)}`; }
  const [head, tail, extra] = s.split("::");
  if (extra !== undefined) return undefined;
  const h = head ? head.split(":") : [], t = tail ? tail.split(":") : [];
  const fill = s.includes("::") ? 8 - h.length - t.length : 0;
  if (fill < 0 || (!s.includes("::") && h.length !== 8)) return undefined;
  const g = [...h, ...Array(fill).fill("0"), ...t].map((x) => parseInt(x, 16));
  return g.length === 8 && g.every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffff) ? g : undefined;
}
/** The IPv4 an IPv6 address carries (mapped, compatible, translated, NAT64 incl. local-use 64:ff9b:1::/48, 6to4), if it carries one. */
function embedded(g: number[]): string | undefined {
  const q = (x: number, y: number) => `${x >> 8}.${x & 255}.${y >> 8}.${y & 255}`;
  const z = (n: number) => g.slice(0, n).every((x) => x === 0);
  if (z(5) && g[5] === 0xffff) return q(g[6]!, g[7]!); // ::ffff:a.b.c.d
  if (z(4) && g[4] === 0xffff && g[5] === 0) return q(g[6]!, g[7]!); // ::ffff:0:a.b.c.d (translated)
  if (z(6) && (g[6]! !== 0 || g[7]! > 1)) return q(g[6]!, g[7]!); // ::a.b.c.d (compatible)
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return q(g[6]!, g[7]!); // NAT64
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return q(g[6]!, g[7]!); // NAT64 local-use 64:ff9b:1::/48 (RFC 8215) [automapal-orcie-fe-3]
  if (g[0] === 0x2002) return q(g[1]!, g[2]!); // 6to4
  return undefined;
}
/**
 * The IPv4 an ISATAP interface id carries (RFC 5214: <any /64>:0:5efe:a.b.c.d or :200:5efe:a.b.c.d, u/g bits allowed), if any.
 * Kept out of embedded(): the /64 is a real prefix, so the address is not that IPv4 for private/loopback/compare. [automapal-orcie-be-3]
 */
function isatap(g: number[]): string | undefined {
  return (g[4]! & ~0x0300) === 0 && g[5] === 0x5efe ? `${g[6]! >> 8}.${g[6]! & 255}.${g[7]! >> 8}.${g[7]! & 255}` : undefined;
}
/**
 * Never reachable: link-local (incl. cloud metadata 169.254.169.254, fd00:ec2::254), unspecified, multicast, Alibaba metadata,
 * Teredo 2001::/32 (tunnels to an address we cannot check) and deprecated site-local fec0::/10. [automapal-orcie-fe-3]
 * Also any ISATAP address whose embedded IPv4 is forbidden. [automapal-orcie-be-3]
 */
export function isForbiddenIp(ip: string): boolean {
  const a = v4(ip);
  if (a) return a[0] === 169 && a[1] === 254 || a[0] === 0 || a[0]! >= 224 || ip === "100.100.100.200";
  const g = groups(ip);
  if (!g) return true; // not an address we can read: never allowed
  const e = embedded(g); if (e && isForbiddenIp(e)) return true;
  const i = isatap(g); if (i && isForbiddenIp(i)) return true;
  return g.every((x) => x === 0) || (g[0]! & 0xffc0) === 0xfe80 || (g[0]! & 0xff00) === 0xff00 || (g[0] === 0xfd00 && g[1] === 0x0ec2)
    || (g[0] === 0x2001 && g[1] === 0) || (g[0]! & 0xffc0) === 0xfec0
    // All of NAT64 local-use 64:ff9b:1::/48: an operator may embed the IPv4 at /48 or /56 (RFC 6052), not only in the last
    // 32 bits, so 64:ff9b:1:a9fe:a9:fe00:808:808 can be 169.254.169.254. We cannot know the prefix length. [automapal-orcie-fe-3]
    || (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1);
}
/** Loopback or private (RFC 1918, CGNAT, ULA): where plain http is allowed. */
export function isPrivateIp(ip: string): boolean {
  const a = v4(ip);
  if (a) return a[0] === 127 || a[0] === 10 || a[0] === 172 && a[1]! >= 16 && a[1]! <= 31 || a[0] === 192 && a[1] === 168 || a[0] === 100 && a[1]! >= 64 && a[1]! <= 127;
  const g = groups(ip); if (!g) return false;
  const e = embedded(g); if (e) return isPrivateIp(e);
  return g.slice(0, 7).every((x) => x === 0) && g[7] === 1 || (g[0]! & 0xfe00) === 0xfc00;
}

/**
 * Special-purpose ranges that are neither private nor public (#229, [automapal-orcie-be-3]): 198.18.0.0/15 (benchmarking, often
 * routed to internal test nets) and 192.0.0.0/24 (IETF protocol assignments). A connector must never reach them; local endpoints
 * do not use this check.
 */
export function isReservedIp(ip: string): boolean {
  const a = v4(ip);
  if (a) return a[0] === 198 && (a[1] === 18 || a[1] === 19) || a[0] === 192 && a[1] === 0 && a[2] === 0;
  const g = groups(ip); if (!g) return false;
  const e = embedded(g); return e ? isReservedIp(e) : false;
}

/** Loopback: 127/8 and ::1, also inside a mapped, compatible or NAT64 (incl. 64:ff9b:1::/48) IPv6 form. [automapal-orcie-be-2] */
export function isLoopbackIp(ip: string): boolean {
  const a = v4(ip);
  if (a) return a[0] === 127;
  const g = groups(ip); if (!g) return false;
  const e = embedded(g); if (e) return isLoopbackIp(e);
  return g.slice(0, 7).every((x) => x === 0) && g[7] === 1;
}
/** One spelling per address (an IPv6 form carrying an IPv4 is that IPv4), to compare addresses; undefined if it is not one. */
export function canonicalIp(ip: string): string | undefined {
  if (v4(ip)) return v4(ip)!.join(".");
  const g = groups(ip); if (!g) return undefined;
  return embedded(g) ?? g.map((x) => x.toString(16)).join(":");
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
  if (!https && !ips.every(isPrivateIp)) return BAD;
  const port = u.port ? Number(u.port) : https ? 443 : 80;
  return { ok: true, url: `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, "")}`, host, ip, port, https };
}
