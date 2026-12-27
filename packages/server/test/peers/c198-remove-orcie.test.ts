// #198: DELETE /api/conversations/:id/orcies/:peerId. (Shared harness copied from) c4-routes: the owner's routes (room-views.ts) over real HTTP and a real pairing: owner only with 2FA and CSRF, the same 404 for
// anything not the owner's, share sends room.invite to the pairing, and the owner's room view carries sharedWith; members never do.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dirs: string[] = []; let servers: RunningServer[] = [];
const j = (r: Response) => r.json() as Promise<any>;
async function instance(name: string, enroll = true) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-c4r-")); dirs.push(dir);
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, instanceName: name, peerTimers: false, peer: { host: "127.0.0.1", port: 0 } });
  servers.push(srv);
  const { cookie, csrf } = await ownerSession(srv.url, dir, enroll);
  const call = (method: string, path: string, body?: unknown, h: Record<string, string> = {}) =>
    fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf, ...h }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const get = async (path: string) => j(await call("GET", path));
  return { srv, dir, call, get };
}
type I = Awaited<ReturnType<typeof instance>>;
beforeEach(() => { dirs = []; servers = []; });
afterEach(async () => { for (const s of servers) await s.stop(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const until = async (f: () => Promise<boolean> | boolean, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error("timed out"); };
const peersOf = async (x: I) => (await x.get("/api/peers")).peers as any[];
async function pair(a: I, b: I) {
  const code = await j(await a.call("POST", "/api/peers/codes", {}));
  expect((await b.call("POST", "/api/peers/accept", { code: code.code })).status).toBe(200);
  await until(async () => (await peersOf(a)).length === 1 && (await peersOf(a))[0].connected === true);
  const pa = (await peersOf(a))[0], pb = (await peersOf(b))[0];
  await a.call("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint });
  await b.call("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint });
  await until(async () => (await peersOf(a))[0].state === "active" && (await peersOf(b))[0].state === "active");
  return { aToB: pa.id as string, bToA: pb.id as string };
}
async function room(x: I, title = "Design") {
  const agents = (await x.get("/api/agents")).agents as any[];
  const r = await x.call("POST", "/api/rooms", { title, agentIds: agents.length ? [agents[0].id] : [] });
  return (await j(r)).id as string;
}

describe("DELETE /api/conversations/:id/orcies/:peerId", () => {
  it("removes the Orcie for good: the guest's mirror ends, the view drops it, the audit says so, and it can't be re-shared", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB, bToA } = await pair(a, b);
    const rid = await room(a);
    expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToB })).status).toBe(200);
    await until(async () => ((await b.get("/api/peers/rooms/pending")).pending as any[]).length === 1);
    const pid = ((await b.get("/api/peers/rooms/pending")).pending as any[])[0].id;
    expect((await b.call("POST", `/api/peers/rooms/pending/${pid}/answer`, { accept: true })).status).toBe(200);
    const mirrorOf = async () => ((await b.get("/api/conversations")).conversations as any[]).find((c) => c.mirror);
    await until(async () => !!(await mirrorOf()));
    const mirrorId = (await mirrorOf()).id as string;
    const onMirror = await b.call("DELETE", `/api/conversations/${mirrorId}/orcies/${bToA}`); // the guest is not the host
    expect(onMirror.status).toBe(404); expect(await j(onMirror)).toEqual({ error: "not_found" });
    expect((await mirrorOf())?.mirror?.state).toBe("active");
    expect((await a.call("DELETE", `/api/conversations/${rid}/orcies/${aToB}`)).status).toBe(200);
    expect((await a.get(`/api/conversations/${rid}`)).sharedWith).toBeUndefined();
    await until(async () => (await mirrorOf())?.mirror?.state !== "active");
    // The guest is told it was removed (not that the room ended): the same notice as the older peer removal.
    expect((await mirrorOf()).mirror.ended).toBe("removed");
    expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToB })).status).toBe(409);
    expect((await a.call("DELETE", `/api/conversations/${rid}/orcies/${aToB}`)).status).toBe(404); // already gone
    const removed = ((await a.get("/api/audit?kind=room.peer_removed")).entries as any[]).map((e) => e.detail as string);
    expect(removed).toEqual([`room ${rid}: pairing ${aToB} removed`]);
  });

  it("refuses with the same 404: unknown room, Orcie not in the room, a DM, a bad id", async () => {
    const a = await instance("Alpha");
    const rid = await room(a);
    const dm = ((await a.get("/api/conversations")).conversations as any[]).find((c) => c.kind === "owner-dm")?.id ?? "nope";
    for (const p of [`/api/conversations/nope/orcies/peer_x`, `/api/conversations/${rid}/orcies/peer_x`, `/api/conversations/${dm}/orcies/peer_x`, `/api/conversations/${rid}/orcies/${"x".repeat(300)}`]) {
      const r = await a.call("DELETE", p);
      expect(r.status, p).toBe(404);
      expect(await j(r), p).toEqual({ error: "not_found" });
    }
  });

  it("a request without the CSRF token is refused", async () => {
    const a = await instance("Alpha");
    const rid = await room(a);
    expect((await a.call("DELETE", `/api/conversations/${rid}/orcies/peer_x`, undefined, { "x-csrf-token": "" })).status).toBe(403);
  });

  it("a member gets 404 and learns nothing", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB } = await pair(a, b);
    const rid = await room(a);
    expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToB })).status).toBe(200);
    const token = readFileSync(join(a.dir, "service-token"), "utf8").trim();
    const l = await fetch(`${a.srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email: "mia@example.com" }) });
    const cookie = (l.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    const me = await j(await fetch(`${a.srv.url}/api/session`, { headers: { cookie } }));
    expect((await a.call("PATCH", `/api/people/${me.personId}`, { state: "approved" })).status).toBe(200);
    expect((await a.call("PUT", `/api/people/${me.personId}/access`, { role: "member", canSend: true, rooms: [rid], agents: [] })).status).toBe(200);
    const r = await fetch(`${a.srv.url}/api/conversations/${rid}/orcies/${aToB}`, { method: "DELETE", headers: { cookie, "x-csrf-token": me.csrfToken } });
    expect(r.status).toBe(404);
    expect((await a.get(`/api/conversations/${rid}`)).sharedWith).toEqual([{ peerId: aToB, org: "Beta" }]);
  });
});
