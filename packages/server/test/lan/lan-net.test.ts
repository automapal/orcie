// D136 slice 1: the LAN listener's address rules. Author: automapal-backend-dev-2.
import { describe, expect, it } from "vitest";
import { parsePeerAddress } from "@orcie/contract";
import { defaultPeerHost, tailnetAddress, diffBinds, hostAllowed, ownAddresses, selectBinds, sourceAllowed, unwrap, type Ifaces, type LanBind } from "../../src/domain/lan-net.js";

const v4 = (address: string, netmask = "255.255.255.0", internal = false) => ({ address, netmask, family: "IPv4", internal });
const v6 = (address: string, netmask = "ffff:ffff:ffff:ffff::", internal = false) => ({ address, netmask, family: "IPv6", internal });
const MACHINE: Ifaces = {
  lo0: [v4("127.0.0.1", "255.0.0.0", true), v6("::1", "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff", true)],
  en0: [v4("192.168.1.20"), v6("fd12:3456:789a::20"), v6("fe80::1"), v4("203.0.113.9", "255.255.255.0")],
  docker0: [v4("172.17.0.1", "255.255.0.0")],
  "br-1a2b": [v4("172.18.0.1", "255.255.0.0")],
  utun3: [v4("10.8.0.2")],
  tailscale0: [v4("100.64.1.1")],
  col0: [v4("192.168.5.1")],
};

describe("D136 which addresses are bound", () => {
  it("only the physical private ones; never a public, loopback, bridge, VPN or agent network", () => {
    const r = selectBinds(MACHINE);
    expect(r.binds.map((b) => b.address)).toEqual(["192.168.1.20", "fd12:3456:789a::20"]);
    const why = (a: string) => r.skipped.find((s) => s.address === a)?.why;
    expect(why("203.0.113.9")).toBe("not_private");
    expect(why("127.0.0.1")).toBe("internal");
    expect(why("fe80::1")).toBe("link_local_v6");
    expect(why("172.17.0.1")).toBe("virtual_interface");
    expect(why("10.8.0.2")).toBe("virtual_interface");
    expect(why("100.64.1.1")).toBe("virtual_interface");
  });
  it("the agent networks win over the private list, even on a physical-looking interface", () => {
    const r = selectBinds({ en1: [v4("192.168.5.7"), v4("192.168.106.4"), v4("172.17.0.9", "255.255.0.0")], en2: [v4("10.20.0.3")] });
    expect(r.binds.map((b) => b.address)).toEqual(["10.20.0.3"]);
    expect(r.skipped.map((s) => s.why)).toEqual(["agent_network", "agent_network", "agent_network"]);
    expect(selectBinds({ en2: [v4("10.20.0.3")] }, ["10.20.0.0/16"]).binds).toEqual([]); // a user-defined bridge from the engine
  });
  it("a public address is never returned, whatever the interface is called", () => {
    for (const a of ["8.8.8.8", "100.64.0.1", "172.32.0.1", "192.169.0.1", "11.0.0.1"]) expect(selectBinds({ en0: [v4(a)] }).binds).toEqual([]);
    for (const a of ["10.0.0.1", "172.16.0.1", "172.31.255.1", "192.168.0.1", "169.254.3.4"]) expect(selectBinds({ en0: [v4(a)] }).binds.map((b) => b.address)).toEqual([a]);
    expect(selectBinds({ en0: [v6("2001:db8::1")] }).binds).toEqual([]);
  });
  it("#187: a point-to-point address (v4 /32, v6 /128, a cloud VM) gets no bind and says why; a /24 is unchanged", () => {
    const p2p = selectBinds({ ens4: [v4("10.128.0.5", "255.255.255.255"), v6("fd20::5", "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff")] });
    expect(p2p.binds).toEqual([]);
    expect(p2p.skipped.map((x) => x.why)).toEqual(["point_to_point", "point_to_point"]);
    expect(selectBinds({ ens4: [v4("10.128.0.5")] }).binds).toEqual([{ address: "10.128.0.5", family: 4, iface: "ens4", prefix: 24 }]);
  });
  it("the prefix comes from the netmask", () => {
    expect(selectBinds({ en0: [v4("10.1.2.3", "255.255.240.0")] }).binds[0]!.prefix).toBe(20);
    expect(selectBinds({ en0: [v6("fd00::5", "ffff:ffff:ffff:ffff::")] }).binds[0]!.prefix).toBe(64);
  });
  it("a changed interface list adds and removes binds", () => {
    const a = selectBinds({ en0: [v4("192.168.1.20")] }).binds, b = selectBinds({ en0: [v4("192.168.1.31")] }).binds;
    expect(diffBinds(a, b)).toEqual({ add: b, remove: a });
    expect(diffBinds(a, a)).toEqual({ add: [], remove: [] });
  });
});

