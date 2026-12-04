// C2 (D44): the pairing code's format and the fingerprint both owners compare.
import { describe, expect, it } from "vitest";
import { allowedPeerHost, decodePairingCode, encodePairingCode, instanceIdFor, pairingFingerprint, parsePeerAddress, toBase64Url, type PairingCodeBody } from "../src/peers.js";

const key = (n: number) => Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + n) & 255);
const body: PairingCodeBody = { v: 1, c: "code_12345678", i: "0123456789abcdef0123456789abcdef", n: "Steve's Mac", k: toBase64Url(key(1)), a: "100.64.0.7:7792", s: toBase64Url(key(9)), e: "2026-12-04T20:00:00.000Z" };

describe("pairing code", () => {
  it("round-trips and stays short enough for a QR code", () => {
    const code = encodePairingCode(body);
    expect(code.startsWith("orcie-pair:1:")).toBe(true);
    expect(code.length).toBeLessThan(400);
    expect(decodePairingCode(`  ${code}\n`)).toEqual(body);
    expect(decodePairingCode(encodePairingCode({ ...body, a: "[fd7a:115c:a1e0::1]:7792" }))?.a).toBe("[fd7a:115c:a1e0::1]:7792");
  });
  it("refuses anything malformed", () => {
    const bad = (b: Record<string, unknown>) => decodePairingCode(encodePairingCode(b as unknown as PairingCodeBody));
    expect(decodePairingCode("hello")).toBeUndefined();
    expect(decodePairingCode("orcie-pair:1:%%%")).toBeUndefined();
    expect(decodePairingCode("orcie-pair:1:" + btoa("[1]"))).toBeUndefined();
    expect(bad({ ...body, v: 2 })).toBeUndefined();
    expect(bad({ ...body, extra: 1 })).toBeUndefined();
    expect(bad({ ...body, k: toBase64Url(key(1).slice(0, 31)) })).toBeUndefined();
    expect(bad({ ...body, s: "" })).toBeUndefined();
    expect(bad({ ...body, a: "example.com:7792" })).toBeUndefined();
    for (const a of ["8.8.8.8:7792", "169.254.169.254:80", "0.0.0.0:7792", "999.1.1.1:7792", "10.0.0.1:0", "10.0.0.1:99999", "[::]:7792", "[2001:db8::1]:7792", "[fe80::1]:7792"]) expect(bad({ ...body, a }), a).toBeUndefined();
    expect(bad({ ...body, i: "XYZ" })).toBeUndefined();
    expect(bad({ ...body, n: "" })).toBeUndefined();
    expect(bad({ ...body, e: "soon" })).toBeUndefined();
  });
});

describe("peer addresses", () => {
  it("allow loopback, private, Tailscale and unique-local IPv6 only, with ports 1 to 65535", () => {
    for (const h of ["127.0.0.1", "10.2.3.4", "172.16.0.1", "192.168.1.9", "100.64.0.1", "100.127.255.254", "::1", "fd7a:115c:a1e0::1", "fc00::5"]) expect(allowedPeerHost(h), h).toBe(true);
    for (const h of ["0.0.0.0", "8.8.8.8", "169.254.169.254", "172.32.0.1", "100.128.0.1", "256.1.1.1", "010.1.1.1", "::", "fe80::1", "2001:db8::1", "localhost"]) expect(allowedPeerHost(h), h).toBe(false);
    expect(parsePeerAddress("100.64.0.7:7792")).toEqual({ host: "100.64.0.7", port: 7792 });
    expect(parsePeerAddress("[fd7a::1]:1")).toEqual({ host: "fd7a::1", port: 1 });
    expect(parsePeerAddress("10.0.0.1:65536")).toBeUndefined();
  });
  it("instanceIdFor is 32 hex", async () => { expect(await instanceIdFor(key(1))).toMatch(/^[0-9a-f]{32}$/); });
});

describe("pairingFingerprint", () => {
  it("is the same on both sides, 96 bits in six groups, and changes if either key does", async () => {
    const f = await pairingFingerprint(key(1), key(2));
    expect(f).toMatch(/^[0-9a-f]{4}( [0-9a-f]{4}){5}$/);
    expect(await pairingFingerprint(key(2), key(1))).toBe(f);
    expect(await pairingFingerprint(key(3), key(2))).not.toBe(f);
    expect(await pairingFingerprint(key(1), key(3))).not.toBe(f);
  });
});
