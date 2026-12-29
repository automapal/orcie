// D1660 §4 (#1660 slice 3) [automapal-orcie-be-4]: the device list's address display and its local-only network label.
import { describe, expect, it } from "vitest";
import { sessionIpDisplay, sessionNetwork } from "../src/index.js";

describe("D1660 session address display", () => {
  it("shows IPv4 whole and unwraps IPv4-mapped IPv6", () => {
    expect(sessionIpDisplay("203.0.113.7")).toBe("203.0.113.7");
    expect(sessionIpDisplay("::ffff:192.168.1.20")).toBe("192.168.1.20");
    expect(sessionIpDisplay("::FFFF:c0a8:0114")).toBe("192.168.1.20");
  });
  it("cuts IPv6 to its /64", () => {
    expect(sessionIpDisplay("2001:db8:85a3:42::8a2e:370:7334")).toBe("2001:db8:85a3:42::/64");
    expect(sessionIpDisplay("2001:DB8::1")).toBe("2001:db8:0:0::/64");
    expect(sessionIpDisplay("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
    expect(sessionIpDisplay("::1")).toBe("0:0:0:0::/64");
    expect(sessionIpDisplay("64:ff9b::192.0.2.33")).toBe("64:ff9b:0:0::/64");
  });
  it("is null for unknown or malformed input", () => {
    for (const s of [undefined, null, "", "unknown", "1.2.3.256", "1:2:3", "1::2::3", "g::1", "1:2:3:4:5:6:7:8:9"]) expect(sessionIpDisplay(s)).toBeNull();
  });
});

describe("D1660 session network label", () => {
  it("is null whenever geo is off", () => {
    for (const s of ["127.0.0.1", "10.1.2.3", "100.64.0.1", "::1"]) expect(sessionNetwork(s, "off")).toBeNull();
  });
  it("labels loopback, private and CGNAT ranges, and nothing else", () => {
    const cases: [string, string | null][] = [
      ["127.0.0.1", "local"], ["127.8.9.10", "local"], ["::1", "local"], ["::ffff:127.0.0.1", "local"],
      ["10.0.0.5", "lan"], ["172.16.0.1", "lan"], ["172.31.255.255", "lan"], ["192.168.1.1", "lan"], ["169.254.3.4", "lan"], ["fd12:3456::1", "lan"], ["fe80::1%en0", "lan"], ["::ffff:10.1.1.1", "lan"],
      ["100.64.0.1", "vpn"], ["100.127.255.254", "vpn"],
      ["172.15.0.1", null], ["172.32.0.1", null], ["100.63.0.1", null], ["100.128.0.1", null], ["203.0.113.9", null], ["2001:db8::1", null], ["unknown", null], ["", null],
    ];
    for (const [ip, want] of cases) expect([ip, sessionNetwork(ip, "local")]).toEqual([ip, want]);
  });
});
