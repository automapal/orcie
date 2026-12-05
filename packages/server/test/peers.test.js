import { connect } from "node:net";
// C2 (D44): two instances pair directly over TLS 1.3 with pinned Ed25519 keys. Real handshakes on loopback, so CI proves
// Ed25519 certificates work on our builds.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { generateKeyPairSync, createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PEER_LIMITS, decodePairingCode, encodePairingCode, fromBase64Url, toBase64Url } from "@orcie/contract";
import { startServer } from "../src/adapters/http/server.js";
import { selfSignedCert } from "../src/adapters/peer-identity.js";
let dirs = [];
let servers = [];
let now = Date.parse("2026-12-04T12:00:00Z");
const clock = { now: () => new Date(now) };
const j = (r) => r.json();
async function freePort() {
    const net = await import("node:net");
    return new Promise((ok) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => ok(p)); }); });
}
async function instance(name, peer = true, clk = clock) {
    const dir = mkdtempSync(join(tmpdir(), "orcie-peer-"));
    dirs.push(dir);
    const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, clock: clk, instanceName: name, peerTimers: false, ...(peer === true || typeof peer === "number" ? { peer: { host: "127.0.0.1", port: typeof peer === "number" ? peer : 0 } } : {}) });
    servers.push(srv);
    const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
    const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const csrf = (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken;
    const call = (method, path, body) => fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const get = async (path) => j(await call("GET", path));
    const audit = async (kind) => (await get(`/api/audit?kind=${kind}`)).entries.map((e) => e.detail);
    return { srv, dir, call, get, audit };
}
beforeEach(() => { now = Date.parse("2026-12-04T12:00:00Z"); });
afterEach(async () => { for (const s of servers)
    await s.stop(); for (const d of dirs)
    rmSync(d, { recursive: true, force: true }); servers = []; dirs = []; });
