// C4 test 16 (c4-rooms.md §9) [automapal-orcie-be-3]: after `room.leave`, a frame for that room and agent (or Orcie) is refused;
// removing the Orcie ends this room only, and its other rooms with the host keep working.
// Two real instances over a real pairing sharing two rooms; A is the host (it made the code), B the guest (it dials A).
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
const instance = (name: string, peerPort = 0) => { const dir = mkdtempSync(join(tmpdir(), "orcie-c4t16-")); dirs.push(dir); return boot(name, dir, peerPort); };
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
const mirrors = async (x: I) => ((await x.get("/api/conversations")).conversations as any[]).filter((c) => c.mirror).map((c) => c.id as string);

/** A shares a new room with B; B accepts and puts its agent in. Returns the host room, the guest's copy and B's agent id. */
async function sharedRoom(a: I, b: I, aToB: string, title: string) {
  const before = new Set(await mirrors(b));
  const aAgent = ((await a.get("/api/agents")).agents as any[])[0];
  const rid = (await j(await a.call("POST", "/api/rooms", { title, agentIds: [aAgent.id] }))).id as string;
  expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToB })).status).toBe(200);
  await until(async () => ((await b.get("/api/peers/rooms/pending")).pending as any[]).length === 1);
  const pid = ((await b.get("/api/peers/rooms/pending")).pending as any[])[0].id;
  expect((await b.call("POST", `/api/peers/rooms/pending/${pid}/answer`, { accept: true })).status).toBe(200);
  await until(async () => (await mirrors(b)).some((id) => !before.has(id)));
  const mid = (await mirrors(b)).find((id) => !before.has(id))!;
  const bAgent = ((await b.get("/api/agents")).agents as any[])[0].id as string;
  expect((await b.call("POST", `/api/conversations/${mid}/mirror/agents`, { agentId: bAgent })).status).toBe(200);
  await until(() => a.srv.roomsForTest!.members(rid).length === 1);
  return { rid, mid, bAgent };
}

/** Two rooms shared over one pairing, B's agent in both. */
async function twoRooms() {
  const a = await instance("Alpha", await freePort()), b = await instance("Beta");
  const { aToB, bToA } = await pair(a, b);
  const r1 = await sharedRoom(a, b, aToB, "Design");
  const r2 = await sharedRoom(a, b, aToB, "Ops");
  return { a, b, aToB, bToA, r1, r2 };
}

/** The other room still works both ways: a host line reaches the copy, and a guest post reaches the host room. */
async function stillWorks(a: I, b: I, r: { rid: string; mid: string }, tag: string) {
  expect(a.srv.roomsForTest!.members(r.rid)).toHaveLength(1);
  expect((await conv(b, r.mid)).mirror.state).toBe("active");
  expect((await a.call("POST", `/api/conversations/${r.rid}/messages`, { text: `host ${tag}`, clientMessageId: `h-${tag}` })).status).toBeLessThan(300);
  await until(async () => (await texts(b, r.mid)).includes(`host ${tag}`));
  expect((await b.call("POST", `/api/conversations/${r.mid}/messages`, { text: `guest ${tag}`, clientMessageId: `g-${tag}` })).status).toBeLessThan(300);
  await until(async () => (await texts(a, r.rid)).includes(`guest ${tag}`));
}

/** A frame from B for the left room (and agent) is refused by A with the reason "left", and changes nothing there. */
async function refusedLeft(a: I, b: I, bToA: string, rid: string, agentId: string, frames: ("room.reply" | "room.agents" | "room.leave")[]) {
  const seen = (await a.audit("room.refused")).length;
  for (const t of frames) {
    const body = t === "room.reply" ? { roomId: rid, agentId, text: "LATE reply", inReplyTo: 1 }
      : t === "room.agents" ? { roomId: rid, add: [{ agentId, displayName: "Back again" }] }
      : { roomId: rid, agentId };
    expect(b.srv.peers.sendFrame(bToA, t, body)).toBe(true);
  }
  await until(async () => (await a.audit("room.refused")).length >= seen + frames.length);
  const refused = await a.audit("room.refused");
  for (const t of frames) expect(refused.some((x) => x.endsWith(`${t} refused: left`))).toBe(true);
  expect(a.srv.roomsForTest!.members(rid)).toEqual([]);
  expect((await texts(a, rid)).some((x) => x.includes("LATE"))).toBe(false);
}

