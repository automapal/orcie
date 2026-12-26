// #558: the local model address rules. Author: automapal-orcie-be.
import { describe, expect, it } from "vitest";
import { canonicalIp, checkLocalAddress, isForbiddenIp, isLoopbackIp, isPrivateIp } from "../../src/adapters/local-address.js";
import { refusedAddress } from "../../src/adapters/mcp-egress.js";

const dns = (m: Record<string, string[]>) => async (h: string) => { const r = m[h]; if (!r) throw new Error("ENOTFOUND"); return r; };
const ok = async (u: string, m: Record<string, string[]> = {}) => (await checkLocalAddress(u, dns(m))).ok;

describe("local model address rules", () => {
  it("allows plain http to loopback, private and .local addresses", async () => {
    for (const u of ["http://127.0.0.1:11434", "http://10.1.2.3:8000/", "http://172.16.0.9", "http://172.31.255.1", "http://192.168.1.5:8000", "http://[::1]:8000", "http://100.64.0.2", "http://[fd12::1]"]) expect(await ok(u), u).toBe(true);
    expect(await ok("http://spark.local:8000", { "spark.local": ["192.168.1.9"] })).toBe(true);
    expect(await ok("http://lab", { lab: ["10.0.0.4"] })).toBe(true);
  });
  it("refuses plain http to a public address, and a name that resolves to one", async () => {
    expect(await ok("http://8.8.8.8")).toBe(false);
    expect(await ok("http://172.32.0.1")).toBe(false);
    expect(await ok("http://llm.example.com", { "llm.example.com": ["93.184.216.34"] })).toBe(false);
  });
  it("allows https anywhere that is not link-local", async () => {
    expect(await ok("https://llm.example.com/v1", { "llm.example.com": ["93.184.216.34"] })).toBe(true);
  });
  it("never allows link-local, metadata, unspecified or multicast addresses, even over https", async () => {
    for (const u of ["https://169.254.169.254", "http://169.254.1.1", "https://[fd00:ec2::254]", "https://[fe80::1]", "https://0.0.0.0", "https://224.0.0.1", "https://[::ffff:169.254.169.254]", "https://[::ffff:a9fe:a9fe]"]) expect(await ok(u), u).toBe(false);
  });
  it("refuses a name when any resolved address is forbidden (rebinding), and an unresolvable name", async () => {
    expect(await ok("https://x.example", { "x.example": ["93.184.216.34", "169.254.169.254"] })).toBe(false);
    expect(await ok("https://nope.example")).toBe(false);
  });
  it("pins the call to the one resolved address and normalises the url", async () => {
    const r = await checkLocalAddress("http://spark.local:8000/v1/", dns({ "spark.local": ["192.168.1.9", "192.168.1.10"] }));
    expect(r).toEqual({ ok: true, url: "http://spark.local:8000/v1", host: "spark.local", ip: "192.168.1.9", port: 8000, https: false });
  });
  it("refuses other schemes, credentials in the url, query strings and junk", async () => {
    for (const u of ["ftp://10.0.0.1", "http://user:pw@10.0.0.1", "http://10.0.0.1/?k=1", "http://10.0.0.1/#x", "not a url", ""]) expect(await ok(u), u).toBe(false);
  });
});

describe("embedded and spelled-out IPv6 (#558 security read)", () => {
  const bad = ["::169.254.169.254", "64:ff9b::a9fe:a9fe", "2002:a9fe:a9fe::", "::ffff:0:a9fe:a9fe", "0:0:0:0:0:ffff:a9fe:a9fe", "fd00:0ec2::254", "fd00:ec2:0:0:0:0:0:254", "::ffff:169.254.169.254", "100.100.100.200", "fe80::1", "::"];
  for (const ip of bad) it(`${ip} is forbidden`, () => expect(isForbiddenIp(ip)).toBe(true));
  it("ordinary addresses still pass", () => { for (const ip of ["::1", "fd12::5", "10.0.0.5", "2001:db8::1", "::ffff:10.0.0.5"]) expect(isForbiddenIp(ip)).toBe(false); });
  it("a .local name that resolves to a public address is refused over http", async () => {
    expect((await checkLocalAddress("http://x.local:1", async () => ["8.8.8.8"])).ok).toBe(false);
    expect((await checkLocalAddress("http://x.local:1", async () => ["192.168.1.5"])).ok).toBe(true);
  });
});

// Board 232, IPv6 gaps from the QA of #1385. [automapal-orcie-fe-3]
describe("NAT64 local-use, Teredo and site-local IPv6", () => {
  const bad = ["64:ff9b:1::a9fe:a9fe", "64:ff9b:1:0:0:0:169.254.169.254", "2001:0:4136:e378:8000:63bf:3fff:fdd2", "2001::1", "fec0::1", "feff:ffff::1"];
  for (const ip of bad) it(`${ip} is forbidden`, () => expect(isForbiddenIp(ip)).toBe(true));
  it("64:ff9b:1::/48 carries its IPv4 like 64:ff9b::/96", () => {
    expect(isLoopbackIp("64:ff9b:1::7f00:1")).toBe(true);
    expect(canonicalIp("64:ff9b:1::a00:5")).toBe("10.0.0.5");
  });
  it("a connector refuses them even with private addresses allowed", () => {
    for (const ip of bad) expect(refusedAddress(ip, true, new Set()), ip).toBeDefined();
    expect(refusedAddress("64:ff9b:1::7f00:1", true, new Set()), "loopback").toBeDefined();
  });
  it("neighbouring ranges still pass", () => { for (const ip of ["2001:db8::1", "2001:4860::8888", "fd12::5", "64:ff9b:2::a9fe:a9fe"]) expect(isForbiddenIp(ip), ip).toBe(false); });
});

// Lead #408: RFC 8215 allows the IPv4 at /48 or /56 inside 64:ff9b:1::/48, so the whole prefix is private. [automapal-orcie-fe-3]
describe("all of 64:ff9b:1::/48 is private", () => {
  const inside = ["64:ff9b:1:a9fe:a9:fe00:808:808", "64:ff9b:1:808:8:800:5db8:d822", "64:ff9b:1:ffff:ffff:ffff:808:808"];
  it("a connector refuses them unless private addresses are allowed", () => {
    for (const ip of inside) {
      expect(isPrivateIp(ip), ip).toBe(true);
      expect(refusedAddress(ip, false, new Set()), ip).toBe("a private address");
      expect(refusedAddress(ip, true, new Set()), ip).toBeUndefined();
    }
  });
  it("the lead's /48 example (169.254.169.254 at /48, 0.0.0.0 in the last 32 bits) is refused either way", () => {
    expect(refusedAddress("64:ff9b:1:a9fe:a9:fe00::", true, new Set())).toBeDefined();
  });
  it("an IPv4 in the last 32 bits is still checked first", () => {
    expect(refusedAddress("64:ff9b:1::a9fe:a9fe", true, new Set())).toBeDefined();
    expect(refusedAddress("64:ff9b:1::7f00:1", true, new Set())).toBe("a loopback address");
  });
  it("the well-known 64:ff9b::/96 and neighbours stay public", () => {
    for (const ip of ["64:ff9b::808:808", "64:ff9b:2::808:808"]) expect(isPrivateIp(ip), ip).toBe(false);
  });
});
