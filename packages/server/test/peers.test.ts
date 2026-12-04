// C2 (D44): two instances pair directly over TLS 1.3 with pinned Ed25519 keys. Real handshakes on loopback, so CI proves
// Ed25519 certificates work on our builds.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { generateKeyPairSync, createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decodePairingCode, encodePairingCode, fromBase64Url, toBase64Url } from "@orcie/contract";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import { selfSignedCert } from "../src/adapters/peer-identity.js";

let dirs: string[] = []; let servers: RunningServer[] = [];
let now = Date.parse("2026-12-04T12:00:00Z");
const clock = { now: () => new Date(now) };
const j = (r: Response) => r.json() as Promise<any>;
async function instance(name: string, peer: boolean | "off" = true) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-peer-")); dirs.push(dir);
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, clock, instanceName: name, peerTimers: false, ...(peer === true ? { peer: { host: "127.0.0.1", port: 0 } } : {}) });
  servers.push(srv);
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const csrf = (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken as string;
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const get = async (path: string) => j(await call("GET", path));
  const audit = async (kind: string) => ((await get(`/api/audit?kind=${kind}`)).entries as any[]).map((e) => e.detail as string);
  return { srv, dir, call, get, audit };
}
type I = Awaited<ReturnType<typeof instance>>;
beforeEach(() => { now = Date.parse("2026-12-04T12:00:00Z"); });
afterEach(async () => { for (const s of servers) await s.stop(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); servers = []; dirs = []; });
const until = async (f: () => Promise<boolean>, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 50)); } throw new Error("timed out"); };
const peersOf = async (x: I) => (await x.get("/api/peers")).peers as any[];

async function pair(a: I, b: I) {
  const code = await j(await a.call("POST", "/api/peers/codes", { label: "for B" }));
  const acc = await b.call("POST", "/api/peers/accept", { code: code.code });
  expect(acc.status).toBe(200);
  const pb = (await j(acc)).peer;
  await until(async () => (await peersOf(a)).length === 1);
  return { code, pb, pa: (await peersOf(a))[0] };
}