describe("D136 who may connect", () => {
  const bind: LanBind = { address: "192.168.1.20", family: 4, iface: "en0", prefix: 24 };
  const own = ownAddresses(MACHINE);
  const ok = (r: string | undefined) => sourceAllowed(r, bind, own);
  it("an on-link private source is served", () => { expect(ok("192.168.1.55")).toEqual({ ok: true }); expect(ok("::ffff:192.168.1.55")).toEqual({ ok: true }); });
  it("a public source, another subnet, a router port-forward address are refused", () => {
    expect(ok("203.0.113.50")).toMatchObject({ ok: false, why: "not_private" });
    expect(ok("192.168.2.9")).toMatchObject({ ok: false, why: "not_on_link" });
    expect(ok("10.0.0.5")).toMatchObject({ ok: false, why: "not_on_link" });
    expect(ok("::ffff:203.0.113.50")).toMatchObject({ ok: false, why: "not_private" });
  });
  it("agent networks are refused as a source, including a wrapped form", () => {
    for (const a of ["172.17.0.2", "::ffff:172.17.0.2", "192.168.5.9", "192.168.106.2"]) expect(ok(a)).toMatchObject({ ok: false, why: "agent_network" });
    // even when the machine's own LAN is inside an agent network: the deny list wins
    expect(sourceAllowed("192.168.5.9", { address: "192.168.5.1", family: 4, iface: "en0", prefix: 24 }, own)).toMatchObject({ ok: false, why: "agent_network" });
  });
  it("loopback and the machine's own addresses are refused: what a NATed VM or container looks like", () => {
    expect(ok("127.0.0.1")).toMatchObject({ ok: false, why: "loopback" });
    expect(ok("::ffff:127.0.0.1")).toMatchObject({ ok: false, why: "loopback" });
    expect(ok("::1")).toMatchObject({ ok: false, why: "loopback" });
    expect(ok("192.168.1.20")).toMatchObject({ ok: false, why: "own_address" });
    expect(ok("::ffff:192.168.1.20")).toMatchObject({ ok: false, why: "own_address" });
  });
  it("garbage and a missing address are refused", () => { expect(ok(undefined)).toMatchObject({ ok: false }); expect(ok("not-an-ip")).toMatchObject({ ok: false }); });
  it("an IPv6 ULA source is served only on a v6 bind of the same prefix", () => {
    const b6: LanBind = { address: "fd12:3456:789a::20", family: 6, iface: "en0", prefix: 64 };
    expect(sourceAllowed("fd12:3456:789a::77", b6, own)).toEqual({ ok: true });
    expect(sourceAllowed("fd99::1", b6, own)).toMatchObject({ ok: false, why: "not_on_link" });
    expect(sourceAllowed("192.168.1.55", b6, own)).toMatchObject({ ok: false, why: "not_on_link" });
  });
  it("unwrap handles the mapped form and a zone", () => { expect(unwrap("::ffff:10.0.0.1")).toBe("10.0.0.1"); expect(unwrap("fe80::1%en0")).toBe("fe80::1"); expect(unwrap("10.0.0.1")).toBe("10.0.0.1"); });
});

describe("D136 the Host header", () => {
  const binds: LanBind[] = [{ address: "192.168.1.20", family: 4, iface: "en0", prefix: 24 }, { address: "fd12:3456:789a::20", family: 6, iface: "en0", prefix: 64 }];
  const h = (x: string | string[] | undefined, names: string[] = []) => hostAllowed(x, binds, 7787, names);
  it("the bound IP or the configured name, with the port the connection came in on", () => {
    expect(h("192.168.1.20:7787")).toBe(true);
    expect(h("[fd12:3456:789a::20]:7787")).toBe(true);
    expect(h("my-mac.local:7787", ["My-Mac.local"])).toBe(true);
  });
  it("anything else is refused: other IPs, localhost, wrong port, no port, two Hosts, a name not configured, junk", () => {
    for (const x of ["192.168.1.21:7787", "localhost:7787", "127.0.0.1:7787", "192.168.1.20:7788", "192.168.1.20", "my-mac.local:7787", "evil.example:7787", "192.168.1.20:7787, evil.example", "192.168.1.20:7787/x", "", undefined]) expect(h(x)).toBe(false);
    expect(h(["192.168.1.20:7787", "192.168.1.20:7787"])).toBe(false);
  });
});

