// D80, C2 over the relay, end to end on loopback: two real servers, each with its in-process cloud, and one real relay. Alpha
// makes a code that points at its cloud name; Bravo accepts it through the relay; both owners confirm; the pairing is active
// and Bravo redials with its key. The gate in front of the peer code is checked from outside, as anyone could reach it.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHmac, randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { createRelay, rawKey, TrafficCap, type Lookup, type Relay } from "@orcie/relay";
import { decodePairingCode, fromBase64Url, peerPairText, toBase64Url, PEER_RELAY_PATH } from "@orcie/contract";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import { openSqliteAudit } from "../src/adapters/sqlite-audit.js";
import { base32Decode, codeAt } from "../src/domain/totp.js";

const DOMAIN = "user.orcie.automapal.com";
interface Node { dir: string; srv: RunningServer; cookie: string; csrf: string }
let nodes: Node[] = [], relay: Relay | undefined, relayPort = 0;
afterEach(async () => {
  for (const n of nodes) { await n.srv.stop(); rmSync(n.dir, { recursive: true, force: true }); }
  nodes = []; relay?.close(); relay = undefined;
});
const until = async (f: () => Promise<boolean> | boolean, ms = 10_000) => { const t = Date.now(); while (!(await f())) { if (Date.now() - t > ms) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 25)); } };