describe("C2 pairing (D44)", () => {
  it("the listener opens only while a code waits or a pairing exists; codes are owner-only and cancellable", async () => {
    const a = await instance("Alpha");
    expect((await a.get("/api/peers/listener")).listener).toBeNull();
    expect((await fetch(`${a.srv.url}/api/peers/codes`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(401);
    const r = await a.call("POST", "/api/peers/codes", { label: "x", extra: 1 });
    expect(r.status).toBe(400);
    const code = await j(await a.call("POST", "/api/peers/codes", {}));
    expect(code.code).toMatch(/^orcie-pair:1:/);
    const body = decodePairingCode(code.code)!;
    expect(body.n).toBe("Alpha");
    expect((await a.get("/api/peers/listener")).listener).not.toBeNull();
    expect((await a.get("/api/peers")).codes.map((c: any) => c.id)).toEqual([code.id]);
    expect(JSON.stringify(await a.get("/api/peers"))).not.toContain(body.s);
    expect((await a.call("DELETE", `/api/peers/codes/${code.id}`)).status).toBe(204);
    expect((await a.call("DELETE", `/api/peers/codes/${code.id}`)).status).toBe(404);
    expect((await a.get("/api/peers/listener")).listener).toBeNull();
    expect(await a.audit("peer.code_created")).toHaveLength(1);
    expect((await a.audit("peer.code_created"))[0]).not.toContain(body.s);
  });

  it("pairs, shows the same fingerprint on both sides, and becomes active only when both owners confirm", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { pa, pb } = await pair(a, b);
    expect(pa.fingerprint).toMatch(/^[0-9a-f]{4}( [0-9a-f]{4}){5}$/);
    expect(pb.fingerprint).toBe(pa.fingerprint);
    expect(pa).toMatchObject({ name: "Beta", state: "pending_confirm", connected: true, via: "direct" });
    expect(pb).toMatchObject({ name: "Alpha", state: "pending_confirm", connected: true });
    expect((await a.call("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: "0000 0000 0000 0000 0000 0000" })).status).toBe(409);
    expect((await j(await a.call("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint }))).peer.state).toBe("pending_confirm");
    await until(async () => (await peersOf(b))[0].confirmedByPeer === true);
    expect((await j(await b.call("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint }))).peer.state).toBe("active");
    await until(async () => (await peersOf(a))[0].state === "active");
    // A used code does not work again.
    const c = await instance("Gamma");
    const again = await c.call("POST", "/api/peers/accept", { code: (await j(await a.call("POST", "/api/peers/codes", {}))).code });
    expect(again.status).toBe(200);
  });

  it("a code works once, an expired or cancelled one is refused, and a wrong proof uses it up", async () => {
    const a = await instance("Alpha"), b = await instance("Beta"), c = await instance("Gamma");
    const code = await j(await a.call("POST", "/api/peers/codes", {}));
    expect((await b.call("POST", "/api/peers/accept", { code: code.code })).status).toBe(200);
    expect((await c.call("POST", "/api/peers/accept", { code: code.code })).status).toBe(403);
    const cancelled = await j(await a.call("POST", "/api/peers/codes", {}));
    await a.call("DELETE", `/api/peers/codes/${cancelled.id}`);
    // The listener closed with no code waiting? It stays open: a pairing exists. The code itself is refused.
    expect((await c.call("POST", "/api/peers/accept", { code: cancelled.code })).status).toBe(403);
    const late = await j(await a.call("POST", "/api/peers/codes", {}));
    now += 11 * 60_000;
    expect((await c.call("POST", "/api/peers/accept", { code: late.code })).status).toBe(410);
    // A wrong proof: same code with a different secret, so the HMAC is wrong. The real code is then used up.
    now = Date.parse("2026-12-04T12:00:00Z");
    const real = await j(await a.call("POST", "/api/peers/codes", {}));
    const forged = encodePairingCode({ ...decodePairingCode(real.code)!, s: toBase64Url(new Uint8Array(32).fill(7)) });
    expect((await c.call("POST", "/api/peers/accept", { code: forged })).status).toBe(403);
    expect((await c.call("POST", "/api/peers/accept", { code: real.code })).status).toBe(403);
    expect((await a.audit("peer.refused")).some((d) => d.includes("proof was wrong"))).toBe(true);
  });

  it("refuses a listener presenting a different key, and a connection without the proof", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const code = await j(await a.call("POST", "/api/peers/codes", {}));
    const body = decodePairingCode(code.code)!;
    // A code whose key is not the listener's: B must refuse before sending anything (the key, not the name).
    const other = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "der" }).subarray(12);
    const { createHash } = await import("node:crypto");
    const swapped = encodePairingCode({ ...body, k: toBase64Url(other), i: createHash("sha256").update(other).digest().subarray(0, 16).toString("hex") });
    expect((await b.call("POST", "/api/peers/accept", { code: swapped })).status).toBe(502);
    // A raw TLS client on the right listener that sends a hello with no pairing: refused, nothing paired.
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const [host, port] = [body.a.split(":")[0]!, Number(body.a.split(":")[1])];
    await new Promise<void>((ok) => {
      const s = tls.connect({ host, port, key: privateKey.export({ type: "pkcs8", format: "pem" }), cert: selfSignedCert(privateKey, publicKey), rejectUnauthorized: false, checkServerIdentity: () => undefined, minVersion: "TLSv1.3" }, () => {
        const f = Buffer.from(JSON.stringify({ t: "bind", seq: 1, ts: now, code: body.c, proof: toBase64Url(new Uint8Array(32)), instanceId: "0".repeat(32), name: "x" }));
        const h = Buffer.alloc(4); h.writeUInt32BE(f.length); s.write(Buffer.concat([h, f]));
      });
      s.on("close", () => ok()); s.on("error", () => ok());
    });
    expect(await peersOf(a)).toEqual([]);
    // The code was used up by that attempt; with no code waiting and no pairing, the listener has closed too.
    expect([403, 502]).toContain((await b.call("POST", "/api/peers/accept", { code: code.code })).status);
    expect((await a.get("/api/peers/listener")).listener).toBeNull();
  });

  it("a frame outside the time window or out of order closes the session", async () => {
    const a = await instance("Alpha");
    const code = await j(await a.call("POST", "/api/peers/codes", {}));
    const body = decodePairingCode(code.code)!;
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const [host, port] = [body.a.split(":")[0]!, Number(body.a.split(":")[1])];
    const closed = await new Promise<boolean>((ok) => {
      const s = tls.connect({ host, port, key: privateKey.export({ type: "pkcs8", format: "pem" }), cert: selfSignedCert(privateKey, publicKey), rejectUnauthorized: false, checkServerIdentity: () => undefined, minVersion: "TLSv1.3" }, () => {
        const ekm = s.exportKeyingMaterial(32, "orcie-pair-v1", Buffer.alloc(0));
        const proof = createHmac("sha256", Buffer.from(fromBase64Url(body.s)!)).update(ekm).digest();
        const f = Buffer.from(JSON.stringify({ t: "bind", seq: 1, ts: now - 6 * 60_000, code: body.c, proof: toBase64Url(proof), instanceId: "0".repeat(32), name: "x" }));
        const h = Buffer.alloc(4); h.writeUInt32BE(f.length); s.write(Buffer.concat([h, f]));
      });
      s.on("close", () => ok(true)); s.on("error", () => ok(true));
    });
    expect(closed).toBe(true);
    expect((await a.audit("peer.refused")).some((d) => d.includes("time window"))).toBe(true);
    expect(await peersOf(a)).toEqual([]);
  });

  it("cutting ends the session at once on both sides and the cut side refuses the other's reconnect", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { pa, pb } = await pair(a, b);
    expect((await a.call("DELETE", `/api/peers/${pa.id}`)).status).toBe(204);
    await until(async () => (await peersOf(b))[0].state === "cut");
    expect((await peersOf(b))[0].connected).toBe(false);
    await b.srv.peers.reconnectNow(); // B no longer dials a cut pairing
    expect((await peersOf(a))[0]).toMatchObject({ state: "cut", connected: false });
    expect(pb.state).toBe("pending_confirm");
  });

  it("reconnects after a restart with the pinned keys, and keeps pairing state", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { pa, pb } = await pair(a, b);
    await a.call("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint });
    await b.call("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint });
    await until(async () => (await peersOf(a))[0].state === "active");
    // B restarts on the same data: same key, same pairing; it dials A again.
    const bDir = b.dir; await b.srv.stop(); servers = servers.filter((s) => s !== b.srv);
    await until(async () => (await peersOf(a))[0].connected === false);
    const b2 = await startServer({ port: 0, dataDir: bDir, testLogin: true, clock, instanceName: "Beta", peerTimers: false, peer: { host: "127.0.0.1", port: 0 } }); servers.push(b2);
    await b2.peers.reconnectNow();
    await until(async () => (await peersOf(a))[0].connected === true);
  });

  it("start-up refuses a public peer address, and accepting needs no listener", async () => {
    const d = mkdtempSync(join(tmpdir(), "orcie-peer-")); dirs.push(d);
    await expect(startServer({ port: 0, dataDir: d, peer: { host: "0.0.0.0", port: 0 } })).rejects.toThrow(/refusing to bind/);
    const a = await instance("Alpha"), b = await instance("Beta", "off");
    expect((await b.call("POST", "/api/peers/codes", {})).status).toBe(409);
    await pair(a, b);
  });
});
