import { generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hashedAsset, ifaceBytes, MB, TrafficCap } from "../src/cap.js";
import { createLookups } from "../src/lookup.js";
import { lookupMessage, rawOf } from "../src/proof.js";

const dirs: string[] = [];
const file = () => { const d = mkdtempSync(join(tmpdir(), "cap-")); dirs.push(d); return join(d, "cap.json"); };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const dev = (rx: number, tx: number) => `Inter-|   Receive |  Transmit\n face |bytes packets errs drop fifo frame compressed multicast|bytes packets errs drop fifo colls carrier compressed\n    lo: 999 1 0 0 0 0 0 0 999 1 0 0 0 0 0 0\n  ens4: ${rx} 1 0 0 0 0 0 0 ${tx} 1 0 0 0 0 0 0\n`;

describe("C1 traffic cap", () => {
  it("reads /proc/net/dev without loopback", () => {
    expect(ifaceBytes(dev(100, 50))).toBe(150);
    expect(ifaceBytes("garbage")).toBeUndefined();
  });
  it("counts the interface across a reboot (a lower counter starts again from zero) and keeps it on disk", () => {
    const f = file();
    let raw = dev(1000, 0);
    const now = () => new Date("2026-12-10T00:00:00Z");
    let cap = new TrafficCap({ file: f, now, readIface: () => raw });
    cap.sampleIface(); // first sample: baseline only
    raw = dev(5000, 0); cap.sampleIface();
    expect(cap.used()).toBe(4000);
    cap.save();
    // reboot: the counter is back near zero
    raw = dev(300, 0);
    cap = new TrafficCap({ file: f, now, readIface: () => raw });
    cap.sampleIface();
    expect(cap.used()).toBe(4300);
  });
  it("the higher of the relay's own count and the interface's; the global cap and a name's third both shut a name", () => {
    const cap = new TrafficCap({ file: file(), cfg: { globalBytes: 900, perNameBytes: 300, unauthNameBytes: 50, unauthPerMinute: 30, unauthResponseBytes: 10 }, readIface: () => undefined });
    cap.add("ann", 299, true);
    expect(cap.open("ann")).toBe(true);
    cap.add("ann", 1, true);
    expect([cap.open("ann"), cap.open("bob")]).toEqual([false, true]);
    cap.add("bob", 300, true); cap.add("cy", 300, true);
    expect(cap.open("dan")).toBe(false); // 900 used in all
  });
  it("traffic without a session: a 50-per-name budget, counted apart", () => {
    const cap = new TrafficCap({ file: file(), cfg: { globalBytes: 900, perNameBytes: 300, unauthNameBytes: 50, unauthPerMinute: 30, unauthResponseBytes: 10 }, readIface: () => undefined });
    cap.add("ann", 100, true);
    expect(cap.openUnauth("ann")).toBe(true);
    cap.add("ann", 50, false);
    expect([cap.openUnauth("ann"), cap.open("ann")]).toEqual([false, true]);
  });
  it("30 requests a minute per IP, a sliding minute", () => {
    let t = Date.parse("2026-12-10T00:00:00Z");
    const cap = new TrafficCap({ file: file(), now: () => new Date(t), readIface: () => undefined });
    for (let i = 0; i < 30; i++) expect(cap.allowUnauthRequest("1.2.3.4")).toBe(true);
    expect(cap.allowUnauthRequest("1.2.3.4")).toBe(false);
    expect(cap.allowUnauthRequest("5.6.7.8")).toBe(true);
    t += 60_001;
    expect(cap.allowUnauthRequest("1.2.3.4")).toBe(true);
  });
  it("page loads are counted apart from the API: 120 a minute by default, and neither uses up the other", () => {
    const cap = new TrafficCap({ file: file(), readIface: () => undefined });
    for (let i = 0; i < 120; i++) expect(cap.allowUnauthRequest("1.2.3.4", "page")).toBe(true);
    expect(cap.allowUnauthRequest("1.2.3.4", "page")).toBe(false);
    for (let i = 0; i < 30; i++) expect(cap.allowUnauthRequest("1.2.3.4")).toBe(true);
    expect(cap.allowUnauthRequest("1.2.3.4", "api")).toBe(false);
  });
  it("warns once at 80%, for the name and for the whole cap; resets on the 1st (UTC)", () => {
    let t = new Date("2026-12-31T23:59:00Z");
    const warned: [string, number][] = [];
    const cap = new TrafficCap({ file: file(), now: () => t, readIface: () => undefined, cfg: { globalBytes: 1000, perNameBytes: 500, unauthNameBytes: 50, unauthPerMinute: 30, unauthResponseBytes: 10 }, warn: (s, p) => warned.push([s, p]) });
    cap.add("ann", 399, true); expect(warned).toEqual([]);
    cap.add("ann", 1, true); expect(warned).toEqual([["ann", 80]]);
    cap.add("ann", 10, true); expect(warned).toHaveLength(1);
    cap.add("bob", 400, true); expect(warned).toEqual([["ann", 80], ["global", 81], ["bob", 80]]);
    t = new Date("2027-01-01T00:00:00Z");
    expect([cap.used(), cap.usedBy("ann"), cap.open("ann"), cap.view("ann").month]).toEqual([0, 0, true, "2027-01"]);
  });
  it("hashed assets are Vite's content-hashed build files only", () => {
    expect(hashedAsset("/assets/index-AbCdEf12.js")).toBe(true);
    expect(hashedAsset("/assets/index-AbCdEf12.css?v=1")).toBe(true);
    for (const p of ["/assets/index.js", "/api/files/x-AbCdEf12.png", "/assets/../api/x-AbCdEf12.js", "/assets/a/b-AbCdEf12.js"]) expect(hashedAsset(p)).toBe(false);
  });
  it("the defaults are the lead's numbers", async () => {
    const { DEFAULT_CAP } = await import("../src/cap.js");
    expect(DEFAULT_CAP).toEqual({ globalBytes: 900 * MB, perNameBytes: 300 * MB, unauthNameBytes: 50 * MB, unauthPerMinute: 30, unauthResponseBytes: 256 * 1024 });
  });
});

