// D111 over a real pairing (Author: automapal-backend-dev): a guest agent with the same name as a host agent. The host posts a
// one-line hint, a plain @name is the sender's own Orcie's agent, @name@<orcie> is the other one's.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteCloud } from "../../src/adapters/sqlite-cloud.js";

let dirs: string[] = []; let servers: RunningServer[] = [];
const clock = { now: () => new Date(Date.parse("2026-12-04T12:00:00Z")) };
const j = (r: Response) => r.json() as Promise<any>;
async function instance(name?: string, cloudName?: string) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-d111-")); dirs.push(dir);
  if (cloudName) { const c = openSqliteCloud(dir); c.setNameState({ ...c.nameState(), active: cloudName }); c.close(); }
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, clock, ...(name !== undefined ? { instanceName: name } : {}), peerTimers: false, peer: { host: "127.0.0.1", port: 0 },
    // D146: no loop guard, so the default "echo: <text>" replies would echo @mentions back and forth forever.
    fakeScript: Array.from({ length: 100 }, () => "Here is my part.") });
  servers.push(srv);
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const csrf = (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken as string;
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const get = async (path: string) => j(await call("GET", path));
  return { srv, call, get };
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

describe("D111 duplicate names in a shared room", () => {
  it("hint on join, host wake by @name vs @name@<guest>, guest post by @name vs @name@<host>", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB, bToA } = await pair(a, b);
    const ours = a.srv.store.agents()[0]!;
    const r = a.srv.store.createRoom({ title: "Plan", agentIds: [ours.id] }); if (r === "no-agent") throw new Error("room");
    const shared = r.id;
    a.srv.roomsForTest!.share(shared, aToB);
    const got: any[] = [];
    b.srv.roomsForTest!.guest.isMirror = (roomId, peerId) => peerId === bToA && roomId === shared;
    b.srv.roomsForTest!.guest.msg = (m: any) => { got.push(m); };
    const msgs = async () => ((await a.get(`/api/conversations/${shared}/messages`)).messages ?? []) as any[];
    // A guest agent with our agent's name (other case) joins: the room says so once, tainted (it names the other Orcie).
    b.srv.roomsForTest!.link().sendAgents(bToA, shared, { add: [{ agentId: "twin", displayName: ours.name.toUpperCase() }] });
    const hint = `Two agents are named ${ours.name.toUpperCase()}. @${ours.name.toUpperCase()} means yours; use @${ours.name.toUpperCase()}@Beta for theirs.`;
    await until(async () => (await msgs()).some((m) => m.text === hint));
    expect((await msgs()).filter((m) => m.text === hint).map((m) => [m.senderRole, m.tainted])).toEqual([["system", true]]);
    expect((await a.get(`/api/conversations/${shared}`)).selfOrg).toBe("Alpha");
    // The host owner's plain @name: our agent answers, the guest's twin is not woken there.
    await a.call("POST", `/api/conversations/${shared}/messages`, { text: `@${ours.name} plain`, clientMessageId: "o1" });
    await until(() => got.some((g) => g.text === `@${ours.name} plain`));
    expect(got.find((g) => g.text === `@${ours.name} plain`).wake).toEqual([]);
    await until(async () => (await msgs()).some((m) => m.senderId === ours.id)); // our agent answered
    // @name@Beta: the twin is woken; ours is not asked and not woken as the room's front agent either (D106 names someone).
    await a.srv.idle();
    const ourCount = async () => (await msgs()).filter((m) => m.senderId === ours.id).length;
    const n0 = await ourCount();
    await a.call("POST", `/api/conversations/${shared}/messages`, { text: `@${ours.name}@Beta qualified`, clientMessageId: "o2" });
    await until(() => got.some((g) => g.text === `@${ours.name}@Beta qualified`));
    expect(got.find((g) => g.text === `@${ours.name}@Beta qualified`).wake).toEqual(["twin"]);
    await a.srv.idle(); await new Promise((x) => setTimeout(x, 200)); await a.srv.idle();
    expect(await ourCount()).toBe(n0);
    // The guest owner's plain @name means its own twin: our agent stays quiet. @name@Alpha reaches ours.
    const send = (postId: string, text: string) => b.srv.peers.sendFrame(bToA, "room.post", { roomId: shared, postId, text });
    const ourReplies = async () => (await msgs()).filter((m) => m.senderId === ours.id).length;
    await a.srv.idle();
    const before = await ourReplies();
    send("p1", `@${ours.name} from beta`);
    await until(async () => (await msgs()).some((m) => m.text === `@${ours.name} from beta`));
    await a.srv.idle(); await new Promise((x) => setTimeout(x, 200)); await a.srv.idle();
    expect(await ourReplies()).toBe(before);
    send("p2", `@${ours.name}@Alpha from beta`);
    await until(async () => (await ourReplies()) === before + 1);
  });
  it("no instance name (a cloud name only): no selfOrg, the label a peer holds (\"Orcie (peer)\") still names ours; selfOrg on a mirror; the hint on a local add", async () => {
    const a = await instance(undefined, "acmecloud"), b = await instance("Beta");
    const { aToB, bToA } = await pair(a, b);
    const ours = a.srv.store.agents()[0]!;
    const rid = (await j(await a.call("POST", "/api/rooms", { title: "Plan", agentIds: [ours.id] }))).id as string;
    expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToB })).status).toBe(200);
    // The guest's mirror: it shows our label as the guest stores it, and its own selfOrg.
    const mirrorOf = async () => ((await b.get("/api/conversations")).conversations as any[]).find((c) => c.mirror);
    { const G = b; await until(async () => ((await G.get("/api/peers/rooms/pending")).pending as any[]).length === 1); expect((await G.call("POST", `/api/peers/rooms/pending/${((await G.get("/api/peers/rooms/pending")).pending as any[])[0].id}/answer`, { accept: true })).status).toBe(200); }
    await until(async () => !!(await mirrorOf()));
    expect((await mirrorOf()).mirror.hostOrg).toBe("Orcie (peer)");
    expect((await mirrorOf()).selfOrg).toBe("Beta");
    // Our shared room's view: no instance name, so no selfOrg (never the bare fallback).
    const view = await a.get(`/api/conversations/${rid}`);
    expect(view.sharedWith).toHaveLength(1);
    expect("selfOrg" in view).toBe(false);
    // A same-named guest agent makes our Kim qualified-only for the guest's posts; the label the guest holds for us reaches it.
    // (Kim is not the room's front agent, so a post that asks nobody would not wake it either.)
    const kim = (await j(await a.call("POST", "/api/agents", { name: "Kim", providerId: "fake" }))).id as string;
    expect((await a.call("POST", `/api/rooms/${rid}/members`, { agentId: kim })).status).toBe(200);
    const link = b.srv.roomsForTest!.link();
    link.sendAgents(bToA, rid, { add: [{ agentId: "twin", displayName: "Kim" }] });
    const msgs = async () => ((await a.get(`/api/conversations/${rid}/messages`)).messages ?? []) as any[];
    await until(async () => (await msgs()).some((m) => /^Two agents are named Kim/.test(m.text)));
    const kimReplies = async () => (await msgs()).filter((m) => m.senderId === kim).length;
    const settle = async () => { await a.srv.idle(); await new Promise((x) => setTimeout(x, 200)); await a.srv.idle(); };
    await settle();
    const before = await kimReplies();
    b.srv.peers.sendFrame(bToA, "room.post", { roomId: rid, postId: "q0", text: "@Kim yours" });
    await until(async () => (await msgs()).some((m) => m.text === "@Kim yours"));
    await settle();
    expect(await kimReplies()).toBe(before);
    b.srv.peers.sendFrame(bToA, "room.post", { roomId: rid, postId: "q1", text: "@Kim@Orcie (peer) over to you" });
    await until(async () => (await kimReplies()) > before);
    await settle();
    const mid = await kimReplies();
    b.srv.peers.sendFrame(bToA, "room.post", { roomId: rid, postId: "q2", text: "@Kim@Orcie and you" });
    await until(async () => (await kimReplies()) > mid);
    // A guest agent "Zed" is in the room; adding our own Zed posts the hint naming the guest's Orcie.
    link.sendAgents(bToA, rid, { add: [{ agentId: "zed", displayName: "Zed" }] });
    await until(async () => (await msgs()).some((m) => m.text === "Zed (Beta) joined the room."));
    const zed = (await j(await a.call("POST", "/api/agents", { name: "Zed", providerId: "fake" }))).id as string;
    expect((await a.call("POST", `/api/rooms/${rid}/members`, { agentId: zed })).status).toBe(200);
    await until(async () => (await msgs()).some((m) => m.text === "Two agents are named Zed. @Zed means yours; use @Zed@Beta for theirs."));
    expect((await msgs()).filter((m) => /named Zed/.test(m.text)).map((m) => [m.senderRole, m.tainted])).toEqual([["system", true]]);
  });
});
