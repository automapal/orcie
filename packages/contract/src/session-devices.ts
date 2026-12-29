// D1660 §4 (#1660 slice 3) [automapal-orcie-be-4]: a person's own signed-in devices, GET /api/me/sessions.
// The address is shown to its owner only. It never goes to plugins, the relay, telemetry or logs, and the
// network label comes from fixed private-range rules here: no geo database and no lookup.

/** "local": this computer; "lan": a private or link-local range; "vpn": the CGNAT range tailnets use. */
export type SessionNetwork = "local" | "lan" | "vpn";

export interface MySession {
  /** The session's public id (never its key). DELETE /api/me/sessions/:id takes it. */
  readonly id: string;
  /** The browser and system, from the user agent at sign-in. */
  readonly device: string;
  /** How it signed in: a built-in source, `<pluginId>--<signinId>`, or `legacy`. */
  readonly source: string;
  /** A plugin source's label; null for built-ins (the web words those). */
  readonly sourceLabel: string | null;
  readonly createdAt: string;
  readonly lastUsedAt: string;
  /** The last address, IPv6 cut to its /64; null when unknown or not shown on this connection. */
  readonly ip: string | null;
  /** Null when the workspace's geo setting is "off" or the address is public. */
  readonly network: SessionNetwork | null;
  /** The session this request came on. */
  readonly current: boolean;
}

export interface MySessions {
  readonly sessions: readonly MySession[];
}

/** Eight 16-bit groups, or undefined when not an IPv6 address. Takes `::`, a zone and an IPv4 tail. */
function ipv6Groups(raw: string): number[] | undefined {
  let s = raw.toLowerCase();
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  if (!s.includes(":")) return undefined;
  let tail: number[] = [];
  const v4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (v4) {
    const o = ipv4Octets(v4[1]!);
    if (!o) return undefined;
    tail = [(o[0]! << 8) | o[1]!, (o[2]! << 8) | o[3]!];
    s = s.slice(0, -v4[1]!.length);
    if (s.endsWith(":") && !s.endsWith("::")) s = s.slice(0, -1);
  }
  const halves = s.split("::");
  if (halves.length > 2) return undefined;
  const part = (p: string) => (p === "" ? [] : p.split(":"));
  const head = part(halves[0]!), rest = halves.length === 2 ? part(halves[1]!) : [];
  const want = 8 - tail.length;
  const fill = halves.length === 2 ? want - head.length - rest.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== want) || (halves.length === 2 && fill < 1)) return undefined;
  const groups: number[] = [];
  for (const g of [...head, ...Array<string>(fill).fill("0"), ...rest]) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return undefined;
    groups.push(parseInt(g, 16));
  }
  return [...groups, ...tail];
}

function ipv4Octets(s: string): number[] | undefined {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return undefined;
  const o = m.slice(1).map(Number);
  return o.every((n) => n <= 255) ? o : undefined;
}

/** An IPv4 address, from a plain one or an IPv4-mapped IPv6 one (`::ffff:a.b.c.d`). */
function asIpv4(raw: string): number[] | undefined {
  const plain = ipv4Octets(raw);
  if (plain) return plain;
  const g = ipv6Groups(raw);
  if (g && g.slice(0, 5).every((n) => n === 0) && g[5] === 0xffff) return [g[6]! >> 8, g[6]! & 255, g[7]! >> 8, g[7]! & 255];
  return undefined;
}

/** What the owner of a session sees: IPv4 whole, IPv6 as its /64, null when unknown. */
export function sessionIpDisplay(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const v4 = asIpv4(raw);
  if (v4) return v4.join(".");
  const g = ipv6Groups(raw);
  if (!g) return null;
  return `${g.slice(0, 4).map((n) => n.toString(16)).join(":")}::/64`;
}

/** The network label of an address under the workspace's geo setting: fixed private-range rules only. */
export function sessionNetwork(raw: string | undefined | null, geo: "off" | "local"): SessionNetwork | null {
  if (geo !== "local" || !raw) return null;
  const v4 = asIpv4(raw);
  if (v4) {
    const [a, b] = v4 as [number, number];
    if (a === 127) return "local";
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) return "lan";
    if (a === 100 && b >= 64 && b <= 127) return "vpn";
    return null;
  }
  const g = ipv6Groups(raw);
  if (!g) return null;
  if (g.slice(0, 7).every((n) => n === 0) && g[7] === 1) return "local";
  if ((g[0]! & 0xfe00) === 0xfc00 || (g[0]! & 0xffc0) === 0xfe80) return "lan";
  return null;
}