describe("C1 owner lookup", () => {
  const relay = generateKeyPairSync("ed25519");
  const inst = generateKeyPairSync("ed25519");
  const ok = (body: object, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const rec = { name: "ann", instance_id: "inst_1", public_key: rawOf(inst.publicKey), revoked: false };

  it("signs `orcie-c1-lookup\\n{name}\\n{iat}` with the relay's key, and caches an answer for 60 s", async () => {
    let t = 1_800_000_000_000; const seen: { url: string; h: Headers }[] = [];
    const l = createLookups({ cloud: "https://orcie.automapal.com/", key: relay.privateKey, nowMs: () => t, fetch: (async (url: string, init: RequestInit) => { seen.push({ url, h: new Headers(init.headers) }); return ok(rec); }) as unknown as typeof fetch });
    const a = await l.get("ann");
    expect(a.kind).toBe("ok");
    expect(seen[0]!.url).toBe("https://orcie.automapal.com/api/v1/names/ann");
    const iat = Number(seen[0]!.h.get("orcie-relay-iat"));
    expect(iat).toBe(1_800_000_000);
    expect(verify(null, lookupMessage("ann", iat), relay.publicKey, Buffer.from(seen[0]!.h.get("orcie-relay-signature")!, "base64url"))).toBe(true);
    t += 59_000; await l.get("ann"); expect(seen).toHaveLength(1);
    t += 2_000; await l.get("ann"); expect(seen).toHaveLength(2);
  });
  it("404 is unknown; revoked is unknown; an error, a bad body or no answer is unreachable and never cached", async () => {
    const answers: (() => Response)[] = [() => ok({}, 404), () => ok({ ...rec, revoked: true }), () => ok({}, 500), () => ok({ ...rec, name: "bob" }), () => { throw new TypeError("fetch failed"); }, () => ok(rec)];
    const l = createLookups({ cloud: "https://c", key: relay.privateKey, ttlMs: 0, fetch: (async () => answers.shift()!()) as unknown as typeof fetch });
    const kinds = [];
    for (let i = 0; i < 6; i++) kinds.push((await l.get("ann")).kind);
    expect(kinds).toEqual(["unknown", "unknown", "unreachable", "unreachable", "unreachable", "ok"]);
    const u = createLookups({ cloud: "https://c", key: relay.privateKey, fetch: (async () => { throw new TypeError("x"); }) as unknown as typeof fetch });
    let n = 0;
    const counted = createLookups({ cloud: "https://c", key: relay.privateKey, fetch: (async () => { n++; return ok({}, 503); }) as unknown as typeof fetch });
    await counted.get("ann"); await counted.get("ann");
    expect(n).toBe(2);
    expect((await u.get("ann")).kind).toBe("unreachable");
  });
  it("401 relay_auth is unreachable (never unknown), logged at most once a minute", async () => {
    let t = 1_800_000_000_000; const lines: Record<string, unknown>[] = [];
    const l = createLookups({ cloud: "https://c", key: relay.privateKey, nowMs: () => t, log: (x) => lines.push(x), fetch: (async () => ok({ error: "relay_auth" }, 401)) as unknown as typeof fetch });
    expect((await l.get("ann")).kind).toBe("unreachable");
    expect((await l.get("bob")).kind).toBe("unreachable");
    expect(lines).toEqual([expect.objectContaining({ ev: "relay_auth" })]);
    t += 60_000; await l.get("ann");
    expect(lines).toHaveLength(2);
  });
  it("the cache is capped (least recently used out first) and keeps not-found answers too", async () => {
    let n = 0;
    const l = createLookups({ cloud: "https://c", key: relay.privateKey, maxEntries: 3, fetch: (async (url: string) => { n++; return url.endsWith("/nobody") ? ok({}, 404) : ok({ ...rec, name: url.split("/").pop() }); }) as unknown as typeof fetch });
    await l.get("nobody");
    expect(l.cached("nobody")).toBe(true);
    await l.get("ann"); await l.get("bob");
    await l.get("nobody"); // used again: now the most recent
    await l.get("cat");    // over the cap: "ann" (least recently used) goes
    expect([l.cached("nobody"), l.cached("ann"), l.cached("bob"), l.cached("cat")]).toEqual([true, false, true, true]);
    expect(n).toBe(4);
  });
  it("new names per visitor address: a few a minute, each address on its own", () => {
    let t = 1_800_000_000_000;
    const l = createLookups({ cloud: "https://c", key: relay.privateKey, nowMs: () => t, newPerMinute: 2 });
    expect([l.allowNew("1.1.1.1"), l.allowNew("1.1.1.1"), l.allowNew("1.1.1.1"), l.allowNew("2.2.2.2")]).toEqual([true, true, false, true]);
    t += 60_001;
    expect(l.allowNew("1.1.1.1")).toBe(true);
  });
});
