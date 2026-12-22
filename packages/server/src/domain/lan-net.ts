// D136 slice 1: which addresses the LAN listener binds, and which sources and Host headers it serves. Pure: the machine's interface
// list, the agent networks and the connection's addresses come in as arguments, so every rule is tested with fake ones.
// Author: automapal-backend-dev-2.
import { BlockList, isIPv4, isIPv6 } from "node:net";

/** One address of `os.networkInterfaces()`. */
export interface IfaceAddr { readonly address: string; readonly netmask: string; readonly family: string | number; readonly internal: boolean; readonly cidr?: string | null; readonly scopeid?: number }
export type Ifaces = Readonly<Record<string, ReadonlyArray<IfaceAddr> | undefined>>;
export interface LanBind { readonly address: string; readonly family: 4 | 6; readonly iface: string; readonly prefix: number }
export type SkipWhy = "internal" | "virtual_interface" | "not_private" | "link_local_v6" | "agent_network" | "bad_address" | "point_to_point";
/** #187 re-walk: why there is no home-network link on a cloud VM (every private interface is a /32 or /128). */
export const NO_LAN_INTERFACE = "Home-network access needs a LAN interface: this machine's network is point-to-point (a cloud VM), so no device can reach it on a home network.";
export interface LanSkip { readonly iface: string; readonly address: string; readonly why: SkipWhy }

