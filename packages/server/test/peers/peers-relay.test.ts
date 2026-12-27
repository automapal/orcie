// D80, C2 over the relay, end to end on loopback: two real servers, each with its in-process cloud, and one real relay. Alpha
// makes a code that points at its cloud name; Bravo accepts it through the relay; both owners confirm; the pairing is active
// and Bravo redials with its key. The gate in front of the peer code is checked from outside, as anyone could reach it.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHmac, randomBytes, sign } from "node:crypto";
import tls from "node:tls";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createRelay, rawKey, TrafficCap, type Lookup, type Relay } from "@orcie/relay";
import { decodePairingCode, fromBase64Url, peerDialText, peerPairText, toBase64Url, PEER_RELAY_PATH } from "@orcie/contract";
import { loadPeerIdentity } from "../../src/adapters/peer-identity.js";
import { acceptAddressFrame } from "../../src/adapters/peer-link.js";
import { peerAddressText } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteAudit } from "../../src/adapters/sqlite-audit.js";
import { base32Decode, codeAt } from "../../src/domain/totp.js";

const DOMAIN = "user.orcie.automapal.com";
interface Node { dir: string; srv: RunningServer; cookie: string; csrf: string }
let nodes: Node[] = [], relay: Relay | undefined, relayPort = 0;
afterEach(async () => {
  for (const n of nodes) { await n.srv.stop(); rmSync(n.dir, { recursive: true, force: true }); }
  nodes = []; relay?.close(); relay = undefined;
});
const until = async (f: () => Promise<boolean> | boolean, ms = 10_000) => { const t = Date.now(); while (!(await f())) { if (Date.now() - t > ms) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 25)); } };

