// #1702 acceptance audit [automapal-orcie-be] (lead #637, queue Q8): byo-agents §9.6 on the web. The host owner accepts or refuses
// another Orcie's bring-your-own agent in the room's members panel; the guest owner sets that agent's per-room discuss/execute grant.
// One test per acceptance criterion. A plain `it` is a criterion main meets; `it.fails` marks a gap, with its reason in the title, and
// turns red once the fix lands (then drop `.fails`). The server half goes over real HTTP between two paired Orcies; the web half reads
// the web source and i18n for wiring (apps/web/test/chat/byo-1702-external-agents.test.tsx renders the components themselves).
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const web = new URL("../../../../apps/web/src/", import.meta.url);
const src = (f: string) => readFileSync(new URL(f, web), "utf8");
const strings = (locale: string) => JSON.parse(src(`i18n/${locale}.json`)) as Record<string, string>;

let dirs: string[] = []; let servers: RunningServer[] = [];
const j = (r: Response) => r.json() as Promise<any>;
async function instance(name: string) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-1702a-")); dirs.push(dir);
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, instanceName: name, peerTimers: false, peer: { host: "127.0.0.1", port: 0 }, external: { host: "127.0.0.1", port: 0 } });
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
  return pa.id as string;
}
/** A (host) shares a room with B (guest); B accepts, hires a bring-your-own agent, opts it in and asks to add it. */
async function asked() {
  const a = await instance("Alpha"), b = await instance("Beta");
  const aToB = await pair(a, b);
  const rid = (await j(await a.call("POST", "/api/rooms", { title: "Design", agentIds: [] }))).id as string;
  expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToB })).status).toBe(200);
  await until(async () => ((await b.get("/api/peers/rooms/pending")).pending as any[]).length === 1);
  const inv = ((await b.get("/api/peers/rooms/pending")).pending as any[])[0];
  expect((await b.call("POST", `/api/peers/rooms/pending/${inv.id}/answer`, { accept: true })).status).toBe(200);
  const mirrorOf = async () => ((await b.get("/api/conversations")).conversations as any[]).find((c) => c.mirror);
  await until(async () => !!(await mirrorOf()));
  const mirror = (await mirrorOf()).id as string;
  const ext = (await j(await b.call("POST", "/api/agents/external", { name: "Cody" }))).agent.id as string;
  expect((await b.call("PATCH", `/api/agents/${ext}`, { sharedRooms: true })).status).toBe(200);
  expect((await b.call("POST", `/api/conversations/${mirror}/mirror/agents`, { agentId: ext })).status).toBe(200);
  const pending = async () => (await a.get(`/api/rooms/${rid}/external-agents`)).pending as any[];
  await until(async () => (await pending()).length === 1);
  return { a, b, rid, mirror, ext, pending };
}

