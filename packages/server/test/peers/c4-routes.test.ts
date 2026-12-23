// C4 release 1, the owner's routes (room-views.ts) over real HTTP and a real pairing: owner only with 2FA and CSRF, the same 404 for
// anything not the owner's, share sends room.invite to the pairing, and the owner's room view carries sharedWith; members never do.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";

// #2872 [automapal-orcie-be-3]: two real servers per test; under a parallel release run these took 22–48 s, past the 20 s default.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
let dirs: string[] = []; let servers: RunningServer[] = [];
const j = (r: Response) => r.json() as Promise<any>;
async function instance(name: string, enroll = true) {
  const dir = mkdtempSync(join(process.env["TMPDIR"] ?? tmpdir(), "orcie-c4r-")); dirs.push(dir);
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
const until = async (f: () => Promise<boolean> | boolean, ms = 20_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error("timed out"); };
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

describe("C4 routes", () => {
  it("share sends room.invite over the pairing; the owner's view lists the share; a second share is 409", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB } = await pair(a, b);
    const rid = await room(a);
    const r = await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToB });
    expect(r.status).toBe(200);
    expect((await j(r)).sharedWith).toEqual([{ peerId: aToB, org: "Beta" }]);
    // B got the room.invite: a read-only mirror of "Design" from Alpha, with no agents yet.
    const mirrorOf = async () => ((await b.get("/api/conversations")).conversations as any[]).find((c) => c.mirror);
    // #198: the invite waits for Beta's owner; accepting it makes the mirror.
    await until(async () => ((await b.get("/api/peers/rooms/pending")).pending as any[]).length === 1);
    expect((await b.call("POST", `/api/peers/rooms/pending/${((await b.get("/api/peers/rooms/pending")).pending as any[])[0].id}/answer`, { accept: true })).status).toBe(200);
    await until(async () => !!(await mirrorOf()));
    const mb = await mirrorOf();
    expect(mb.title).toBe("Design");
    expect(mb.mirror).toMatchObject({ hostOrg: "Alpha", state: "active", agents: [] });
    expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToB })).status).toBe(409);
    expect((await a.get(`/api/conversations/${rid}`)).sharedWith).toEqual([{ peerId: aToB, org: "Beta" }]);
    // Stop sharing: final, and the view drops it.
    expect((await a.call("DELETE", `/api/conversations/${rid}/peers/${aToB}`)).status).toBe(200);
    expect((await a.get(`/api/conversations/${rid}`)).sharedWith).toBeUndefined();
    expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToB })).status).toBe(409);
  });

  it("the same 404 for an unknown room, an unknown pairing, a DM, an unknown agent and a conversation that isn't a mirror", async () => {
    const a = await instance("Alpha");
    const rid = await room(a);
    const dm = ((await a.get("/api/conversations")).conversations as any[]).find((c) => c.kind === "owner-dm")?.id ?? "nope";
    const bodies: Array<[string, string, unknown?]> = [
      ["POST", `/api/conversations/nope/peers`, { peerId: "peer_x" }],
      ["POST", `/api/conversations/${rid}/peers`, { peerId: "peer_x" }],
      ["POST", `/api/conversations/${dm}/peers`, { peerId: "peer_x" }],
      ["DELETE", `/api/conversations/${rid}/peers/peer_x`],
      ["DELETE", `/api/conversations/${rid}/remote-members/peer_x/a1`],
      ["POST", `/api/conversations/${rid}/mirror/agents`, { agentId: "a1" }],
      ["DELETE", `/api/conversations/${rid}/mirror/agents/a1`],
      ["POST", `/api/conversations/${rid}/mirror/leave`, {}],
    ];
    for (const [m, p, body] of bodies) {
      const r = await a.call(m, p, body);
      expect(r.status, `${m} ${p}`).toBe(404);
      expect(await j(r), `${m} ${p}`).toEqual({ error: "not_found" });
    }
  });

  it("strict bodies: an extra key or a bad id is a 400", async () => {
    const a = await instance("Alpha");
    const rid = await room(a);
    expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: "p", org: "x" })).status).toBe(400);
    expect((await a.call("POST", `/api/conversations/${rid}/peers`, {})).status).toBe(400);
    expect((await a.call("POST", `/api/conversations/${rid}/mirror/agents`, { agentId: "a", name: "x" })).status).toBe(400);
    expect((await a.call("POST", `/api/conversations/${rid}/mirror/leave`, { now: true })).status).toBe(400);
  });

  it("D94: an owner with no code set up is not asked for two-step; a request without the CSRF token is refused", async () => {
    const a = await instance("Alpha", false);
    const rid = await room(a);
    const r = await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: "peer_x" });
    expect(r.status).not.toBe(403);
    expect((await j(r)).code).not.toBe("2fa_required");
    const b = await instance("Beta");
    const rb = await room(b);
    const noCsrf = await b.call("POST", `/api/conversations/${rb}/peers`, { peerId: "peer_x" }, { "x-csrf-token": "" });
    expect(noCsrf.status).toBe(403);
  });

  it("a member gets 404 on every C4 route, and a member's view never carries sharedWith", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB } = await pair(a, b);
    const rid = await room(a);
    expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToB })).status).toBe(200);
    const token = readFileSync(join(a.dir, "service-token"), "utf8").trim();
    const l = await fetch(`${a.srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email: "mia@example.com" }) });
    const cookie = (l.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    const me = await j(await fetch(`${a.srv.url}/api/session`, { headers: { cookie } }));
    const csrf = me.csrfToken as string;
    expect((await a.call("PATCH", `/api/people/${me.personId}`, { state: "approved" })).status).toBe(200);
    expect((await a.call("PUT", `/api/people/${me.personId}/access`, { role: "member", canSend: true, rooms: [rid], agents: [] })).status).toBe(200);
    const m = (method: string, path: string, body?: unknown) => fetch(`${a.srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    expect((await m("POST", `/api/conversations/${rid}/peers`, { peerId: aToB })).status).toBe(404);
    expect((await m("DELETE", `/api/conversations/${rid}/peers/${aToB}`)).status).toBe(404);
    expect((await m("POST", `/api/conversations/${rid}/mirror/leave`, {})).status).toBe(404);
    const v = await j(await m("GET", `/api/conversations/${rid}`));
    expect(v.id).toBe(rid);
    expect(v.sharedWith).toBeUndefined(); expect(v.remoteMembers).toBeUndefined(); expect(JSON.stringify(v)).not.toContain(aToB);
  });
  it("a member granted another Orcie's mirror still can't list, read, post in or search it (QA)", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB } = await pair(a, b);
    const rid = await room(a);
    expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToB })).status).toBe(200);
    const mirrorOf = async () => ((await b.get("/api/conversations")).conversations as any[]).find((c) => c.mirror);
    // #198: the invite waits for Beta's owner; accepting it makes the mirror.
    await until(async () => ((await b.get("/api/peers/rooms/pending")).pending as any[]).length === 1);
    expect((await b.call("POST", `/api/peers/rooms/pending/${((await b.get("/api/peers/rooms/pending")).pending as any[])[0].id}/answer`, { accept: true })).status).toBe(200);
    await until(async () => !!(await mirrorOf()));
    const mid = (await mirrorOf()).id as string;
    expect((await a.call("POST", `/api/conversations/${rid}/messages`, { text: "zebraquartz from the host", clientMessageId: "q1" })).status).toBeLessThan(300);
    await until(async () => JSON.stringify(await b.get(`/api/conversations/${mid}/messages`)).includes("zebraquartz"));
    const token = readFileSync(join(b.dir, "service-token"), "utf8").trim();
    const l = await fetch(`${b.srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email: "mia@example.com" }) });
    const cookie = (l.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    const me = await j(await fetch(`${b.srv.url}/api/session`, { headers: { cookie } }));
    const csrf = me.csrfToken as string;
    expect((await b.call("PATCH", `/api/people/${me.personId}`, { state: "approved" })).status).toBe(200);
    // The owner grants the mirror's id (by mistake, or because the access route accepts any room id): the grant must not open it.
    const g = await b.call("PUT", `/api/people/${me.personId}/access`, { role: "member", canSend: true, rooms: [mid], agents: [] });
    expect([200, 400, 404]).toContain(g.status);
    const m = (method: string, path: string, body?: unknown) => fetch(`${b.srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const list = await j(await m("GET", "/api/conversations"));
    expect(JSON.stringify(list)).not.toContain(mid);
    expect((await m("GET", `/api/conversations/${mid}`)).status).toBe(404);
    expect((await m("GET", `/api/conversations/${mid}/messages`)).status).toBe(404);
    expect((await m("POST", `/api/conversations/${mid}/messages`, { text: "hi", clientMessageId: "q2" })).status).toBe(404);
    const found = await m("GET", `/api/search?q=zebraquartz`);
    expect(JSON.stringify(await found.json().catch(() => ({})))).not.toContain("zebraquartz");
  });
  it("owner #617: an active mirror can't be deleted; after Leave it archives, unarchives and deletes like a room, and the room is never shared again", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB } = await pair(a, b);
    const rid = await room(a);
    expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToB })).status).toBe(200);
    const mirrorOf = async () => ((await b.get("/api/conversations")).conversations as any[]).find((c) => c.mirror);
    await until(async () => ((await b.get("/api/peers/rooms/pending")).pending as any[]).length === 1);
    expect((await b.call("POST", `/api/peers/rooms/pending/${((await b.get("/api/peers/rooms/pending")).pending as any[])[0].id}/answer`, { accept: true })).status).toBe(200);
    await until(async () => !!(await mirrorOf()));
    const mid = (await mirrorOf()).id as string;
    expect((await b.call("PATCH", `/api/rooms/${mid}`, { archived: true })).status).toBe(200);
    expect((await b.call("DELETE", `/api/rooms/${mid}`)).status).toBe(409); // still active: leave first
    expect((await b.call("PATCH", `/api/rooms/${mid}`, { archived: false })).status).toBe(200);
    expect((await b.call("POST", `/api/conversations/${mid}/mirror/leave`, {})).status).toBe(200);
    expect((await mirrorOf()).mirror.state).toBe("ended");
    expect((await b.call("PATCH", `/api/rooms/${mid}`, { archived: true })).status).toBe(200);
    expect((await b.get(`/api/conversations/${mid}`)).archived).toBe(true);
    expect((await b.call("PATCH", `/api/rooms/${mid}`, { archived: false })).status).toBe(200);
    expect((await b.call("DELETE", `/api/rooms/${mid}`)).status).toBe(409); // not archived
    expect((await b.call("PATCH", `/api/rooms/${mid}`, { archived: true })).status).toBe(200);
    expect((await b.call("DELETE", `/api/rooms/${mid}`)).status).toBe(204);
    expect(await mirrorOf()).toBeUndefined();
    // The tombstone stays: a second share of the same room is still refused, so no invite waits for Beta.
    expect((await a.call("DELETE", `/api/conversations/${rid}/peers/${aToB}`)).status).toBeLessThan(500);
    await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToB });
    await new Promise((r) => setTimeout(r, 200));
    expect(((await b.get("/api/peers/rooms/pending")).pending as any[]).length).toBe(0);
  });
});

