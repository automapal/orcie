// C2 (D44): the pairing code's format and the fingerprint both owners compare.
import { describe, expect, it } from "vitest";
import { decodePairingCode, encodePairingCode, pairingFingerprint, toBase64Url, type PairingCodeBody } from "../src/peers.js";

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
    expect(bad({ ...body, i: "XYZ" })).toBeUndefined();
    expect(bad({ ...body, n: "" })).toBeUndefined();
    expect(bad({ ...body, e: "soon" })).toBeUndefined();
  });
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