/** Private IPv4 (RFC 1918 and 169.254/16) and IPv6 ULA fc00::/7. IPv6 link-local needs a zone a browser can't send, so it is out. */
const PRIVATE = (() => { const b = new BlockList(); for (const [n, p] of [["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16], ["169.254.0.0", 16]] as const) b.addSubnet(n, p, "ipv4"); b.addSubnet("fc00::", 7, "ipv6"); return b; })();
const LOOPBACK = (() => { const b = new BlockList(); b.addSubnet("127.0.0.0", 8, "ipv4"); b.addAddress("::1", "ipv6"); b.addSubnet("0.0.0.0", 8, "ipv4"); b.addAddress("::", "ipv6"); return b; })();

/** The networks Orcie's own agents live in (D121, Docker's default bridge, Colima and Lima): never bound, never a source. A user-defined
 *  bridge Orcie created is added by the caller from the engine. */
export const AGENT_NETWORKS: readonly string[] = ["172.17.0.0/16", "192.168.5.0/24", "192.168.106.0/24"];
/** Interface names that are virtual or belong to a VM or VPN: skipped whatever address they carry. */
const VIRTUAL = /^(lo\d*|docker\d*|br-.*|bridge\d*|veth.*|utun\d*|tun\d*|tap\d*|tailscale\d*|vmnet\d*|vboxnet\d*|virbr\d*|lima.*|col.*|wsl.*|vEthernet.*|zt.*|wg\d*|ppp\d*|awdl\d*|llw\d*|anpi\d*|ap\d*|gif\d*|stf\d*)$/i;

/** `::ffff:a.b.c.d` becomes `a.b.c.d`, and a `%zone` is dropped. Anything that isn't an address comes back unchanged. */
export function unwrap(addr: string): string {
  const a = addr.replace(/%.*$/, "");
  const m = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(a);
  return m ? m[1]! : a;
}
const familyOf = (a: string): 4 | 6 | undefined => isIPv4(a) ? 4 : isIPv6(a) ? 6 : undefined;
const listOf = (nets: readonly string[]): BlockList => {
  const b = new BlockList();
  for (const n of nets) { const [ip, p] = n.split("/"); const f = familyOf(ip ?? ""); if (f && p !== undefined && /^\d{1,3}$/.test(p)) b.addSubnet(ip!, Number(p), f === 4 ? "ipv4" : "ipv6"); }
  return b;
};
const maskPrefix = (netmask: string): number => {
  if (isIPv4(netmask)) return netmask.split(".").reduce((n, o) => n + (Number(o) >>> 0).toString(2).replace(/0/g, "").length, 0);
  return netmask.split(":").reduce((n, g) => n + (parseInt(g || "0", 16) >>> 0).toString(2).replace(/0/g, "").length, 0);
};
const inNet = (addr: string, ip: string, prefix: number): boolean => { const f = familyOf(ip)!; const b = new BlockList(); b.addSubnet(ip, prefix, f === 4 ? "ipv4" : "ipv6"); return familyOf(addr) === f && b.check(addr, f === 4 ? "ipv4" : "ipv6"); };
const checkIn = (b: BlockList, a: string): boolean => { const f = familyOf(a); return f !== undefined && b.check(a, f === 4 ? "ipv4" : "ipv6"); };

/** The addresses to bind: private, on a physical-looking interface, outside every agent network. Public addresses are never returned. */
export function selectBinds(ifaces: Ifaces, extraDeny: readonly string[] = []): { binds: LanBind[]; skipped: LanSkip[] } {
  const deny = listOf([...AGENT_NETWORKS, ...extraDeny]);
  const binds: LanBind[] = [], skipped: LanSkip[] = [];
  for (const [name, list] of Object.entries(ifaces)) for (const x of list ?? []) {
    const skip = (why: SkipWhy) => skipped.push({ iface: name, address: x.address, why });
    const addr = unwrap(x.address), f = familyOf(addr);
    if (!f) { skip("bad_address"); continue; }
    if (x.internal || checkIn(LOOPBACK, addr)) { skip("internal"); continue; }
    if (VIRTUAL.test(name)) { skip("virtual_interface"); continue; }
    if (f === 6 && /^fe[89ab]/i.test(addr)) { skip("link_local_v6"); continue; }
    if (!checkIn(PRIVATE, addr)) { skip("not_private"); continue; }
    if (checkIn(deny, addr)) { skip("agent_network"); continue; }
    // #187 re-walk: a /32 (or /128) is a point-to-point interface (GCP and most cloud VMs), not a home network: nothing is on its
    // link, so `sourceAllowed` would refuse every visitor as not_on_link. Bind nothing there rather than print a link that can't open.
    const prefix = maskPrefix(x.netmask);
    if (prefix === (f === 4 ? 32 : 128)) { skip("point_to_point"); continue; }
    binds.push({ address: addr, family: f, iface: name, prefix });
  }
  return { binds, skipped };
}

export type SourceRefusal = "bad_address" | "loopback" | "own_address" | "not_private" | "agent_network" | "not_on_link";
/**
 * Whether a connection that arrived on `bind` may be served. The source must be private, outside the agent networks, not loopback and
 * not one of this machine's own addresses (a NATed VM reaches the host's LAN IP with the host's own address as source), and on-link:
 * in the same subnet as the address it connected to, so a routed source (a port forward, another network) is refused.
 */
export function sourceAllowed(remote: string | undefined, bind: LanBind, own: ReadonlySet<string>, extraDeny: readonly string[] = []): { ok: true } | { ok: false; why: SourceRefusal } {
  const a = unwrap(remote ?? ""), f = familyOf(a);
  if (!f) return { ok: false, why: "bad_address" };
  if (checkIn(LOOPBACK, a)) return { ok: false, why: "loopback" };
  if (own.has(a)) return { ok: false, why: "own_address" };
  if (!checkIn(PRIVATE, a)) return { ok: false, why: "not_private" };
  if (checkIn(listOf([...AGENT_NETWORKS, ...extraDeny]), a)) return { ok: false, why: "agent_network" };
  if (f !== bind.family || !inNet(a, bind.address, bind.prefix)) return { ok: false, why: "not_on_link" };
  return { ok: true };
}

/** The own-address set for `sourceAllowed`: every address of every interface, wrapped forms unwrapped. */
export function ownAddresses(ifaces: Ifaces): Set<string> {
  const s = new Set<string>();
  for (const list of Object.values(ifaces)) for (const x of list ?? []) s.add(unwrap(x.address));
  return s;
}

/**
 * The Host header rule (DNS rebinding): exactly one Host, equal to a bound address (a v6 one in brackets) or a configured name, and the
 * port the connection arrived on. Anything else is 421.
 */
export function hostAllowed(host: string | readonly string[] | undefined, binds: readonly LanBind[], port: number, names: readonly string[] = []): boolean {
  if (typeof host !== "string") return false;
  const m = /^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]{1,253})(?::(\d{1,5}))?$/.exec(host);
  if (!m) return false;
  if (Number(m[2] ?? 80) !== port) return false;
  const h = m[1]!.replace(/^\[|\]$/g, "").toLowerCase();
  if (binds.some((b) => b.address.toLowerCase() === h)) return true;
  return names.some((n) => n.toLowerCase() === h);
}

/** What changed between two bind sets (the 30 s re-read): addresses to start listening on and to stop. */
export function diffBinds(prev: readonly LanBind[], next: readonly LanBind[]): { add: LanBind[]; remove: LanBind[] } {
  const key = (b: LanBind) => `${b.address}/${b.prefix}`;
  const p = new Set(prev.map(key)), n = new Set(next.map(key));
  return { add: next.filter((b) => !p.has(key(b))), remove: prev.filter((b) => !n.has(key(b))) };
}

/** Tailscale's (CGNAT) range: the peer address when a machine has no private LAN IPv4 (#2456/#2457). Pairing codes accept it (allowedPeerHost). */
const TAILNET = (() => { const b = new BlockList(); b.addSubnet("100.64.0.0", 10, "ipv4"); return b; })();
/** The first non-internal 100.64/10 IPv4 on any interface (tailscale0 and utun are virtual for the LAN listener, not for this). */
export function tailnetAddress(ifaces: Ifaces): string | undefined {
  for (const list of Object.values(ifaces)) for (const x of list ?? []) {
    const a = unwrap(x.address);
    if (!x.internal && isIPv4(a) && TAILNET.check(a, "ipv4")) return a;
  }
  return undefined;
}

/** The peer listener's default bind (C2 pairing). An explicit ORCIE_PEER_HOST wins, even "127.0.0.1"; with `orcie lan on` saved (ORCIE_LAN_PORT) and no explicit host, the first private IPv4 LAN address, so a pairing code names an address the other machine can reach; with no private LAN IPv4, a Tailscale 100.64/10 address. Neither: loopback. [automapal-orcie-be-3: Tailscale fallback] */
export function defaultPeerHost(env: Readonly<Record<string, string | undefined>>, ifaces: Ifaces): string {
  const set = env["ORCIE_PEER_HOST"];
  if (set) return set;
  const lanOn = Number.isInteger(Number(env["ORCIE_LAN_PORT"])) && !!env["ORCIE_LAN_PORT"];
  if (!lanOn) return "127.0.0.1";
  return selectBinds(ifaces).binds.find((b) => b.family === 4)?.address ?? tailnetAddress(ifaces) ?? "127.0.0.1";
}
