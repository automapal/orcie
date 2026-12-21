// #558: the local model address rules. Author: automapal-orcie-be.
import { describe, expect, it } from "vitest";
import { checkLocalAddress } from "../src/adapters/local-address.js";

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
