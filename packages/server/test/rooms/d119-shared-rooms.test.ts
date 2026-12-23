// D119: per-agent "Don't add to shared rooms" over real HTTP and a real pairing. The flag is the owner's PATCH; with it on, the
// agent can't be added to a room shared with us (mirror) or to a room of ours that is shared, and a room it is in can't be
// shared. Turning it on while the agent is in shared rooms is a 409 listing them until the owner confirms; then it leaves each
// one by the same path as Remove. Turning it off re-adds nothing.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dirs: string[] = []; let servers: RunningServer[] = [];
const j = (r: Response) => r.json() as Promise<any>;
async function instance(name: string) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-d119-")); dirs.push(dir);
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, instanceName: name, peerTimers: false, peer: { host: "127.0.0.1", port: 0 } });
  servers.push(srv);
  const { cookie, csrf } = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const get = async (path: string) => j(await call("GET", path));
  const audit = async (kind: string) => ((await get(`/api/audit?kind=${kind}`)).entries as any[]).map((e) => e.detail as string);
  return { srv, dir, call, get, audit };
}
type I = Awaited<ReturnType<typeof instance>>;
beforeEach(() => { dirs = []; servers = []; });
afterEach(async () => { for (const s of servers) await s.stop(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const until = async (f: () => Promise<boolean> | boolean, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error("timed out"); };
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
const agentsOf = async (x: I) => (await x.get("/api/agents")).agents as any[];
const off = (x: I, id: string, leave = false) => x.call("PATCH", `/api/agents/${id}`, { sharedRooms: false, ...(leave ? { confirmLeave: true } : {}) });

describe("D119: Don't add to shared rooms", () => {
  it("the flag: owner PATCH, shown on the agent view as sharedRooms false, off again with true; strict body", async () => {
    const a = await instance("Alpha");
    const [ag] = await agentsOf(a);
    expect(ag.sharedRooms).toBeUndefined();
    const r = await off(a, ag.id);
    expect(r.status).toBe(200);
    expect((await j(r)).sharedRooms).toBe(false);
    expect((await agentsOf(a)).find((x) => x.id === ag.id).sharedRooms).toBe(false);
    expect((await a.audit("agent.profile_changed")).some((d) => d.includes("sharedRooms=false"))).toBe(true);
    expect((await a.call("PATCH", `/api/agents/${ag.id}`, { sharedRooms: true })).status).toBe(200);
    expect((await agentsOf(a)).find((x) => x.id === ag.id).sharedRooms).toBeUndefined();
    expect((await a.call("PATCH", `/api/agents/${ag.id}`, { sharedRooms: "no" })).status).toBe(400);
    expect((await a.call("PATCH", `/api/agents/${ag.id}`, { sharedRooms: true, confirmLeave: true })).status).toBe(400);
    expect((await a.call("PATCH", `/api/agents/${ag.id}`, { confirmLeave: true })).status).toBe(400);
  });

  it("rooms we share: sharing a room it is in, and adding it to a shared room, are 409 agent_not_shareable naming it; unshared rooms are fine", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB } = await pair(a, b);
    const [ag] = await agentsOf(a);
    expect((await off(a, ag.id)).status).toBe(200);
    // A room of ours that isn't shared takes it as before.
    const plain = (await j(await a.call("POST", "/api/rooms", { title: "Plain", agentIds: [ag.id] }))).id as string;
    const s1 = await a.call("POST", `/api/conversations/${plain}/peers`, { peerId: aToB });
    expect(s1.status).toBe(409);
    expect(await j(s1)).toMatchObject({ code: "agent_not_shareable", agent: ag.name });
    expect((await a.get(`/api/conversations/${plain}`)).sharedWith).toBeUndefined();
    // A shared room with no agents of that kind: sharing works; adding the agent then is refused.
    const shared = (await j(await a.call("POST", "/api/rooms", { title: "Shared", agentIds: [] }))).id as string;
    expect((await a.call("POST", `/api/conversations/${shared}/peers`, { peerId: aToB })).status).toBe(200);
    const add = await a.call("POST", `/api/rooms/${shared}/members`, { agentId: ag.id });
    expect(add.status).toBe(409);
    expect(await j(add)).toMatchObject({ code: "agent_not_shareable", agent: ag.name });
    expect((await a.get(`/api/conversations/${shared}`)).memberIds).not.toContain(ag.id);
    // Switched back: the add works.
    expect((await a.call("PATCH", `/api/agents/${ag.id}`, { sharedRooms: true })).status).toBe(200);
    expect((await a.call("POST", `/api/rooms/${shared}/members`, { agentId: ag.id })).status).toBe(200);
  });

  it("agent tools and member adds: a room made without the share (create_room, POST /api/rooms) can't be shared with it in it; a member can't add agents at all", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB } = await pair(a, b);
    const [ag] = await agentsOf(a);
    expect((await off(a, ag.id)).status).toBe(200);
    // HR's create_room and the owner's POST /api/rooms both make a new room through store.createRoom: never shared, so allowed.
    const made = (await j(await a.call("POST", "/api/rooms", { title: "Made", agentIds: [ag.id] }))).id as string;
    expect((await a.get(`/api/conversations/${made}`)).memberIds).toContain(ag.id);
    const r = await a.call("POST", `/api/conversations/${made}/peers`, { peerId: aToB });
    expect(r.status).toBe(409);
    expect((await j(r)).code).toBe("agent_not_shareable");
    // A member (D88a/D116) with send rights in a shared room: adding an agent is the owner's route, so it is refused before D119.
    const shared = (await j(await a.call("POST", "/api/rooms", { title: "Shared", agentIds: [] }))).id as string;
    expect((await a.call("POST", `/api/conversations/${shared}/peers`, { peerId: aToB })).status).toBe(200);
    const token = readFileSync(join(a.dir, "service-token"), "utf8").trim();
    const l = await fetch(`${a.srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email: "mia@example.com" }) });
    const cookie = (l.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    const me = await j(await fetch(`${a.srv.url}/api/session`, { headers: { cookie } }));
    expect((await a.call("PATCH", `/api/people/${me.personId}`, { state: "approved" })).status).toBe(200);
    expect((await a.call("PUT", `/api/people/${me.personId}/access`, { role: "member", canSend: true, rooms: [shared], agents: [] })).status).toBe(200);
    const m = await fetch(`${a.srv.url}/api/rooms/${shared}/members`, { method: "POST", headers: { "content-type": "application/json", cookie, "x-csrf-token": me.csrfToken }, body: JSON.stringify({ agentId: ag.id }) });
    expect([403, 404]).toContain(m.status);
    expect((await a.get(`/api/conversations/${shared}`)).memberIds).not.toContain(ag.id);
  });

  it("rooms shared with us: adding it to a mirror is 409 agent_not_shareable; nothing is sent to the host", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB } = await pair(a, b);
    const rid = (await j(await a.call("POST", "/api/rooms", { title: "Design", agentIds: [] }))).id as string;
    expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToB })).status).toBe(200);
    const mirrorOf = async () => ((await b.get("/api/conversations")).conversations as any[]).find((c) => c.mirror);
    { const G = b; await until(async () => ((await G.get("/api/peers/rooms/pending")).pending as any[]).length === 1); expect((await G.call("POST", `/api/peers/rooms/pending/${((await G.get("/api/peers/rooms/pending")).pending as any[])[0].id}/answer`, { accept: true })).status).toBe(200); }
    await until(async () => !!(await mirrorOf()));
    const mirror = await mirrorOf();
    const [bAgent] = await agentsOf(b);
    expect((await off(b, bAgent.id)).status).toBe(200);
    const r = await b.call("POST", `/api/conversations/${mirror.id}/mirror/agents`, { agentId: bAgent.id });
    expect(r.status).toBe(409);
    expect(await j(r)).toMatchObject({ code: "agent_not_shareable", agent: bAgent.name });
    expect((await b.get(`/api/conversations/${mirror.id}`)).mirror.agents).toEqual([]);
    expect(await a.audit("room.agent_joined")).toEqual([]);
    // An unknown conversation stays the same 404, flag or not.
    expect((await b.call("POST", `/api/conversations/nope/mirror/agents`, { agentId: bAgent.id })).status).toBe(404);
  });

  it("turning it on while in shared rooms: 409 agent_in_shared_rooms listing them, nothing changes; on confirm it leaves each (ours and mirrors) and stays in unshared rooms", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB } = await pair(a, b);
    // B shares a room with A; A's agent joins that mirror. A also shares a room of its own with the agent in it, and has a plain room.
    const bRoom = (await j(await b.call("POST", "/api/rooms", { title: "From Beta", agentIds: [] }))).id as string;
    const bToA = (await peersOf(b))[0].id as string;
    expect((await b.call("POST", `/api/conversations/${bRoom}/peers`, { peerId: bToA })).status).toBe(200);
    const mirrorOf = async () => ((await a.get("/api/conversations")).conversations as any[]).find((c) => c.mirror);
    { const G = a; await until(async () => ((await G.get("/api/peers/rooms/pending")).pending as any[]).length === 1); expect((await G.call("POST", `/api/peers/rooms/pending/${((await G.get("/api/peers/rooms/pending")).pending as any[])[0].id}/answer`, { accept: true })).status).toBe(200); }
    await until(async () => !!(await mirrorOf()));
    const mirror = await mirrorOf();
    const [ag] = await agentsOf(a);
    expect((await a.call("POST", `/api/conversations/${mirror.id}/mirror/agents`, { agentId: ag.id })).status).toBe(200);
    await until(async () => (await b.audit("room.agent_joined")).length === 1);
    const ours = (await j(await a.call("POST", "/api/rooms", { title: "Ours shared", agentIds: [ag.id] }))).id as string;
    // Shared before the flag: allowed then.
    expect((await a.call("POST", `/api/conversations/${ours}/peers`, { peerId: aToB })).status).toBe(200);
    const plain = (await j(await a.call("POST", "/api/rooms", { title: "Plain", agentIds: [ag.id] }))).id as string;

    const r = await off(a, ag.id);
    expect(r.status).toBe(409);
    const body = await j(r);
    expect(body.code).toBe("agent_in_shared_rooms");
    expect(body.rooms.map((x: any) => x.id).sort()).toEqual([mirror.id, ours].sort());
    expect(body.rooms.find((x: any) => x.id === ours).title).toBe("Ours shared");
    expect((await agentsOf(a)).find((x) => x.id === ag.id).sharedRooms).toBeUndefined();
    expect((await a.get(`/api/conversations/${ours}`)).memberIds).toContain(ag.id);

    const ok = await off(a, ag.id, true);
    expect(ok.status).toBe(200);
    expect((await j(ok)).sharedRooms).toBe(false);
    expect((await a.get(`/api/conversations/${ours}`)).memberIds).not.toContain(ag.id);
    expect((await a.get(`/api/conversations/${mirror.id}`)).mirror.agents).toEqual([]);
    expect((await a.get(`/api/conversations/${plain}`)).memberIds).toContain(ag.id);
    expect(await a.audit("room.member_removed")).toEqual([ours]);
    // The host (B) sees it leave, as with Remove.
    await until(async () => (await b.audit("room.agent_left")).length + (await b.audit("room.agent_removed")).length >= 1);
    // Off again re-adds nothing.
    expect((await a.call("PATCH", `/api/agents/${ag.id}`, { sharedRooms: true })).status).toBe(200);
    expect((await a.get(`/api/conversations/${ours}`)).memberIds).not.toContain(ag.id);
    expect((await a.get(`/api/conversations/${mirror.id}`)).mirror.agents).toEqual([]);
  });
});
