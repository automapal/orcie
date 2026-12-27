// The home-network listener's port: 0 lets the system pick one at the first bind (what tests use, so no probed port is raced for);
// a port already taken leaves the address unbound (bad_address), which is what the probe-then-close race in tests used to hit. [automapal-orcie-be-2]
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createLanManager, type LanManager } from "../../src/adapters/http/lan-manager.js";
import type { Ifaces } from "../../src/domain/lan-net.js";

const IP = "192.168.1.20";
const FAKE: Ifaces = { eth0: [{ address: IP, netmask: "255.255.255.0", family: "IPv4", internal: false, cidr: `${IP}/24` }] };
let m: LanManager | undefined;
afterEach(async () => { await m?.stop(); m = undefined; });

const make = (port: number) => createLanManager({
  ifaces: () => FAKE, port, listenOn: () => "127.0.0.1", sourceCheck: () => ({ ok: true }),
  tag: () => {}, upgrade: (_r, s) => { s.destroy(); },
  handle: (req, res) => { res.end(m!.hostOk(req) ? "ok" : "bad host"); },
});
const get = (port: number, host: string) => new Promise<string>((ok, bad) => {
  const r = request({ host: "127.0.0.1", port, path: "/", setHost: false, headers: { Host: host } }, (res) => { let b = ""; res.setEncoding("utf8"); res.on("data", (d: string) => { b += d; }); res.on("end", () => ok(b)); });
  r.on("error", bad); r.end();
});

describe("LAN listener port", () => {
  it("port 0: the system picks a free port, and the status, the addresses and the Host check all use it", async () => {
    m = make(0);
    await m.start();
    const st = m.status();
    expect(st.port).toBeGreaterThan(0);
    expect(st.addresses).toEqual([`http://${IP}:${st.port}`]);
    expect(await get(st.port, `${IP}:${st.port}`)).toBe("ok");
    expect(await get(st.port, `${IP}:0`)).toBe("bad host");
  });
  it("a port already taken binds nothing and says bad_address", async () => {
    const busy = createServer();
    await new Promise<void>((ok) => busy.listen(0, "127.0.0.1", ok));
    try {
      m = make((busy.address() as AddressInfo).port);
      await m.start();
      expect(m.status().addresses).toEqual([]);
      expect(m.status().skipped).toEqual([{ iface: "eth0", why: "bad_address" }]);
    } finally { await new Promise<void>((ok) => busy.close(() => ok())); }
  });
});
