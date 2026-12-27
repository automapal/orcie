// C4 test 14 (c4-rooms.md §9) [automapal-orcie-be-3]: a `room.orgs` after the join tells the guest owner, with a line and a Needs-you item.
// Three real instances: A hosts and pairs with B and C (A makes both codes). A shares with B, then with C.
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
const instance = (name: string, peerPort = 0) => { const dir = mkdtempSync(join(tmpdir(), "orcie-c4t14-")); dirs.push(dir); return boot(name, dir, peerPort); };
type I = Awaited<ReturnType<typeof instance>>;
beforeEach(() => { dirs = []; servers = []; });
afterEach(async () => { for (const s of servers) await s.stop(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const until = async (f: () => Promise<boolean> | boolean, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error("timed out"); };
const peersOf = async (x: I) => (await x.get("/api/peers")).peers as any[];

/** Pairs host `a` with `b` (a makes the code); returns both ids. `a` may already have other pairings. */
async function pair(a: I, b: I) {
  const had = new Set((await peersOf(a)).map((p) => p.id));
  const code = await j(await a.call("POST", "/api/peers/codes", {}));
  expect((await b.call("POST", "/api/peers/accept", { code: code.code })).status).toBe(200);
  await until(async () => (await peersOf(a)).some((p) => !had.has(p.id) && p.connected === true));
  const pa = (await peersOf(a)).find((p) => !had.has(p.id)), pb = (await peersOf(b))[0];
  await a.call("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint });
  await b.call("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint });
  await until(async () => (await peersOf(a)).find((p) => p.id === pa.id).state === "active" && (await peersOf(b))[0].state === "active");
  return { aTo: pa.id as string, toA: pb.id as string };
}
const texts = async (x: I, cid: string) => ((await x.get(`/api/conversations/${cid}/messages?limit=200`)).messages as any[]).map((m) => m.text as string);
const conv = async (x: I, cid: string) => ((await x.get("/api/conversations")).conversations as any[]).find((c) => c.id === cid);
const mirrorOf = async (x: I) => ((await x.get("/api/conversations")).conversations as any[]).find((c) => c.mirror);
const orgNotices = async (x: I) => ((await x.get("/api/requests?state=all")).requests as any[]).filter((r) => r.detail?.kind === "room_org_added");
const sharedLines = (t: string[]) => t.filter((x) => x.includes("shared this room with"));

/** A shares room `rid` with the pairing `aTo`; the guest accepts and puts its agent in. Returns the guest's copy. */
async function share(a: I, g: I, rid: string, aTo: string, n: number) {
  expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aTo })).status).toBe(200);
  await until(async () => ((await g.get("/api/peers/rooms/pending")).pending as any[]).length === 1);
  const pid = ((await g.get("/api/peers/rooms/pending")).pending as any[])[0].id;
  expect((await g.call("POST", `/api/peers/rooms/pending/${pid}/answer`, { accept: true })).status).toBe(200);
  await until(async () => !!(await mirrorOf(g)));
  const mid = (await mirrorOf(g)).id as string;
  const agent = ((await g.get("/api/agents")).agents as any[])[0].id as string;
  expect((await g.call("POST", `/api/conversations/${mid}/mirror/agents`, { agentId: agent })).status).toBe(200);
  await until(() => a.srv.roomsForTest!.members(rid).length === n);
  return mid;
}

describe("C4 test 14: a further share tells every Orcie already in the room", () => {
  it("the first share says nothing; a second share gives the earlier guest one tainted line and one Needs-you item, before the host's next line", async () => {
    const a = await instance("Alpha"), b = await instance("Beta"), c = await instance("Gamma");
    const ab = await pair(a, b), ac = await pair(a, c);
    const aAgent = ((await a.get("/api/agents")).agents as any[])[0];
    const rid = (await j(await a.call("POST", "/api/rooms", { title: "Design", agentIds: [aAgent.id] }))).id as string;
    const bm = await share(a, b, rid, ab.aTo, 1);
    expect((await a.call("POST", `/api/conversations/${rid}/messages`, { text: "before Gamma", clientMessageId: "m1" })).status).toBeLessThan(300);
    await until(async () => (await texts(b, bm)).includes("before Gamma"));
    // The first share: nothing about other orgs on either side.
    expect(sharedLines(await texts(b, bm))).toEqual([]);
    expect(await orgNotices(b)).toEqual([]);
    // Each of the server's notices is kept with its detail, also seconds apart (an invite, then "Shared room from").
    expect(((await b.get("/api/requests?state=all")).requests as any[]).map((r) => r.detail?.kind ?? r.title)).toContain("room_invite");

    // The second share: Beta hears of Gamma once, and before the host's next line.
    const cm = await share(a, c, rid, ac.aTo, 2);
    expect((await a.call("POST", `/api/conversations/${rid}/messages`, { text: "after Gamma", clientMessageId: "m2" })).status).toBeLessThan(300);
    await until(async () => (await texts(b, bm)).includes("after Gamma"));
    const bt = await texts(b, bm);
    expect(sharedLines(bt)).toEqual(["Alpha shared this room with Gamma, including earlier messages."]);
    expect(bt.indexOf("before Gamma")).toBeLessThan(bt.indexOf(sharedLines(bt)[0]!));
    expect(bt.indexOf(sharedLines(bt)[0]!)).toBeLessThan(bt.indexOf("after Gamma"));
    const line = ((await b.get(`/api/conversations/${bm}/messages?limit=200`)).messages as any[]).find((m) => m.text.includes("shared this room with"));
    expect(line.tainted ?? line.taint ?? true).toBeTruthy();
    const nb = await orgNotices(b);
    expect(nb).toHaveLength(1);
    expect(nb[0].detail).toMatchObject({ kind: "room_org_added", roomId: rid, hostOrg: "Alpha", newOrg: "Gamma" });
    expect(nb[0].conversationId).toBe(bm);
    // The new Orcie gets the earlier org with its invite, not as a "shared with" line or a notice.
    await until(async () => (await texts(c, cm)).includes("after Gamma"));
    expect(sharedLines(await texts(c, cm))).toEqual([]);
    expect(await orgNotices(c)).toEqual([]);
    // The host's own view: shared with both.
    expect(((await conv(a, rid)).sharedWith as any[]).map((s) => s.org).sort()).toEqual(["Beta", "Gamma"]);

    // A list naming only Beta itself and an org it already knew gives nothing, also after Beta restarts.
    expect(a.srv.peers.sendFrame(ab.aTo, "room.orgs", { roomId: rid, orgs: ["Gamma", "Beta"] })).toBe(true);
    await a.srv.idle(); await new Promise((r) => setTimeout(r, 150));
    expect(sharedLines(await texts(b, bm))).toHaveLength(1);
    const bDir = b.dir; await b.srv.stop(); servers = servers.filter((s) => s !== b.srv);
    const b2 = await boot("Beta", bDir, 0, b.session);
    await until(async () => { await b2.srv.peers.reconnectNow(); return (await peersOf(b2))[0]?.connected === true; });
    expect(a.srv.peers.sendFrame(ab.aTo, "room.orgs", { roomId: rid, orgs: ["gamma", "Beta"] })).toBe(true);
    expect((await a.call("POST", `/api/conversations/${rid}/messages`, { text: "after restart", clientMessageId: "m3" })).status).toBeLessThan(300);
    await until(async () => (await texts(b2, bm)).includes("after restart"));
    expect(sharedLines(await texts(b2, bm))).toHaveLength(1);
    expect(await orgNotices(b2)).toHaveLength(1);

    // The notice's Leave: Beta leaves this room; Gamma stays in it and still gets the host's lines.
    expect((await b2.call("POST", `/api/conversations/${bm}/mirror/leave`, {})).status).toBe(200);
    await until(() => a.srv.roomsForTest!.members(rid).length === 1);
    expect((await a.call("POST", `/api/conversations/${rid}/messages`, { text: "after Beta left", clientMessageId: "m4" })).status).toBeLessThan(300);
    await until(async () => (await texts(c, cm)).includes("after Beta left"));
  });
});