async function startRelay(recheckMs = 100) {
  const lookups = { get: async (name: string): Promise<Lookup> => {
    for (const n of nodes) {
      const r = n.srv.testCloudNames?.lookup(name);
      const key = r ? rawKey(r.publicKey) : undefined;
      if (r && key && !r.revoked) return { kind: "ok", rec: { name, instanceId: r.instanceId, publicKey: key, revoked: false } };
    }
    return { kind: "unknown" };
  }, forget: () => undefined, cached: () => true, allowNew: () => true };
  relay = createRelay({ tunnelHost: "relay.orcie.automapal.com", lookups, cap: new TrafficCap({ file: join(mkdtempSync(join(tmpdir(), "d80-cap-")), "cap.json"), readIface: () => undefined }), domain: DOMAIN, log: () => undefined, recheckMs });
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
  expect((await api(n, "PUT", "/api/cloud/access", { on: true })).status).toBe(200);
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
const token = (n: Node) => readFileSync(join(n.dir, "service-token"), "utf8").trim();
/** Moves a server's clock (test login only). */
const advance = (n: Node, ms: number) => fetch(`${n.srv.url}/api/test/clock`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token(n)}` }, body: JSON.stringify({ advanceMs: ms }) });
/** `inviter` makes a code; `acceptor` accepts it through the relay. Returns each side's pairing id. */
async function pair(inviter: Node, acceptor: Node) {
  const code = ((await (await api(inviter, "POST", "/api/peers/codes", {})).json()) as { code: string }).code;
  const acc = await api(acceptor, "POST", "/api/peers/accept", { code });
  expect(acc.status).toBe(200);
  const onAcceptor = ((await acc.json()) as { peer: { id: string } }).peer.id;
  const list = ((await (await api(inviter, "GET", "/api/peers")).json()) as { peers: { id: string; instanceId: string }[] }).peers;
  const me = loadPeerIdentity(acceptor.dir).instanceId;
  return { onInviter: list.find((p) => p.instanceId === me)!.id, onAcceptor };
}
/** A `key.` header signed with `signer`'s identity, for `target`'s instance, at time `ts`. */
function keyHeader(signer: Node, target: Node, ts = Date.now(), sig?: Buffer) {
  const me = loadPeerIdentity(signer.dir), to = loadPeerIdentity(target.dir).instanceId, n = nonce();
  return `key.${me.instanceId}.${ts}.${n}.${toBase64Url(sig ?? sign(null, Buffer.from(peerDialText(ts, n, to)), me.keyPem))}`;
}
/** An upgrade with a key header, then the inner TLS with `as`'s certificate and a hello frame from it. */
function streamAs(name: string, header: string, as: Node) {
  return new Promise<void>((resolve) => {
    const r = request({ host: "127.0.0.1", port: relayPort, path: PEER_RELAY_PATH, method: "GET", setHost: false, headers: { host: `${name}.${DOMAIN}`, connection: "Upgrade", upgrade: "orcie-peer", "orcie-peer-auth": header } });
    r.on("upgrade", (_res, sock) => {
      const id = loadPeerIdentity(as.dir);
      const t = tls.connect({ socket: sock, key: id.keyPem, cert: id.certPem, rejectUnauthorized: false, checkServerIdentity: () => undefined, minVersion: "TLSv1.3" }, () => {
        const body = Buffer.from(JSON.stringify({ t: "hello", instanceId: id.instanceId, seq: 1, ts: Date.now() }));
        const head = Buffer.alloc(4); head.writeUInt32BE(body.length); t.write(Buffer.concat([head, body]));
        setTimeout(() => { t.destroy(); resolve(); }, 1500);
      });
      t.on("error", () => resolve());
    });
    r.on("response", () => resolve()); r.on("error", () => resolve()); r.end();
  });
}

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

  it("well-formed headers that must still fail: a wrong signature, a stale time, a cut peer's key, a pair header for an expired code", async () => {
    await startRelay();
    const a = await node("alpha"), b = await node("bravo");
    const ids = await pair(a, b);
    const unknown = await rawUpgrade("alpha", "/.orcie/nope", { upgrade: "orcie-peer" });
    const up = (h: string) => rawUpgrade("alpha", PEER_RELAY_PATH, { upgrade: "orcie-peer", "orcie-peer-auth": h });
    expect(await up(keyHeader(b, a))).toBe("upgrade 101"); // the control: Bravo's own fresh, signed header passes
    expect(await up(keyHeader(b, a, Date.now(), randomBytes(64)))).toBe(unknown); // well-formed, wrong signature
    expect(await up(keyHeader(b, a, Date.now() - 6 * 60_000))).toBe(unknown); // signed, but outside the 5-minute window
    expect(await up(keyHeader(b, a, Date.now() + 6 * 60_000))).toBe(unknown);
    expect((await api(a, "DELETE", `/api/peers/${ids.onInviter}`)).status).toBe(204);
    expect(await up(keyHeader(b, a))).toBe(unknown); // a cut peer's valid signature
    const code = decodePairingCode(((await (await api(a, "POST", "/api/peers/codes", {})).json()) as { code: string }).code)!;
    expect((await advance(a, 11 * 60_000)).status).toBeLessThan(300);
    const ts = Date.now() + 11 * 60_000, n = nonce();
    const late = `pair.${code.c}.${ts}.${n}.${toBase64Url(createHmac("sha256", Buffer.from(fromBase64Url(code.s)!)).update(peerPairText(code.c, ts, n, code.i)).digest())}`;
    expect(await up(late)).toBe(unknown); // right secret, the code has expired
  }, 40_000);

  it("a key header opens a stream only for its signer: another paired peer's certificate behind it gets no session", async () => {
    await startRelay();
    const a = await node("alpha"), b = await node("bravo"), c = await node("charlie");
    await pair(a, b); const ac = await pair(a, c);
    // Charlie's own session from the pairing is dropped first, so "connected" can only come from this stream.
    await c.srv.peersForTest!.dropSessions();
    await a.srv.peersForTest!.dropSessions(); // and Alpha's own end of it, so Alpha does not wait on a close it may see late
    await until(async () => !((await (await api(a, "GET", "/api/peers")).json()) as { peers: { id: string; connected: boolean }[] }).peers.find((p) => p.id === ac.onInviter)?.connected);
    await streamAs("alpha", keyHeader(b, a), c); // Bravo's header, Charlie's certificate and hello
    const onA = ((await (await api(a, "GET", "/api/peers")).json()) as { peers: { id: string; connected: boolean }[] }).peers;
    expect(onA.find((p) => p.id === ac.onInviter)?.connected ?? false).toBe(false);
    // The refusal is audited as the stream is read, which can be a moment after the stream closes: wait for the row.
    const refused = () => { const a2 = openSqliteAudit(a.dir, "default"); const r = a2.recent(300); a2.close(); return r.some((e) => e.kind === "peer.refused" && /certificate is not the key that signed/.test(e.detail ?? "")); };
    await until(refused);
    expect(refused()).toBe(true);
  }, 40_000);

  it("a name that changes hands: dialling relay:<name> reaches another Orcie, which refuses the header (it names Alpha), and no session starts", async () => {
    await startRelay();
    const a = await node("alpha"), b = await node("bravo"), c = await node("charlie");
    const ab = await pair(a, b); await pair(c, b); // Charlie also knows Bravo, so its gate lets Bravo's key header through
    await b.srv.peersForTest!.dropSessions();
    // As if "alpha" now belonged to Charlie: Bravo's pairing with Alpha points at Charlie's name.
    const db = new DatabaseSync(join(b.dir, "orcie.db")); db.prepare("UPDATE peers SET address='relay:charlie' WHERE id=?").run(ab.onAcceptor); db.close();
    await b.srv.peersForTest!.reconnectNow();
    const onB = ((await (await api(b, "GET", "/api/peers")).json()) as { peers: { id: string; connected: boolean }[] }).peers;
    expect(onB.find((p) => p.id === ab.onAcceptor)?.connected).toBe(false);
    // Bravo's header is signed for Alpha's instance id, so Charlie's gate refuses it before any 101: no inner TLS, no frame.
    // And were a gate to let it through, the inner TLS pin (Alpha's key) is the second check: the next test drives that.
    // Charlie knows only its own pairing with Bravo (which may well reconnect); nothing for Alpha's pairing reached it.
    const onC = ((await (await api(c, "GET", "/api/peers")).json()) as { peers: { instanceId: string }[] }).peers;
    expect(onC.map((p) => p.instanceId)).toEqual([loadPeerIdentity(b.dir).instanceId]);
    const ca = openSqliteAudit(c.dir, "default"); const cr = ca.recent(300); ca.close();
    expect(cr.filter((e) => e.kind === "peer.paired").length).toBe(1);
  }, 40_000);

  it("the key pin behind the relay: a stream that reaches an Orcie with another key gets no frame and no session", async () => {
    await startRelay();
    const a = await node("alpha"), b = await node("bravo"), c = await node("charlie");
    const ab = await pair(a, b);
    await b.srv.peersForTest!.dropSessions();
    // Charlie (a different key) answers a stream meant for Alpha: Bravo's pairing with Alpha is pointed at Charlie, and
    // Charlie, for this test only, lets every header through its gate.
    await c.srv.peersForTest!.openGate();
    const before = ((await (await api(b, "GET", "/api/peers")).json()) as { peers: { id: string; state: string }[] }).peers.find((p) => p.id === ab.onAcceptor)?.state;
    const db = new DatabaseSync(join(b.dir, "orcie.db")); db.prepare("UPDATE peers SET address='relay:charlie' WHERE id=?").run(ab.onAcceptor); db.close();
    // Under load one dial can end before the key check: the relay stream or the TLS handshake over it can outrun handshakeMs,
    // or Charlie's tunnel can blip on the relay's 100 ms recheck. Neither audits anything, so dial again (dropSessions clears
    // the redial backoff) until the refusal is audited. Every try must end refused, never connected. [automapal-orcie-be-2]
    const audited = () => { const a2 = openSqliteAudit(b.dir, "default"); const r = a2.recent(300); a2.close(); return r; };
    const pinRefused = () => audited().some((e) => e.kind === "peer.refused" && /relay:charlie presented a key other than the pinned one/.test(e.detail ?? ""));
    const connectedOnB = async () => ((await (await api(b, "GET", "/api/peers")).json()) as { peers: { id: string; connected: boolean }[] }).peers.find((p) => p.id === ab.onAcceptor)?.connected;
    await until(async () => {
      await b.srv.peersForTest!.dropSessions(); await b.srv.peersForTest!.reconnectNow();
      expect(await connectedOnB()).toBe(false);
      return pinRefused();
    }, 30_000);
    const onB = ((await (await api(b, "GET", "/api/peers")).json()) as { peers: { id: string; connected: boolean; state: string }[] }).peers;
    expect(onB.find((p) => p.id === ab.onAcceptor)?.connected).toBe(false);
    const r = audited();
    expect(pinRefused()).toBe(true);
    // C4 test 2: a key other than the pinned one is refused and audited, and the pairing is left alone: cutting it would let
    // anyone who can answer at the peer's address end a working pairing. [automapal-orcie-be-3]
    expect(before).toBeDefined();
    expect(onB.find((p) => p.id === ab.onAcceptor)?.state).toBe(before);
    expect(r.filter((e) => e.kind === "peer.cut")).toEqual([]);
  }, 60_000);

  it("a rename: the live peer gets the signed new address over the old tunnel, stores it and redials the new name", async () => {
    // The relay's real recheck (60 s): the old tunnel lives until the instance closes it after telling its peers. (With a
    // 100 ms recheck the relay drops it the moment the cloud approves, before any frame can go out.)
    await startRelay(60_000);
    const a = await node("alpha"), b = await node("bravo");
    const ab = await pair(a, b);
    expect((await api(a, "POST", "/api/cloud/name", { name: "alpha-two" })).status).toBe(200);
    const addr = async () => ((await (await api(b, "GET", "/api/peers")).json()) as { peers: { id: string; address: string }[] }).peers.find((p) => p.id === ab.onAcceptor)?.address;
    await until(async () => (await addr()) === "relay:alpha-two");
    await until(() => relay!.tunnels().includes("alpha-two"));
    await b.srv.peersForTest!.dropSessions();
    // Each try starts clean (dropSessions also clears the redial backoff): the new tunnel may still be settling on Alpha's side.
    await until(async () => { await b.srv.peersForTest!.dropSessions(); await b.srv.peersForTest!.reconnectNow(); await new Promise((r) => setTimeout(r, 300));
      return ((await (await api(b, "GET", "/api/peers")).json()) as { peers: { id: string; connected: boolean }[] }).peers.find((p) => p.id === ab.onAcceptor)?.connected === true; }, 15_000);
    await until(async () => ((await (await api(b, "GET", "/api/peers")).json()) as { peers: { id: string; connected: boolean }[] }).peers.find((p) => p.id === ab.onAcceptor)?.connected === true);
    const a2 = openSqliteAudit(b.dir, "default"); const r = a2.recent(300); a2.close();
    expect(r.map((e) => e.kind)).toContain("peer.address_changed");
  }, 40_000);

  it("a rename while the peer is offline: the next session brings the signed new address, the same pairing redials it, no new pairing", async () => {
    await startRelay();
    const a = await node("alpha"), b = await node("bravo");
    const ab = await pair(a, b);
    type P = { id: string; address: string; connected: boolean };
    const peersOf = async (n: Node) => ((await (await api(n, "GET", "/api/peers")).json()) as { peers: P[] }).peers;
    // The inviter learns where to dial the acceptor back from the pairing session's first address message.
    await until(async () => (await peersOf(a)).find((p) => p.id === ab.onInviter)?.address === "relay:bravo");
    // Bravo goes offline: no session on either side, so the rename's announcement reaches nobody.
    await b.srv.peersForTest!.dropSessions(); await a.srv.peersForTest!.dropSessions();
    await until(async () => !(await peersOf(a)).some((p) => p.connected) && !(await peersOf(b)).some((p) => p.connected));
    expect((await api(a, "POST", "/api/cloud/name", { name: "alpha-two" })).status).toBe(200);
    await until(() => relay!.tunnels().includes("alpha-two"));
    expect((await peersOf(b)).find((p) => p.id === ab.onAcceptor)?.address).toBe("relay:alpha"); // it missed the rename
    // Bravo is back: Alpha's redial (to relay:bravo, which did not change) opens a session that starts with the address message.
    await until(async () => { await a.srv.peersForTest!.dropSessions(); await a.srv.peersForTest!.reconnectNow(); await new Promise((r) => setTimeout(r, 300));
      return (await peersOf(b)).find((p) => p.id === ab.onAcceptor)?.address === "relay:alpha-two"; }, 15_000);
    expect(audits(b)).toContain("peer.address_changed");
    // The same pairing on both sides (no new one), and Bravo now reaches Alpha by its new name. (The rename ended Alpha's
    // web sign-ins, so Alpha is checked through its audit log.)
    expect(audits(a).filter((k) => k === "peer.paired")).toHaveLength(1);
    expect((await peersOf(b)).map((p) => p.id)).toEqual([ab.onAcceptor]);
    await until(async () => { await a.srv.peersForTest!.dropSessions(); await b.srv.peersForTest!.dropSessions(); await b.srv.peersForTest!.reconnectNow(); await new Promise((r) => setTimeout(r, 300));
      return (await peersOf(b)).find((p) => p.id === ab.onAcceptor)?.connected === true; }, 15_000);
    // An address message for the address already held is no refusal: the sessions above sent one each time.
    for (const n of [a, b]) { const x = openSqliteAudit(n.dir, "default"); const r = x.recent(300); x.close();
      expect(r.some((e) => e.kind === "peer.refused" && /address message/.test(e.detail ?? ""))).toBe(false); }
  }, 60_000);

  it("over the wire: an address frame with a wrong signature changes nothing", async () => {
    await startRelay();
    const a = await node("alpha"), b = await node("bravo");
    const ab = await pair(a, b);
    await b.srv.peersForTest!.dropSessions();
    // As Alpha (its key, its certificate), a session into Bravo, then an address frame signed by some other key.
    const idA = loadPeerIdentity(a.dir), other = loadPeerIdentity(mkdtempSync(join(tmpdir(), "d80-x-")));
    const at = Date.now(), address = "relay:evil-name";
    const bad = toBase64Url(sign(null, Buffer.from(peerAddressText(address, at)), other.keyPem));
    await new Promise<void>((resolve) => {
      const r = request({ host: "127.0.0.1", port: relayPort, path: PEER_RELAY_PATH, method: "GET", setHost: false, headers: { host: `bravo.${DOMAIN}`, connection: "Upgrade", upgrade: "orcie-peer", "orcie-peer-auth": keyHeader(a, b) } });
      r.on("upgrade", (_res, sock) => {
        const t = tls.connect({ socket: sock, key: idA.keyPem, cert: idA.certPem, rejectUnauthorized: false, checkServerIdentity: () => undefined, minVersion: "TLSv1.3" }, () => {
          const frame = (o: unknown) => { const body = Buffer.from(JSON.stringify(o)); const h = Buffer.alloc(4); h.writeUInt32BE(body.length); return Buffer.concat([h, body]); };
          t.write(frame({ t: "hello", instanceId: idA.instanceId, seq: 1, ts: Date.now() }));
          setTimeout(() => t.write(frame({ t: "address", address, at, sig: bad, seq: 2, ts: Date.now() })), 300);
          setTimeout(() => { t.destroy(); resolve(); }, 1500);
        });
        t.on("error", () => resolve());
      });
      r.on("response", () => resolve()); r.on("error", () => resolve()); r.end();
    });
    const onB = ((await (await api(b, "GET", "/api/peers")).json()) as { peers: { id: string; address: string }[] }).peers;
    expect(onB.find((p) => p.id === ab.onAcceptor)?.address).toBe("relay:alpha");
    const x = openSqliteAudit(b.dir, "default"); const r = x.recent(300); x.close();
    expect(r.some((e) => e.kind === "peer.refused" && /address message/.test(e.detail ?? ""))).toBe(true);
  }, 40_000);

  it("an address message is taken only when signed by the pinned key, for a cloud address, on a cloud pairing, in time", async () => {
    const dir = mkdtempSync(join(tmpdir(), "d80-addr-")), other = mkdtempSync(join(tmpdir(), "d80-addr2-"));
    try {
      const id = loadPeerIdentity(dir), stranger = loadPeerIdentity(other);
      const at = Date.now(), address = "relay:new-name";
      const sigBy = (k: string, a = address, t = at) => toBase64Url(sign(null, Buffer.from(peerAddressText(a, t)), k));
      expect(acceptAddressFrame(id.publicKey, "relay:old-name", { address, at, sig: sigBy(id.keyPem) }, at)).toBe(address);
      expect(acceptAddressFrame(id.publicKey, "relay:old-name", { address, at, sig: sigBy(stranger.keyPem) }, at)).toBeUndefined(); // not the pinned key
      expect(acceptAddressFrame(id.publicKey, "relay:old-name", { address, at, sig: sigBy(id.keyPem, "relay:other-name") }, at)).toBeUndefined(); // signed another address
      expect(acceptAddressFrame(id.publicKey, "relay:old-name", { address: "10.0.0.5:7792", at, sig: sigBy(id.keyPem, "10.0.0.5:7792") }, at)).toBeUndefined(); // not a cloud address
      expect(acceptAddressFrame(id.publicKey, "10.0.0.4:7792", { address, at, sig: sigBy(id.keyPem) }, at)).toBeUndefined(); // a direct pairing stays direct
      expect(acceptAddressFrame(id.publicKey, "relay:old-name", { address, at, sig: sigBy(id.keyPem) }, at + 6 * 60_000)).toBeUndefined(); // too old
    } finally { rmSync(dir, { recursive: true, force: true }); rmSync(other, { recursive: true, force: true }); }
  });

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