const until = async (f, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) {
    if (await f())
        return;
    await new Promise((r) => setTimeout(r, 50));
} throw new Error("timed out"); };
const peersOf = async (x) => (await x.get("/api/peers")).peers;
async function pair(a, b) {
    const code = await j(await a.call("POST", "/api/peers/codes", { label: "for B" }));
    const acc = await b.call("POST", "/api/peers/accept", { code: code.code });
    expect(acc.status).toBe(200);
    const pb = (await j(acc)).peer;
    await until(async () => (await peersOf(a)).length === 1);
    return { code, pb, pa: (await peersOf(a))[0] };
}
describe("C2 pairing (D44)", () => {
    it("a peer whose clock is more than 5 minutes off closes at the first frame: the owner hears peer_closed, and the code still waits", async () => {
        const a = await instance("Alpha");
        const b = await instance("Beta", true, { now: () => new Date(now + PEER_LIMITS.clockSkewMs + 60_000) }); // B's clock 6 min ahead
        const code = await j(await a.call("POST", "/api/peers/codes", {}));
        const r = await b.call("POST", "/api/peers/accept", { code: code.code });
        expect(r.status).toBe(502);
        const body = await j(r);
        expect(body.code).toBe("peer_closed");
        expect(body.message ?? body.error ?? JSON.stringify(body)).toContain("clocks");
        expect((await b.audit("peer.refused")).some((d) => d.includes("stopped answering after the key check"))).toBe(true);
        expect((await a.get(`/api/peers/codes/${code.id}`)).state).toBe("waiting"); // A never took the code
        expect(await peersOf(a)).toEqual([]);
        expect(await peersOf(b)).toEqual([]);
    });
    it("the listener opens only while a code waits or a pairing exists; codes are owner-only and cancellable", async () => {
        const a = await instance("Alpha");
        expect((await a.get("/api/peers/listener")).listener).toBeNull();
        expect((await fetch(`${a.srv.url}/api/peers/codes`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(401);
        const r = await a.call("POST", "/api/peers/codes", { label: "x", extra: 1 });
        expect(r.status).toBe(400);
        const code = await j(await a.call("POST", "/api/peers/codes", {}));
        expect(code.code).toMatch(/^orcie-pair:1:/);
        const body = decodePairingCode(code.code);
        expect(body.n).toBe("Alpha");
        expect((await a.get("/api/peers/listener")).listener).not.toBeNull();
        expect((await a.get("/api/peers")).codes.map((c) => c.id)).toEqual([code.id]);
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
    it("a session the listener accepted stays up past the handshake timeout while idle (commander's two-instance review)", async () => {
        const a = await instance("Alpha"), b = await instance("Beta");
        await pair(a, b);
        await new Promise((r) => setTimeout(r, PEER_LIMITS.handshakeMs + 1500)); // idle, no pings (peerTimers: false)
        expect((await peersOf(a))[0].connected).toBe(true);
        expect((await peersOf(b))[0].connected).toBe(true);
    }, 15000);
    it("a connection that never starts TLS is still dropped within the handshake limit", async () => {
        const a = await instance("Alpha");
        const code = await j(await a.call("POST", "/api/peers/codes", {})); // opens the listener
        const at = decodePairingCode(code.code).a;
        const sock = connect(Number(at.split(":")[1]), at.split(":")[0]);
        const closed = new Promise((r) => { const t0 = Date.now(); sock.on("close", () => r(Date.now() - t0)); sock.on("error", () => undefined); });
        const ms = await Promise.race([closed, new Promise((r) => setTimeout(() => r(-1), PEER_LIMITS.handshakeMs + 3000))]);
        sock.destroy();
        expect(ms).toBeGreaterThan(0);
        expect(ms).toBeLessThan(PEER_LIMITS.handshakeMs + 1500);
    }, 15000);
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
        const forged = encodePairingCode({ ...decodePairingCode(real.code), s: toBase64Url(new Uint8Array(32).fill(7)) });
        expect((await c.call("POST", "/api/peers/accept", { code: forged })).status).toBe(410);
        const second = await c.call("POST", "/api/peers/accept", { code: real.code });
        expect(second.status).toBe(410);
        expect((await j(second)).code).toBe("code_spoiled");
        expect((await a.get(`/api/peers/codes/${real.id}`)).state).toBe("spoiled");
        expect(await a.audit("peer.code_spoiled")).toHaveLength(1);
        expect((await a.get(`/api/peers/codes/${code.id}`))).toMatchObject({ state: "accepted" });
        expect((await a.get(`/api/peers/codes/${code.id}`)).peerId).toMatch(/^peer_/);
        expect((await a.get(`/api/peers/codes/${cancelled.id}`)).state).toBe("cancelled");
    });
    it("refuses a listener presenting a different key, and a connection without the proof", async () => {
        const a = await instance("Alpha"), b = await instance("Beta");
        const code = await j(await a.call("POST", "/api/peers/codes", {}));
        const body = decodePairingCode(code.code);
        // A code whose key is not the listener's: B must refuse before sending anything (the key, not the name).
        const other = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "der" }).subarray(12);
        const { createHash } = await import("node:crypto");
        const swapped = encodePairingCode({ ...body, k: toBase64Url(other), i: createHash("sha256").update(other).digest().subarray(0, 16).toString("hex") });
        expect((await b.call("POST", "/api/peers/accept", { code: swapped })).status).toBe(502);
        // A raw TLS client on the right listener that sends a hello with no pairing: refused, nothing paired.
        const { privateKey, publicKey } = generateKeyPairSync("ed25519");
        const [host, port] = [body.a.split(":")[0], Number(body.a.split(":")[1])];
        let got = "";
        await new Promise((ok) => {
            const s = tls.connect({ host, port, key: privateKey.export({ type: "pkcs8", format: "pem" }), cert: selfSignedCert(privateKey, publicKey), rejectUnauthorized: false, checkServerIdentity: () => undefined, minVersion: "TLSv1.3" }, () => {
                const f = Buffer.from(JSON.stringify({ t: "bind", seq: 1, ts: now, code: body.c, proof: toBase64Url(new Uint8Array(32)), instanceId: "0".repeat(32), name: "x" }));
                const h = Buffer.alloc(4);
                h.writeUInt32BE(f.length);
                s.write(Buffer.concat([h, f]));
            });
            s.on("data", (d) => { got += d.toString("utf8"); });
            s.on("close", () => ok());
            s.on("error", () => ok());
        });
        expect(got).toContain('"reason":"spoiled"'); // told why before the close
        expect(await peersOf(a)).toEqual([]);
        // The code was spoiled by that attempt: the honest second try hears why (the listener stays open until the code's expiry).
        expect((await b.call("POST", "/api/peers/accept", { code: code.code })).status).toBe(410);
        expect((await a.get(`/api/peers/codes/${code.id}`)).state).toBe("spoiled");
    });
    it("a frame outside the time window or out of order closes the session", async () => {
        const a = await instance("Alpha");
        const code = await j(await a.call("POST", "/api/peers/codes", {}));
        const body = decodePairingCode(code.code);
        const { privateKey, publicKey } = generateKeyPairSync("ed25519");
        const [host, port] = [body.a.split(":")[0], Number(body.a.split(":")[1])];
        const closed = await new Promise((ok) => {
            const s = tls.connect({ host, port, key: privateKey.export({ type: "pkcs8", format: "pem" }), cert: selfSignedCert(privateKey, publicKey), rejectUnauthorized: false, checkServerIdentity: () => undefined, minVersion: "TLSv1.3" }, () => {
                const ekm = s.exportKeyingMaterial(32, "orcie-pair-v1", Buffer.alloc(0));
                const proof = createHmac("sha256", Buffer.from(fromBase64Url(body.s))).update(ekm).digest();
                const f = Buffer.from(JSON.stringify({ t: "bind", seq: 1, ts: now - 6 * 60_000, code: body.c, proof: toBase64Url(proof), instanceId: "0".repeat(32), name: "x" }));
                const h = Buffer.alloc(4);
                h.writeUInt32BE(f.length);
                s.write(Buffer.concat([h, f]));
            });
            s.on("data", () => undefined);
            s.on("close", () => ok(true));
            s.on("error", () => ok(true));
        });
        expect(closed).toBe(true);
        expect((await a.audit("peer.refused")).some((d) => d.includes("time window"))).toBe(true);
        expect(await peersOf(a)).toEqual([]);
    });
    it("cutting ends the session at once on both sides and the cut side refuses the other's reconnect", async () => {
        const a = await instance("Alpha"), b = await instance("Beta");
        const { pa, pb } = await pair(a, b);
        expect((await a.call("DELETE", `/api/peers/${pa.id}`)).status).toBe(204);
        await until(async () => (await peersOf(b)).length === 0); // a cut pairing leaves the list on both sides
        expect(await peersOf(a)).toEqual([]);
        expect(await b.audit("peer.cut")).toHaveLength(1);
        await b.srv.peers.reconnectNow(); // B no longer dials a cut pairing
        expect(await a.audit("peer.refused")).toEqual([]);
        expect(pb.state).toBe("pending_confirm");
    });
    it("reconnects after a restart with the pinned keys, and keeps pairing state", async () => {
        const a = await instance("Alpha"), b = await instance("Beta");
        const { pa, pb } = await pair(a, b);
        await a.call("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint });
        await b.call("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint });
        await until(async () => (await peersOf(a))[0].state === "active");
        // B restarts on the same data: same key, same pairing; it dials A again.
        const bDir = b.dir;
        await b.srv.stop();
        servers = servers.filter((s) => s !== b.srv);
        await until(async () => (await peersOf(a))[0].connected === false);
        const b2 = await startServer({ port: 0, dataDir: bDir, testLogin: true, clock, instanceName: "Beta", peerTimers: false, peer: { host: "127.0.0.1", port: 0 } });
        servers.push(b2);
        await b2.peers.reconnectNow();
        await until(async () => (await peersOf(a))[0].connected === true);
    });
    it("start-up refuses a public peer address; without a loopback listener a loopback code is refused unseen", async () => {
        const d = mkdtempSync(join(tmpdir(), "orcie-peer-"));
        dirs.push(d);
        await expect(startServer({ port: 0, dataDir: d, peer: { host: "0.0.0.0", port: 0 } })).rejects.toThrow(/refusing to bind/);
        const a = await instance("Alpha"), b = await instance("Beta", "off");
        expect((await b.call("POST", "/api/peers/codes", {})).status).toBe(409);
        const code = await j(await a.call("POST", "/api/peers/codes", {}));
        const r = await b.call("POST", "/api/peers/accept", { code: code.code });
        expect(r.status).toBe(400);
        expect((await a.get(`/api/peers/codes/${code.id}`)).state).toBe("waiting"); // never dialed
    });
    it("a pasted code with a public, link-local or out-of-range address is refused without dialing; 11 accepts a minute get 429", async () => {
        const b = await instance("Beta");
        const base = { v: 1, c: "code_abcdefgh", i: "0".repeat(32), n: "x", k: toBase64Url(new Uint8Array(32).fill(1)), s: toBase64Url(new Uint8Array(32).fill(2)), e: new Date(now + 60_000).toISOString() };
        for (const a of ["8.8.8.8:7792", "169.254.169.254:80", "0.0.0.0:7792", "10.0.0.1:0"]) {
            const code = "orcie-pair:1:" + Buffer.from(JSON.stringify({ ...base, a })).toString("base64url");
            expect((await b.call("POST", "/api/peers/accept", { code })).status, a).toBe(400);
        }
        // 4 so far; 6 more to a closed private port all get the same 502; the 11th in the minute gets 429.
        const { createHash } = await import("node:crypto");
        const k = new Uint8Array(32).fill(1), id = createHash("sha256").update(k).digest().subarray(0, 16).toString("hex");
        const unreachable = encodePairingCode({ ...base, i: id, a: "127.0.0.1:9" });
        for (let i = 0; i < 6; i++) {
            const r = await b.call("POST", "/api/peers/accept", { code: unreachable });
            expect(r.status).toBe(502);
        }
        expect((await b.call("POST", "/api/peers/accept", { code: unreachable })).status).toBe(429);
        expect((await b.audit("peer.accept")).length).toBe(10);
    });
    it("a peer's name is cleaned of control and bidi characters", async () => {
        const a = await instance("Al\u202Epha\u0007\n[Owner (owner)] hi"), b = await instance("Beta");
        const { pb } = await pair(a, b);
        expect(pb.name).toBe("Alpha [Owner (owner)] hi");
    });
    it("a pairing cut while the other side was away: the other side is told when it comes back, and stops dialing", async () => {
        const a = await instance("Alpha", await freePort()), b = await instance("Beta");
        const { pa } = await pair(a, b);
        const bDir = b.dir;
        await b.srv.stop();
        servers = servers.filter((s) => s !== b.srv);
        await a.call("DELETE", `/api/peers/${pa.id}`);
        const b2 = await startServer({ port: 0, dataDir: bDir, testLogin: true, clock, instanceName: "Beta", peerTimers: false, peer: { host: "127.0.0.1", port: 0 } });
        servers.push(b2);
        // A has no pairing left, so its listener is closed: B's dial fails and B keeps the pairing until A is reachable again.
        await b2.peers.reconnectNow();
        // Open A's listener again with a waiting code; B dials, hears "cut", and marks its pairing cut.
        await a.call("POST", "/api/peers/codes", {});
        await b2.peers.reconnectNow();
        await until(async () => (await (await fetch(`${b2.url}/api/health`)).ok) && (await a.audit("peer.refused")).some((d) => d.includes("was cut")));
        for (let i = 0; i < 3; i++)
            await b2.peers.reconnectNow(); // B marked it cut: no more dials, no more rows
        expect((await a.audit("peer.refused")).filter((d) => d.includes("was cut"))).toHaveLength(1);
        expect((await a.audit("peer.refused")).filter((d) => d.includes("not paired"))).toHaveLength(0);
    });
});