describe("#1702 acceptance criteria", () => {
  it("1. host: the owner alone sees the pending asks in the room's members panel and accepts or refuses there; the notice points to the members", async () => {
    const { a, b, rid, mirror, pending } = await asked();
    // Server: the list names the agent and its Orcie; the answer takes {peerId, agentRef, accept}; a mirror has no asks.
    const [ask] = await pending();
    expect(ask).toMatchObject({ name: expect.stringContaining("Cody"), org: "Beta" });
    expect((await a.call("POST", `/api/rooms/${rid}/external-agents/answer`, { peerId: ask.peerId, accept: true })).status).toBe(400);
    expect((await b.call("GET", `/api/rooms/${mirror}/external-agents`)).status).toBe(404);
    // The notice the room gets carries room.external_ask, and its text sends the owner to the members.
    const msgs = (await a.get(`/api/conversations/${rid}/messages`)).messages as any[];
    expect(msgs.some((m) => m.noticeReason === "room.external_ask")).toBe(true);
    expect(strings("en")["notice.reason.room.external_ask"]).toContain("Accept or refuse it in the room's members");
    expect(strings("zh-CN")["notice.reason.room.external_ask"]).toContain("房间成员");
    expect(src("noticeActions.ts")).toMatch(/room\.external_ask"\) return \{ kind: "members" \}/);
    // Web: the asks sit in the members panel (RoomControls), in the owner's non-mirror branch only, wired to the two API calls.
    const app = src("App.tsx");
    expect(app).toMatch(/selected\.kind === "room" && isOwner \? \(\s*selected\.mirror \? \(\s*<MirrorControls[\s\S]*?\) : \(\s*<>\s*<RoomControls[\s\S]*?externalAsks=\{<ExternalAsks load=\{loadExternalAsks\}/);
    expect(app).toMatch(/api\.externalAgents\(selectedId\)/);
    expect(app).toMatch(/api\.answerExternalAgent\(selected\.id, ask, accept\)/);
    expect(src("RoomControls.tsx")).toMatch(/\{externalAsks\}/);
    expect(src("api.ts")).toMatch(/"POST", `\/api\/rooms\/\$\{encodeURIComponent\(roomId\)\}\/external-agents\/answer`, \{ peerId: ask\.peerId, agentRef: ask\.agentRef, accept \}/);
    // Accept takes the ask off the list and the agent joins.
    expect((await a.call("POST", `/api/rooms/${rid}/external-agents/answer`, { peerId: ask.peerId, agentRef: ask.agentRef, accept: true })).status).toBe(200);
    expect(await pending()).toEqual([]);
    await until(async () => (await a.audit("room.agent_joined")).length === 1);
  });

  it("2. guest: a per-room discuss|execute grant, discuss by default, only for a bring-your-own agent in a room another Orcie shares", async () => {
    const { a, b, rid, mirror, ext, pending } = await asked();
    const [ask] = await pending();
    expect((await a.call("POST", `/api/rooms/${rid}/external-agents/answer`, { peerId: ask.peerId, agentRef: ask.agentRef, accept: true })).status).toBe(200);
    const grant = `/api/agents/${ext}/rooms/${mirror}/grant`;
    await until(async () => (await b.call("GET", grant)).status === 200);
    expect(await b.get(grant)).toEqual({ grant: "discuss" });
    expect(await j(await b.call("PUT", grant, { grant: "execute" }))).toEqual({ grant: "execute" });
    expect(await b.get(grant)).toEqual({ grant: "execute" });
    expect(await j(await b.call("PUT", grant, { grant: "discuss" }))).toEqual({ grant: "discuss" });
    // Not a bring-your-own agent, or not a mirror: nothing to set.
    const builtIn = ((await b.get("/api/agents")).agents as any[]).find((x) => x.id !== ext).id as string;
    // The built-in agent sits in the mirror too, so only the bring-your-own check can give the 404 (#1897 review).
    expect((await b.call("PATCH", `/api/agents/${builtIn}`, { sharedRooms: true })).status).toBe(200);
    expect((await b.call("POST", `/api/conversations/${mirror}/mirror/agents`, { agentId: builtIn })).status).toBe(200);
    expect((await b.call("GET", `/api/agents/${builtIn}/rooms/${mirror}/grant`)).status).toBe(404);
    // Web: the grant shows in MirrorControls (the guest's view of a shared room) and only beside an external agent.
    const app = src("App.tsx");
    expect(app).toMatch(/grant=\{\{ isExternal: \(id\) => allAgents\.find\(\(x\) => x\.id === id\)\?\.kind === "external",\s*load: \(id\) => api\.agentRoomGrant\(id, selected\.id\), save: \(id, g\) => api\.setAgentRoomGrant\(id, selected\.id, g\) \}\}/);
    expect(src("MirrorBar.tsx")).toMatch(/grant\?\.isExternal\(a\.agentId\) \? <MirrorGrant/);
    // The client reads anything but execute as discuss.
    expect(src("api.ts")).toMatch(/async agentRoomGrant[\s\S]*?return r\?\.grant === "execute" \? "execute" : "discuss";/);
  });
});
