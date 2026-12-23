// Trust per room (owner's request #87, option C): the owner marks a room as trusted, so what its people say there no longer limits her agents
// elsewhere (D93). Routes: owner only, CSRF, audited; a new voice in the room ends the trust. The taint rules themselves are in routing.test.ts.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dirs: string[] = []; let servers: RunningServer[] = [];
const j = (r: Response) => r.json() as Promise<any>;
type S = { cookie: string; csrf: string };
async function instance(name: string, enroll = true) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-trust-")); dirs.push(dir);
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, instanceName: name, peerTimers: false, peer: { host: "127.0.0.1", port: 0 } });
  servers.push(srv);
  const o = await ownerSession(srv.url, dir, enroll);
  const callAs = (s: S, method: string, path: string, body?: unknown, h: Record<string, string> = {}) =>
    fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, ...(h["x-csrf-token"] === "" ? {} : { "x-csrf-token": s.csrf }), ...h }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const call = (method: string, path: string, body?: unknown, h: Record<string, string> = {}) => callAs(o, method, path, body, h);
  const get = async (path: string) => j(await call("GET", path));
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const login = async (email: string): Promise<S> => {
    const l = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email }) });
    const cookie = (l.headers.get("set-cookie") ?? "").split(";")[0]!;
    return { cookie, csrf: ((await (await fetch(`${srv.url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string }).csrfToken };
  };
  const audits = async () => ((await get("/api/audit")).entries as Array<{ kind: string; detail: string }>);
  const room = async (title = "Ops") => (await j(await call("POST", "/api/rooms", { title, agentIds: [] }))).id as string;
  return { srv, dir, call, callAs, get, login, audits, room };
}
type I = Awaited<ReturnType<typeof instance>>;
beforeEach(() => { dirs = []; servers = []; });
afterEach(async () => { for (const s of servers) await s.stop(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const until = async (f: () => Promise<boolean> | boolean, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error("timed out"); };
const personId = async (x: I, email: string) => ((await x.get("/api/people")).people as Array<{ id: string; email: string }>).find((p) => p.email === email)!.id;
/** A signed-in person the owner approves with `role` and `rooms`. */
async function member(x: I, email: string, rooms: string[] = [], canSend = false) {
  const s = await x.login(email);
  const id = await personId(x, email);
  expect((await x.call("POST", `/api/people/${id}/approve`, { role: "member", canSend, rooms })).status).toBe(200);
  return { s, id };
}
const trusted = async (x: I, room: string) => (await x.get(`/api/conversations/${room}`)).trusted;
const ended = async (x: I) => (await x.audits()).filter((e) => e.kind === "room.trust_cleared").map((e) => e.detail).reverse(); // oldest first

describe("Trust: the route", () => {
  it("the owner trusts and untrusts a room; the view says so, the audit has a row for each, and doing either twice is harmless", async () => {
    const x = await instance("Alpha"); const room = await x.room();
    expect(await trusted(x, room)).toBeFalsy();
    const on = await x.call("PUT", `/api/rooms/${room}/trust`, {});
    expect([on.status, await j(on)]).toEqual([200, { trusted: true }]);
    expect(await trusted(x, room)).toBe(true);
    expect((await x.call("PUT", `/api/rooms/${room}/trust`, {})).status).toBe(200);
    const off = await x.call("DELETE", `/api/rooms/${room}/trust`, {});
    expect([off.status, await j(off)]).toEqual([200, { trusted: false }]);
    expect(await trusted(x, room)).toBeFalsy();
    const kinds = (await x.audits()).map((e) => e.kind);
    expect(kinds.filter((k) => k === "room.trusted")).toHaveLength(1);
    expect(kinds.filter((k) => k === "room.untrusted")).toHaveLength(1);
    expect((await x.audits()).filter((e) => e.kind === "access.sensitive").map((e) => e.detail)).toEqual(["room_trusted room Ops"]);
  });

  it("CSRF is required, and the body must be {}", async () => {
    const x = await instance("Alpha"); const room = await x.room();
    expect((await x.call("PUT", `/api/rooms/${room}/trust`, {}, { "x-csrf-token": "" })).status).toBe(403);
    expect((await x.call("PUT", `/api/rooms/${room}/trust`, { trusted: true })).status).toBe(400);
    expect(await trusted(x, room)).toBeFalsy();
  });

  it("members and viewers get 404 on both verbs and never see the state, even on a trusted room", async () => {
    const x = await instance("Alpha"); const room = await x.room();
    const mia = await member(x, "mia@example.com", [room], true);
    expect((await x.call("PUT", `/api/rooms/${room}/trust`, {})).status).toBe(200);
    for (const m of ["PUT", "DELETE"]) expect((await x.callAs(mia.s, m, `/api/rooms/${room}/trust`, {})).status).toBe(404);
    expect(await trusted(x, room)).toBe(true); // her attempt changed nothing
    const view = await j(await x.callAs(mia.s, "GET", `/api/conversations/${room}`));
    expect(view.id).toBe(room);
    expect(JSON.stringify(view)).not.toMatch(/trusted/i);
    expect(JSON.stringify(await j(await x.callAs(mia.s, "GET", "/api/conversations")))).not.toMatch(/trusted/i);
  });

  it("an unknown id and a direct message are 404 and change nothing", async () => {
    const x = await instance("Alpha");
    const dm = ((await x.get("/api/conversations")).conversations as any[]).find((c) => c.kind === "owner-dm")?.id ?? "nope";
    for (const id of ["nope", dm]) for (const m of ["PUT", "DELETE"]) expect([id, (await x.call(m, `/api/rooms/${id}/trust`, {})).status]).toEqual([id, 404]);
    expect((await x.audits()).filter((e) => e.kind.startsWith("room.trust"))).toEqual([]);
  });

  it("a room that is only a mirror of another Orcie's room cannot be trusted (mutation: trust a mirror)", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const code = await j(await a.call("POST", "/api/peers/codes", {}));
    expect((await b.call("POST", "/api/peers/accept", { code: code.code })).status).toBe(200);
    const peers = async (x: I) => (await x.get("/api/peers")).peers as any[];
    await until(async () => (await peers(a)).length === 1 && (await peers(a))[0].connected === true);
    const pa = (await peers(a))[0], pb = (await peers(b))[0];
    await a.call("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint });
    await b.call("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint });
    await until(async () => (await peers(a))[0].state === "active" && (await peers(b))[0].state === "active");
    const room = await a.room("Design");
    await a.call("PUT", `/api/rooms/${room}/trust`, {});
    expect(await trusted(a, room)).toBe(true);
    // Sharing the room with another Orcie is a new voice: the trust ends, audited (peer_added).
    expect((await a.call("POST", `/api/conversations/${room}/peers`, { peerId: pa.id })).status).toBe(200);
    expect(await trusted(a, room)).toBeFalsy();
    expect(await ended(a)).toEqual([`${room}: peer_added`]);
    const mirror = async () => ((await b.get("/api/conversations")).conversations as any[]).find((c) => c.mirror);
    { const G = b; await until(async () => ((await G.get("/api/peers/rooms/pending")).pending as any[]).length === 1); expect((await G.call("POST", `/api/peers/rooms/pending/${((await G.get("/api/peers/rooms/pending")).pending as any[])[0].id}/answer`, { accept: true })).status).toBe(200); }
    await until(async () => !!(await mirror()));
    const mid = (await mirror()).id as string;
    for (const m of ["PUT", "DELETE"]) expect((await b.call(m, `/api/rooms/${mid}/trust`, {})).status).toBe(404);
    expect((await mirror()).trusted).toBeFalsy();
  });
});

describe("Trust: a new voice in the room ends it, audited (mutation: skip the clear)", () => {
  it("giving a person the room (room_granted) ends the trust; so does letting a person who has it post (can_send_granted)", async () => {
    const x = await instance("Alpha"); const room = await x.room(); const other = await x.room("Other");
    const mia = await member(x, "mia@example.com", []);
    await x.call("PUT", `/api/rooms/${room}/trust`, {}); await x.call("PUT", `/api/rooms/${other}/trust`, {});
    expect((await x.call("PUT", `/api/people/${mia.id}/access`, { role: "member", canSend: false, rooms: [room] })).status).toBe(200);
    expect(await trusted(x, room)).toBeFalsy();
    expect(await trusted(x, other)).toBe(true); // only the room that changed
    expect(await ended(x)).toEqual([`${room}: room_granted`]);
    await x.call("PUT", `/api/rooms/${room}/trust`, {});
    expect((await x.call("PUT", `/api/people/${mia.id}/access`, { role: "member", canSend: true, rooms: [room] })).status).toBe(200);
    expect(await trusted(x, room)).toBeFalsy();
    expect(await ended(x)).toEqual([`${room}: room_granted`, `${room}: can_send_granted`]);
  });

  it("approving a pending person into the room ends the trust; taking access away does not", async () => {
    const x = await instance("Alpha"); const room = await x.room();
    const mia = await member(x, "mia@example.com", [], false);
    await x.call("PUT", `/api/rooms/${room}/trust`, {});
    expect((await x.call("PUT", `/api/people/${mia.id}/access`, { role: "viewer", canSend: false, rooms: [] })).status).toBe(200);
    expect(await trusted(x, room)).toBe(true);
    expect((await x.call("PUT", `/api/people/${mia.id}/access`, { role: "viewer", canSend: false, rooms: [room] })).status).toBe(200);
    expect(await trusted(x, room)).toBeFalsy();
  });

  it("adding an external agent ends the trust (it speaks for whoever runs it); adding the owner's own local agent does not (mutation: skip the clear)", async () => {
    const x = await instance("Alpha"); const room = await x.room();
    const ext = (await j(await x.call("POST", "/api/agents/external", { name: "Remote Rex" }))).agent.id as string;
    const local = ((await x.get("/api/agents")).agents as any[]).find((a) => a.kind !== "external")?.id as string;
    await x.call("PUT", `/api/rooms/${room}/trust`, {});
    expect((await x.call("POST", `/api/rooms/${room}/members`, { agentId: local })).status).toBe(200);
    expect(await trusted(x, room)).toBe(true);
    expect(await ended(x)).toEqual([]);
    expect((await x.call("POST", `/api/rooms/${room}/members`, { agentId: ext })).status).toBe(200);
    expect(await trusted(x, room)).toBeFalsy();
    expect(await ended(x)).toEqual([`${room}: external_agent_added`]);
  });

  it("trusting from a new device raises the Needs-you notice 'room_trusted' with the room's name", async () => {
    const x = await instance("Alpha", false); const room = await x.room();
    const l = await fetch(`${x.srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(x.dir, "service-token"), "utf8").trim()}`, "user-agent": "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36" }, body: JSON.stringify({ as: "owner" }) });
    const cookie = (l.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    const csrf = ((await (await fetch(`${x.srv.url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string }).csrfToken;
    expect((await x.callAs({ cookie, csrf }, "PUT", `/api/rooms/${room}/trust`, {})).status).toBe(200);
    const n = ((await x.get("/api/notices")).notices as any[]).filter((v) => v.action === "room_trusted");
    expect(n).toEqual([expect.objectContaining({ type: "access.unusual_device", action: "room_trusted", room: "Ops", roomId: room })]);
  });
});