describe("C2 peer listener default host", () => {
  it("is loopback without `lan on`, the LAN IPv4 address with it, and an explicit ORCIE_PEER_HOST always wins", () => {
    expect(defaultPeerHost({}, MACHINE)).toBe("127.0.0.1");
    expect(defaultPeerHost({ ORCIE_LAN_PORT: "7794" }, MACHINE)).toBe("192.168.1.20");
    expect(defaultPeerHost({ ORCIE_LAN_PORT: "7794", ORCIE_PEER_HOST: "127.0.0.1" }, MACHINE)).toBe("127.0.0.1");
    expect(defaultPeerHost({ ORCIE_LAN_PORT: "7794", ORCIE_PEER_HOST: "10.8.0.2" }, MACHINE)).toBe("10.8.0.2");
  });
  it("falls back to loopback when no LAN interface qualifies, or the port is not a number", () => {
    expect(defaultPeerHost({ ORCIE_LAN_PORT: "7794" }, { lo0: MACHINE["lo0"], gce: [v4("10.128.0.2", "255.255.255.255")] })).toBe("127.0.0.1");
    expect(defaultPeerHost({ ORCIE_LAN_PORT: "x" }, MACHINE)).toBe("127.0.0.1");
    expect(defaultPeerHost({ ORCIE_LAN_PORT: "" }, MACHINE)).toBe("127.0.0.1");
  });
});

// #2456/#2457: a machine whose only reachable network is Tailscale. [automapal-orcie-be-3]
describe("C2 peer listener default host: Tailscale fallback", () => {
  const TAIL_ONLY: Ifaces = { lo0: MACHINE["lo0"], gce: [v4("10.128.0.2", "255.255.255.255")], tailscale0: [v4("100.101.7.3", "255.255.255.255"), v6("fd7a:115c:a1e0::3", "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff")] };
  it("uses the 100.64/10 address when no private LAN IPv4 qualifies, and a pairing code accepts it", () => {
    const h = defaultPeerHost({ ORCIE_LAN_PORT: "7794" }, TAIL_ONLY);
    expect(h).toBe("100.101.7.3");
    expect(parsePeerAddress(`${h}:7792`)).toEqual({ host: h, port: 7792 });
    expect(tailnetAddress({ utun4: [v4("100.127.255.254", "255.255.255.255")] })).toBe("100.127.255.254");
  });
  it("keeps the private LAN address first, and never takes 100.x outside /10, an internal one, or without `lan on`", () => {
    expect(defaultPeerHost({ ORCIE_LAN_PORT: "7794" }, MACHINE)).toBe("192.168.1.20"); // MACHINE has tailscale0 100.64.1.1 too
    expect(defaultPeerHost({}, TAIL_ONLY)).toBe("127.0.0.1");
    expect(defaultPeerHost({ ORCIE_LAN_PORT: "7794", ORCIE_PEER_HOST: "127.0.0.1" }, TAIL_ONLY)).toBe("127.0.0.1");
    expect(defaultPeerHost({ ORCIE_LAN_PORT: "7794" }, { tailscale0: [v4("100.128.0.1"), v4("100.63.255.255"), v4("100.64.0.9", "255.192.0.0", true)] })).toBe("127.0.0.1");
  });
});

// #223: the automatic peer address is the LAN or Tailscale one, never loopback or a Docker bridge, whatever order the OS lists
// the interfaces in (Linux lists lo and docker0 before eth0). [automapal-orcie-be]
describe("C2 peer listener default host: never loopback or docker0", () => {
  const on = { ORCIE_LAN_PORT: "7794" };
  const LO: Ifaces[string] = [v4("127.0.0.1", "255.0.0.0", true), v4("127.0.0.53", "255.0.0.0"), v6("::1", "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff", true)];
  const DOCKER: Ifaces = { docker0: [v4("172.17.0.1", "255.255.0.0")], "br-9f3c": [v4("172.18.0.1", "255.255.0.0")], veth12ab: [v4("169.254.3.4", "255.255.0.0")] };
  it("picks the LAN address when lo and docker0 come first", () => {
    for (const lan of ["eth0", "enp3s0", "wlan0", "wlp2s0"]) {
      const ifaces: Ifaces = { lo: LO, ...DOCKER, [lan]: [v4("192.168.1.30")], tailscale0: [v4("100.101.7.3", "255.255.255.255")] };
      expect(defaultPeerHost(on, ifaces)).toBe("192.168.1.30");
    }
  });
  it("picks the Tailscale address on a machine whose only other network is Docker", () => {
    expect(defaultPeerHost(on, { lo: LO, ...DOCKER, tailscale0: [v4("100.101.7.3", "255.255.255.255")] })).toBe("100.101.7.3");
  });
  it("with only loopback and Docker, binds loopback, never a docker0 or bridge address", () => {
    const h = defaultPeerHost(on, { lo: LO, ...DOCKER });
    expect(h).toBe("127.0.0.1");
    expect(["172.17.0.1", "172.18.0.1", "127.0.0.53"]).not.toContain(h);
  });
});