async function startRelay() {
  const lookups = { get: async (name: string): Promise<Lookup> => {
    for (const n of nodes) {
      const r = n.srv.testCloudNames?.lookup(name);
      const key = r ? rawKey(r.publicKey) : undefined;
      if (r && key && !r.revoked) return { kind: "ok", rec: { name, instanceId: r.instanceId, publicKey: key, revoked: false } };
    }
    return { kind: "unknown" };
  }, forget: () => undefined, cached: () => true, allowNew: () => true };
  relay = createRelay({ tunnelHost: "relay.orcie.automapal.com", lookups, cap: new TrafficCap({ file: join(mkdtempSync(join(tmpdir(), "d80-cap-")), "cap.json"), readIface: () => undefined }), domain: DOMAIN, log: () => undefined, recheckMs: 100 });
  relayPort = await new Promise<number>((r) => (relay!.server as Server).listen(0, "127.0.0.1", () => r((relay!.server.address() as { port: number }).port)));
}
/** A server registered with its cloud, its owner past two-step, its name claimed and the tunnel up. */
async function node(name: string): Promise<Node> {
  const dir = mkdtempSync(join(tmpdir(), `orcie-d80-${name}-`));
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, peerTimers: false, relay: { url: `http://127.0.0.1:${relayPort}`, tunnelHost: "relay.orcie.automapal.com" } });
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const l = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "owner" }) });
  let cookie = (l.headers.get("set-cookie") ?? "").split(";")[0]!;
  let csrf = ((await (await fetch(`${srv.url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string }).csrfToken;
  const e = await (await fetch(`${srv.url}/api/2fa/enroll`, { method: "POST", headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, body: "{}" })).json() as { secret: string };
  const conf = await fetch(`${srv.url}/api/2fa/confirm`, { method: "POST", headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, body: JSON.stringify({ code: codeAt(base32Decode(e.secret), Math.floor(Date.now() / 30_000)) }) });
  expect(conf.status).toBe(200);
  cookie = (conf.headers.get("set-cookie") ?? "").split(";")[0] ?? cookie;
  csrf = ((await (await fetch(`${srv.url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string }).csrfToken;
  expect((await fetch(`${srv.url}/api/test/cloud/register`, { method: "POST", headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
  const n: Node = { dir, srv, cookie, csrf };
  nodes.push(n);
  expect((await api(n, "POST", "/api/cloud/name", { name })).status).toBe(200);
  await until(async () => ((await (await api(n, "GET", "/api/cloud")).json()) as { tunnel: string }).tunnel === "ready");
  return n;
}
const api = (n: Node, method: string, path: string, body?: unknown) => fetch(`${n.srv.url}${path}`, {
  method, headers: { cookie: n.cookie, ...(method !== "GET" ? { "content-type": "application/json", "x-csrf-token": n.csrf } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
/** A raw upgrade to a name through the relay, as anyone on the internet could send it; returns the first bytes of the answer. */
function rawUpgrade(name: string, path: string, headers: Record<string, string>) {
  return new Promise<string>((resolve) => {
    const r = request({ host: "127.0.0.1", port: relayPort, path, method: "GET", setHost: false, headers: { host: `${name}.${DOMAIN}`, connection: "Upgrade", ...headers } });
    r.on("upgrade", (res, sock) => { sock.destroy(); resolve(`upgrade ${res.statusCode}`); });
    r.on("response", (res) => { let b = ""; res.on("data", (d) => { b += d; }); res.on("end", () => resolve(`${res.statusCode} ${JSON.stringify(res.headers["set-cookie"] ?? null)} ${b}`)); });
    r.on("error", () => resolve("error"));
    r.end();
  });
}
const audits = (n: Node) => { const a = openSqliteAudit(n.dir, "default"); const r = a.recent(300); a.close(); return r.map((e) => e.kind); };
const nonce = () => toBase64Url(randomBytes(16));

describe("D80: two Orcies pair and talk through the relay", () => {
  it("a code carries relay:<name>; the other side accepts it through the relay, both confirm, it is active, and a redial with the key works", async () => {
    await startRelay();
    const a = await node("alpha"), b = await node("bravo");
    const c = await api(a, "POST", "/api/peers/codes", { label: "bravo" });
    expect(c.status).toBe(201);
    const code = ((await c.json()) as { code: string }).code;
    expect(decodePairingCode(code)?.a).toBe("relay:alpha");
    const acc = await api(b, "POST", "/api/peers/accept", { code });
    expect(acc.status).toBe(200);
    const pb = ((await acc.json()) as { peer: { id: string; fingerprint: string; via: string; address: string } }).peer;
    expect(pb).toMatchObject({ via: "tunnel", address: "relay:alpha" });
    const pa = ((await (await api(a, "GET", "/api/peers")).json()) as { peers: { id: string; fingerprint: string }[] }).peers[0]!;
    expect(pa.fingerprint).toBe(pb.fingerprint);
    expect((await api(a, "POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint })).status).toBe(200);
    expect((await api(b, "POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint })).status).toBe(200);
    await until(async () => ((await (await api(a, "GET", "/api/peers")).json()) as { peers: { state: string }[] }).peers[0]?.state === "active");
    await until(async () => ((await (await api(b, "GET", "/api/peers")).json()) as { peers: { state: string; connected: boolean }[] }).peers[0]?.state === "active");
    expect(audits(a)).toEqual(expect.arrayContaining(["peer.paired", "peer.active"]));
    // A fresh connection: Alpha restarts its side of the session, Bravo redials through the relay with its signed key header.
    await b.srv.peersForTest!.dropSessions();
    await until(async () => !((await (await api(b, "GET", "/api/peers")).json()) as { peers: { connected: boolean }[] }).peers[0]?.connected);
    await b.srv.peersForTest!.reconnectNow();
    await until(async () => ((await (await api(b, "GET", "/api/peers")).json()) as { peers: { connected: boolean }[] }).peers[0]?.connected === true);
  }, 40_000);

  it("the gate: a bad, replayed or missing header gets what any unknown upgrade path gets; no cookie; wrong-kind upgrades are refused", async () => {
    await startRelay();
    const a = await node("alpha");
    const unknown = await rawUpgrade("alpha", "/.orcie/nope", { upgrade: "orcie-peer" });
    expect(unknown).not.toMatch(/^upgrade 101/);
    const bad = `key.${"0".repeat(32)}.${Date.now()}.${nonce()}.${toBase64Url(randomBytes(64))}`;
    expect(await rawUpgrade("alpha", PEER_RELAY_PATH, { upgrade: "orcie-peer" })).toBe(unknown);
    expect(await rawUpgrade("alpha", PEER_RELAY_PATH, { upgrade: "orcie-peer", "orcie-peer-auth": bad })).toBe(unknown);
    expect(await rawUpgrade("alpha", PEER_RELAY_PATH, { upgrade: "orcie-peer", "orcie-peer-auth": bad, cookie: "__Host-sid=x" })).toBe(unknown);
    expect(await rawUpgrade("alpha", PEER_RELAY_PATH, { upgrade: "websocket", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-version": "13" })).toBe(unknown);
    expect(await rawUpgrade("alpha", "/api/agents/hr/browser/live", { upgrade: "orcie-peer" })).not.toMatch(/^upgrade 101/);
    expect(unknown).toMatch(/ null /); // no set-cookie on any of these
    // A right first-contact header passes the gate (101) once; the same nonce again is refused.
    const code = decodePairingCode(((await (await api(a, "POST", "/api/peers/codes", {})).json()) as { code: string }).code)!;
    const ts = Date.now(), n = nonce();
    const good = `pair.${code.c}.${ts}.${n}.${toBase64Url(createHmac("sha256", Buffer.from(fromBase64Url(code.s)!)).update(peerPairText(code.c, ts, n, code.i)).digest())}`;
    expect(await rawUpgrade("alpha", PEER_RELAY_PATH, { upgrade: "orcie-peer", "orcie-peer-auth": good })).toBe("upgrade 101");
    expect(await rawUpgrade("alpha", PEER_RELAY_PATH, { upgrade: "orcie-peer", "orcie-peer-auth": good })).toBe(unknown);
  }, 30_000);

  it("five wrong first-contact secrets for one code, from anywhere, end the code; a right one after that is refused", async () => {
    await startRelay();
    const a = await node("alpha");
    const code = decodePairingCode(((await (await api(a, "POST", "/api/peers/codes", {})).json()) as { code: string }).code)!;
    const unknown = await rawUpgrade("alpha", "/.orcie/nope", { upgrade: "orcie-peer" });
    for (let i = 0; i < 5; i++) {
      const ts = Date.now(), n = nonce();
      const wrong = `pair.${code.c}.${ts}.${n}.${toBase64Url(createHmac("sha256", randomBytes(32)).update(peerPairText(code.c, ts, n, code.i)).digest())}`;
      expect(await rawUpgrade("alpha", PEER_RELAY_PATH, { upgrade: "orcie-peer", "orcie-peer-auth": wrong })).toBe(unknown);
    }
    const ts = Date.now(), n = nonce();
    const right = `pair.${code.c}.${ts}.${n}.${toBase64Url(createHmac("sha256", Buffer.from(fromBase64Url(code.s)!)).update(peerPairText(code.c, ts, n, code.i)).digest())}`;
    expect(await rawUpgrade("alpha", PEER_RELAY_PATH, { upgrade: "orcie-peer", "orcie-peer-auth": right })).toBe(unknown);
    expect(((await (await api(a, "GET", `/api/peers/codes/${code.c}`)).json()) as { state: string }).state).toBe("spoiled");
    expect(audits(a)).toContain("peer.code_spoiled");
  }, 30_000);
});
