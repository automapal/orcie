// C4 test 11 (c4-rooms.md §9) [automapal-orcie-be-3]: cutting the pairing, from either side and also with the link already down.
// The Orcie is removed on the host, every copy reads "Ended: pairing cut", and a later frame from that peer is refused.
// Two real instances over a real pairing; A is the host (it made the code), B the guest (it dials A).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dirs: string[] = []; let servers: RunningServer[] = [];
const j = (r: Response) => r.json() as Promise<any>;
async function freePort(): Promise<number> {
  const net = await import("node:net");
  return new Promise((ok) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => ok(p)); }); });
}
/** Starts an instance on `dir`; a restart passes the earlier owner session (2FA is already set up, and sessions are kept). */
async function boot(name: string, dir: string, peerPort = 0, session?: { cookie: string; csrf: string }) {
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, instanceName: name, peerTimers: false, peer: { host: "127.0.0.1", port: peerPort } });
  servers.push(srv);
  const { cookie, csrf } = session ?? await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const get = async (path: string) => j(await call("GET", path));
  const audit = async (kind: string) => ((await get(`/api/audit?kind=${kind}`)).entries as any[]).map((e) => e.detail as string);
  return { srv, dir, peerPort, session: { cookie, csrf }, call, get, audit };
}
const instance = (name: string, peerPort = 0) => { const dir = mkdtempSync(join(tmpdir(), "orcie-c4t11-")); dirs.push(dir); return boot(name, dir, peerPort); };
type I = Awaited<ReturnType<typeof instance>>;
beforeEach(() => { dirs = []; servers = []; });
afterEach(async () => { for (const s of servers) await s.stop(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const until = async (f: () => Promise<boolean> | boolean, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error("timed out"); };
const peersOf = async (x: I) => (await x.get("/api/peers")).peers as any[];
async function pair(a: I, b: I) {
  const code = await j(await a.call("POST", "/api/peers/codes", {}));
  expect((await b.call("POST", "/api/peers/accept", { code: code.code })).status).toBe(200);
  await until(async () => (await peersOf(a))[0]?.connected === true);
  const pa = (await peersOf(a))[0], pb = (await peersOf(b))[0];
  await a.call("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint });
  await b.call("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint });
  await until(async () => (await peersOf(a))[0].state === "active" && (await peersOf(b))[0].state === "active");
  return { aToB: pa.id as string, bToA: pb.id as string };
}
const texts = async (x: I, cid: string) => ((await x.get(`/api/conversations/${cid}/messages?limit=200`)).messages as any[]).map((m) => m.text as string);
const conv = async (x: I, cid: string) => ((await x.get("/api/conversations")).conversations as any[]).find((c) => c.id === cid);
const mirrorOf = async (x: I) => ((await x.get("/api/conversations")).conversations as any[]).find((c) => c.mirror);

/** A shares a room with B; B accepts and puts its agent in. Returns the host room and the guest's mirror. */
async function sharedRoom(a: I, b: I, aToB: string) {
  const aAgent = ((await a.get("/api/agents")).agents as any[])[0];
  const rid = (await j(await a.call("POST", "/api/rooms", { title: "Design", agentIds: [aAgent.id] }))).id as string;
  expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToB })).status).toBe(200);
  await until(async () => ((await b.get("/api/peers/rooms/pending")).pending as any[]).length === 1);
  const pid = ((await b.get("/api/peers/rooms/pending")).pending as any[])[0].id;
  expect((await b.call("POST", `/api/peers/rooms/pending/${pid}/answer`, { accept: true })).status).toBe(200);
  await until(async () => !!(await mirrorOf(b)));
  const mid = (await mirrorOf(b)).id as string;
  const bAgent = ((await b.get("/api/agents")).agents as any[])[0];
  expect((await b.call("POST", `/api/conversations/${mid}/mirror/agents`, { agentId: bAgent.id })).status).toBe(200);
  await until(() => a.srv.roomsForTest!.members(rid).length === 1);
  expect((await conv(a, rid)).sharedWith).toBeTruthy();
  return { rid, mid };
}

/** What test 11 asks of both sides once the cut is known to both. */
async function expectCut(a: I, b: I, rid: string, mid: string, aToB: string, bToA: string) {
  // Host: the Orcie and its agent are gone from the room; the room is no longer shared.
  expect(a.srv.roomsForTest!.members(rid)).toEqual([]);
  const h = await conv(a, rid);
  expect(h.sharedWith ?? []).toEqual([]);
  expect(h.remoteMembers ?? []).toEqual([]);
  // Guest: the copy is ended with the pairing cut and says so.
  await until(async () => (await conv(b, mid))?.mirror?.state === "ended");
  expect((await conv(b, mid)).mirror).toMatchObject({ state: "ended", ended: "pairing_cut" });
  expect((await texts(b, mid)).filter((t) => t === "Ended: pairing cut")).toHaveLength(1);
  // Later: a host line doesn't reach the copy, the guest can't post into it, and neither side has a link to send a frame on.
  expect((await a.call("POST", `/api/conversations/${rid}/messages`, { text: "AFTER-CUT line", clientMessageId: "ac1" })).status).toBeLessThan(300);
  await a.srv.idle();
  expect((await b.call("POST", `/api/conversations/${mid}/messages`, { text: "guest after cut", clientMessageId: "gc1" })).status).toBeGreaterThanOrEqual(400);
  expect(a.srv.peers.sendFrame(aToB, "room.msg", { roomId: rid })).toBe(false);
  expect(b.srv.peers.sendFrame(bToA, "room.post", { roomId: rid })).toBe(false);
  await new Promise((r) => setTimeout(r, 150));
  expect((await texts(b, mid)).some((t) => t.includes("AFTER-CUT"))).toBe(false);
  // A cut pairing leaves the list on both sides.
  expect(await peersOf(a)).toEqual([]);
  expect(await peersOf(b)).toEqual([]);
}

describe("C4 test 11: cutting the pairing ends the shared room on both sides", () => {
  it("cut by the host with the link up", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB, bToA } = await pair(a, b);
    const { rid, mid } = await sharedRoom(a, b, aToB);
    expect((await a.call("DELETE", `/api/peers/${aToB}`)).status).toBe(204);
    await until(async () => (await peersOf(b)).length === 0);
    await expectCut(a, b, rid, mid, aToB, bToA);
  });

  it("cut by the guest with the link up", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB, bToA } = await pair(a, b);
    const { rid, mid } = await sharedRoom(a, b, aToB);
    expect((await b.call("DELETE", `/api/peers/${bToA}`)).status).toBe(204);
    // The guest's copy ends at once, on its own side.
    expect((await conv(b, mid)).mirror).toMatchObject({ state: "ended", ended: "pairing_cut" });
    await until(async () => (await peersOf(a)).length === 0);
    await expectCut(a, b, rid, mid, aToB, bToA);
  });

  it("cut by the host while the guest is offline: the host drops the Orcie at once, the copy ends when the guest comes back", async () => {
    const a = await instance("Alpha", await freePort()), b = await instance("Beta");
    const { aToB, bToA } = await pair(a, b);
    const { rid, mid } = await sharedRoom(a, b, aToB);
    const bDir = b.dir; await b.srv.stop(); servers = servers.filter((s) => s !== b.srv);
    expect((await a.call("DELETE", `/api/peers/${aToB}`)).status).toBe(204);
    expect(a.srv.roomsForTest!.members(rid)).toEqual([]);
    expect((await conv(a, rid)).sharedWith ?? []).toEqual([]);
    const b2 = await boot("Beta", bDir, 0, b.session);
    expect((await conv(b2, mid)).mirror.state).toBe("active"); // it can't know yet
    await a.call("POST", "/api/peers/codes", {}); // A's listener is open again (it had no pairing left)
    await b2.srv.peers.reconnectNow();
    await until(async () => (await peersOf(b2)).length === 0);
    await expectCut(a, b2, rid, mid, aToB, bToA);
  });

  it("cut by the guest while the link is down: the copy ends at once, and the host drops the Orcie when the link is back", async () => {
    const a = await instance("Alpha", await freePort()), b = await instance("Beta");
    const { aToB, bToA } = await pair(a, b);
    const { rid, mid } = await sharedRoom(a, b, aToB);
    a.srv.peers.dropSessions(); b.srv.peers.dropSessions();
    await until(async () => (await peersOf(a))[0].connected === false && (await peersOf(b))[0].connected === false);
    expect((await b.call("DELETE", `/api/peers/${bToA}`)).status).toBe(204);
    expect((await conv(b, mid)).mirror).toMatchObject({ state: "ended", ended: "pairing_cut" });
    expect((await texts(b, mid)).filter((t) => t === "Ended: pairing cut")).toHaveLength(1);
    await a.srv.peers.reconnectNow(); await b.srv.peers.reconnectNow();
    await until(async () => (await peersOf(a)).length === 0);
    await expectCut(a, b, rid, mid, aToB, bToA);
  });

  it("cut by the guest while the host is unreachable: the notice waits, survives a guest restart, and reaches the host when it is back", async () => {
    const a = await instance("Alpha", await freePort()), b = await instance("Beta");
    const { aToB, bToA } = await pair(a, b);
    const { rid, mid } = await sharedRoom(a, b, aToB);
    const aDir = a.dir; await a.srv.stop(); servers = servers.filter((s) => s !== a.srv);
    await until(async () => (await peersOf(b))[0].connected === false);
    expect((await b.call("DELETE", `/api/peers/${bToA}`)).status).toBe(204);
    expect((await conv(b, mid)).mirror).toMatchObject({ state: "ended", ended: "pairing_cut" });
    await b.srv.peers.reconnectNow(); // the host is down: the notice stays pending
    const bDir = b.dir; await b.srv.stop(); servers = servers.filter((s) => s !== b.srv);
    const b2 = await boot("Beta", bDir, 0, b.session);
    const a2 = await boot("Alpha", aDir, a.peerPort, a.session);
    expect(a2.srv.roomsForTest!.members(rid)).toHaveLength(1); // it can't know yet
    await b2.srv.peers.reconnectNow();
    await until(async () => (await peersOf(a2)).length === 0);
    expect((await a2.audit("peer.cut")).some((t) => t.includes("the other instance cut"))).toBe(true);
    await expectCut(a2, b2, rid, mid, aToB, bToA);
    // Told once: later rounds don't dial the cut pairing again.
    for (let i = 0; i < 2; i++) await b2.srv.peers.reconnectNow();
    expect((await a2.audit("peer.refused")).filter((t) => t.includes("was cut"))).toHaveLength(0);
  });
});