describe("C4 test 16: a left room refuses later frames; removing an Orcie ends that room only", () => {
  it("the guest leaves one room: the host refuses its later frames for it, the other room keeps working, also after a host restart", async () => {
    const { a, b, bToA, r1, r2 } = await twoRooms();
    expect((await b.call("POST", `/api/conversations/${r1.mid}/mirror/leave`, {})).status).toBe(200);
    expect((await conv(b, r1.mid)).mirror).toMatchObject({ state: "ended", ended: "left" });
    await until(() => a.srv.roomsForTest!.members(r1.rid).length === 0);
    expect((await conv(a, r1.rid)).sharedWith ?? []).toEqual([]);
    await refusedLeft(a, b, bToA, r1.rid, r1.bAgent, ["room.reply", "room.agents", "room.leave"]);
    // The left copy takes no more host lines.
    expect((await a.call("POST", `/api/conversations/${r1.rid}/messages`, { text: "AFTER-LEAVE line", clientMessageId: "al1" })).status).toBeLessThan(300);
    await stillWorks(a, b, r2, "one");
    expect((await texts(b, r1.mid)).some((t) => t.includes("AFTER-LEAVE"))).toBe(false);
    // The leave is final on the host across a restart: the room stays closed to B, the other room still works.
    const aDir = a.dir; await a.srv.stop(); servers = servers.filter((s) => s !== a.srv);
    const a2 = await boot("Alpha", aDir, a.peerPort, a.session);
    await until(async () => (await peersOf(b))[0].connected === false);
    await until(async () => { await b.srv.peers.reconnectNow(); return (await peersOf(a2))[0]?.connected === true && (await peersOf(b))[0]?.connected === true; });
    await refusedLeft(a2, b, bToA, r1.rid, r1.bAgent, ["room.reply", "room.agents"]);
    await stillWorks(a2, b, r2, "two");
  });

  it("the host removes the Orcie from one room: that copy ends as removed, its frames are refused, the other room keeps working", async () => {
    const { a, b, aToB, bToA, r1, r2 } = await twoRooms();
    expect((await a.call("DELETE", `/api/conversations/${r1.rid}/orcies/${aToB}`)).status).toBeLessThan(300);
    expect(a.srv.roomsForTest!.members(r1.rid)).toEqual([]);
    await until(async () => (await conv(b, r1.mid))?.mirror?.state === "ended");
    expect((await conv(b, r1.mid)).mirror).toMatchObject({ state: "ended", ended: "removed" });
    expect((await texts(b, r1.mid)).filter((t) => t === "Removed by Alpha")).toHaveLength(1);
    // The guest can't post into the ended copy; a frame it sends anyway is refused by the host.
    expect((await b.call("POST", `/api/conversations/${r1.mid}/messages`, { text: "guest after removal", clientMessageId: "gr1" })).status).toBeGreaterThanOrEqual(400);
    await refusedLeft(a, b, bToA, r1.rid, r1.bAgent, ["room.reply", "room.agents", "room.leave"]);
    await stillWorks(a, b, r2, "three");
    // The pairing itself is untouched.
    expect((await peersOf(a))[0].state).toBe("active");
    expect((await peersOf(b))[0].state).toBe("active");
  });

  it("the host removes one agent: a later reply or re-add for it is refused, the room and the other room keep working", async () => {
    const { a, b, aToB, bToA, r1, r2 } = await twoRooms();
    expect((await a.call("DELETE", `/api/conversations/${r1.rid}/remote-members/${aToB}/${r1.bAgent}`)).status).toBeLessThan(300);
    expect(a.srv.roomsForTest!.members(r1.rid)).toEqual([]);
    // The guest hears it, its copy stays active, and it can't add the agent back (the host's removal is final).
    await until(async () => (await texts(b, r1.mid)).some((t) => t.includes("was removed by Alpha")));
    expect((await conv(b, r1.mid)).mirror.state).toBe("active");
    expect((await b.call("POST", `/api/conversations/${r1.mid}/mirror/agents`, { agentId: r1.bAgent })).status).toBeGreaterThanOrEqual(400);
    // A frame for that agent sent anyway is refused; the Orcie is still in the room, so only the agent's frames are.
    const seen = (await a.audit("room.refused")).length;
    expect(b.srv.peers.sendFrame(bToA, "room.reply", { roomId: r1.rid, agentId: r1.bAgent, text: "LATE reply", inReplyTo: 1 })).toBe(true);
    expect(b.srv.peers.sendFrame(bToA, "room.leave", { roomId: r1.rid, agentId: r1.bAgent })).toBe(true);
    await until(async () => (await a.audit("room.refused")).length >= seen + 2);
    const refused = await a.audit("room.refused");
    expect(refused.some((x) => x.endsWith("room.reply refused: left"))).toBe(true);
    expect(refused.some((x) => x.endsWith("room.leave refused: left"))).toBe(true);
    expect((await texts(a, r1.rid)).some((x) => x.includes("LATE"))).toBe(false);
    // The room itself still carries lines both ways, and so does the other room.
    expect((await a.call("POST", `/api/conversations/${r1.rid}/messages`, { text: "host four", clientMessageId: "h4" })).status).toBeLessThan(300);
    await until(async () => (await texts(b, r1.mid)).includes("host four"));
    await stillWorks(a, b, r2, "five");
  });
});
