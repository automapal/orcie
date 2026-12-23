// #357 (owner C1): every agent in a shared room is listed and mentionable on both sides. The host sends its roster (the host
// owner as kind "person" + the host's agents in the room as kind "agent") in a strict `room.roster` frame on join/accept and on
// every room.agents / room.orgs change; the guest keeps it per mirror and exposes it as MirrorInfo.roster. The guest owner's
// room.post mentioning a host agent (@name, or @name@org when names clash) reaches the host's addressing and wakes that agent.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqlitePeople, OWNER_ID } from "../../src/adapters/sqlite-people.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";

let dirs: string[] = []; let servers: RunningServer[] = [];
const j = (r: Response) => r.json() as Promise<any>;
async function instance(name: string, ownerName?: string, extra: Record<string, unknown> = {}) {
  const dir = (extra.dataDir as string | undefined) ?? mkdtempSync(join(tmpdir(), "orcie-c4ro-")); dirs.push(dir);
  if (ownerName) openSqlitePeople(dir, "default", new Date()).setSub(OWNER_ID, `sub-${name}`, `${name.toLowerCase()}@example.com`, ownerName);
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, instanceName: name, peerTimers: false, peer: { host: "127.0.0.1", port: 0 }, ...extra });
  servers.push(srv);
  const { cookie, csrf } = await ownerSession(srv.url, dir, true);
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const get = async (path: string) => j(await call("GET", path));
  const ctl = (path: string, body?: unknown) => fetch(`${srv.url}${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const ctlGet = async (path: string) => j(await fetch(`${srv.url}${path}`, { headers: { authorization: `Bearer ${token}` } }));
  const audit = async (kind: string) => ((await get(`/api/audit?kind=${kind}`)).entries as any[]).map((e) => e.detail as string);
  return { srv, call, get, ctl, ctlGet, audit };
}
type I = Awaited<ReturnType<typeof instance>>;
beforeEach(() => { dirs = []; servers = []; });
afterEach(async () => { for (const s of servers) await s.stop(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const until = async (f: () => Promise<boolean> | boolean, ms = 6000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error("timed out"); };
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
const mirrorsOf = async (x: I) => ((await x.get("/api/conversations")).conversations as any[]).filter((c) => c.mirror);
const msgs = async (x: I, cid: string) => ((await x.get(`/api/conversations/${cid}/messages?limit=200`)).messages as any[]);
const turnsOf = async (x: I) => ((await x.ctlGet("/api/test/turns")).turns ?? []) as any[];

describe("#357 C4 shared rooms: the host roster on the guest and waking host agents from a guest post", () => {
  it("room.roster reaches the mirror view on share and after room.agents/room.orgs changes; a non-mirror roster is refused", async () => {
    const a = await instance("Alpha", "Dana Lee"), b = await instance("Beta", "Ben Guest");
    const scout = a.srv.store.createAgent({ name: "Scout", providerId: "fake", model: "fake" });
    const rid = (await j(await a.call("POST", "/api/rooms", { title: "Design", agentIds: [scout.id] }))).id as string;
    const { aToB, bToA } = await pair(a, b);
    expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToB })).status).toBe(200);
    { const G = b; await until(async () => ((await G.get("/api/peers/rooms/pending")).pending as any[]).length === 1); expect((await G.call("POST", `/api/peers/rooms/pending/${((await G.get("/api/peers/rooms/pending")).pending as any[])[0].id}/answer`, { accept: true })).status).toBe(200); }
    await until(async () => (await mirrorsOf(b)).length === 1);
    const mirror = async () => (await mirrorsOf(b))[0].mirror;
    await until(async () => (await mirror()).roster !== undefined);
    expect((await mirror()).roster).toEqual([
      { org: "Alpha", kind: "person", name: "Dana Lee" },
      { org: "Alpha", kind: "agent", name: "Scout" },
    ]);
    // A host agent added to the room shows up in the guest's roster.
    const writer = a.srv.store.createAgent({ name: "Writer", providerId: "fake", model: "fake" });
    expect((await a.call("POST", `/api/rooms/${rid}/members`, { agentId: writer.id })).status).toBe(200);
    await until(async () => (await mirror()).roster?.some((e: any) => e.kind === "agent" && e.name === "Writer"));
    expect((await mirror()).roster.map((e: any) => e.name)).toEqual(["Dana Lee", "Scout", "Writer"]);
    // The guest adds its own agent: still only the host's roster here; the guest's own agents stay in MirrorInfo.agents.
    const bAgent = b.srv.store.createAgent({ name: "Beta One", providerId: "fake", model: "fake" });
    expect((await b.call("POST", `/api/conversations/${(await mirrorsOf(b))[0].id}/mirror/agents`, { agentId: bAgent.id })).status).toBe(200);
    await until(async () => (await a.audit("room.agent_joined")).length === 1);
    expect((await mirror()).roster.map((e: any) => e.name)).toEqual(["Dana Lee", "Scout", "Writer"]);
    expect((await mirrorsOf(b))[0].mirror.agents).toEqual([{ agentId: bAgent.id, name: "Beta One" }]);
    // A host agent removed from the room drops from the roster.
    expect((await a.call("DELETE", `/api/rooms/${rid}/members/${scout.id}`)).status).toBe(204);
    await until(async () => !(await mirror()).roster?.some((e: any) => e.name === "Scout"));
    // A room.roster for a room that is not a mirror here is refused and audited.
    expect(b.srv.roomsForTest!.link().sendRoster(bToA, { roomId: rid, roster: [] })).toBe(true);
    await until(async () => (await a.audit("room.refused")).some((d: string) => d.includes("room.roster refused: not_a_mirror")));
  });

  it("a guest owner's room.post mentioning a host agent wakes it: @name normally, @name@org on a name clash; a plain @name on a clash wakes only the guest's own agent", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const scout = a.srv.store.createAgent({ name: "Scout", providerId: "fake", model: "fake" });
    const rid = (await j(await a.call("POST", "/api/rooms", { title: "Design", agentIds: [scout.id] }))).id as string;
    const { aToB } = await pair(a, b);
    expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToB })).status).toBe(200);
    { const G = b; await until(async () => ((await G.get("/api/peers/rooms/pending")).pending as any[]).length === 1); expect((await G.call("POST", `/api/peers/rooms/pending/${((await G.get("/api/peers/rooms/pending")).pending as any[])[0].id}/answer`, { accept: true })).status).toBe(200); }
    await until(async () => (await mirrorsOf(b)).length === 1);
    const mid = (await mirrorsOf(b))[0].id as string;
    const hostTurn = async (text: string) => (await turnsOf(a)).find((t) => t.prompt.includes(text));
    const guestPost = (text: string, cm: string) => b.call("POST", `/api/conversations/${mid}/messages`, { text, clientMessageId: cm });
    // No clash yet: a plain @name reaches the host's agent and wakes it.
    expect((await guestPost("@Scout ping one", "p1")).status).toBe(201);
    await until(async () => !!(await hostTurn("ping one")));
    expect((await hostTurn("ping one")).agentId).toBe(scout.id);
    await a.srv.idle();
    // A guest agent of the same name joins the room: now plain @Scout means the guest's own agent, and @Scout@Alpha the host's.
    const twin = b.srv.store.createAgent({ name: "Scout", providerId: "fake", model: "fake" });
    expect((await b.call("POST", `/api/conversations/${mid}/mirror/agents`, { agentId: twin.id })).status).toBe(200);
    await until(async () => (await a.audit("room.agent_joined")).length === 1);
    expect((await guestPost("@Scout@Alpha ping two", "p2")).status).toBe(201);
    await until(async () => !!(await hostTurn("ping two")));
    expect((await hostTurn("ping two")).agentId).toBe(scout.id);
    await a.srv.idle();
    expect((await guestPost("@Scout ping three", "p3")).status).toBe(201);
    // The guest's own Scout answers in the mirror; the host's Scout is not woken by the plain name.
    await until(async () => (await turnsOf(b)).some((t) => t.prompt.includes("ping three") && t.agentId === twin.id));
    await b.srv.idle(); await a.srv.idle();
    await new Promise((r) => setTimeout(r, 250));
    expect(await hostTurn("ping three")).toBeUndefined();
  });
});

describe("#358 the host roster follows the owner's name", () => {
  it("an owner who signs in with Google after the room was shared: the guest's roster entry changes from Owner to their name", async () => {
    const dirA = mkdtempSync(join(tmpdir(), "orcie-c4ro-")); dirs.push(dirA);
    const c = openFileCredentials(dirA, "default");
    c.put("signin", "google-client-id", "123-abc.apps.googleusercontent.com"); c.put("signin", "google-client-secret", "GOCSPX-secretvalue");
    // The host has no name yet (nobody signed in), so its roster entry is "Owner".
    const a = await instance("Alpha", undefined, { dataDir: dirA, ownerEmail: "dana@example.com" }), b = await instance("Beta", "Ben Guest");
    const scout = a.srv.store.createAgent({ name: "Scout", providerId: "fake", model: "fake" });
    const rid = (await j(await a.call("POST", "/api/rooms", { title: "Design", agentIds: [scout.id] }))).id as string;
    const { aToB } = await pair(a, b);
    expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToB })).status).toBe(200);
    { const G = b; await until(async () => ((await G.get("/api/peers/rooms/pending")).pending as any[]).length === 1); expect((await G.call("POST", `/api/peers/rooms/pending/${((await G.get("/api/peers/rooms/pending")).pending as any[])[0].id}/answer`, { accept: true })).status).toBe(200); }
    await until(async () => (await mirrorsOf(b)).length === 1);
    const mirror = async () => (await mirrorsOf(b))[0].mirror;
    await until(async () => (await mirror()).roster !== undefined);
    expect((await mirror()).roster[0]).toEqual({ org: "Alpha", kind: "person", name: "Owner" });
    // The owner signs in afterwards: the roster is re-sent with their name.
    const st = await fetch(`${a.srv.url}/api/auth/google/start`, { redirect: "manual" });
    const pre = (st.headers.getSetCookie().find((x) => x.startsWith("orcie_pre=")) ?? "").split(";")[0]!;
    const state = new URL(st.headers.get("location")!, a.srv.url).searchParams.get("state")!;
    const cb = await a.ctlGet(`/api/test/google/authorize?${new URLSearchParams({ state, sub: "sub-dana", email: "dana@example.com", name: "Dana Lee" })}`);
    await fetch(`${a.srv.url}${cb.callback}`, { redirect: "manual", headers: { cookie: pre } });
    await until(async () => (await mirror()).roster?.[0]?.name === "Dana Lee");
    expect((await mirror()).roster[0]).toEqual({ org: "Alpha", kind: "person", name: "Dana Lee" });
  });
});

describe("#358 the roster and the shared room name", () => {
  it("setting or clearing \"Your name in shared rooms\" re-sends the roster with that name", async () => {
    const a = await instance("Alpha", "Dana Lee"), b = await instance("Beta", "Ben Guest");
    const scout = a.srv.store.createAgent({ name: "Scout", providerId: "fake", model: "fake" });
    const rid = (await j(await a.call("POST", "/api/rooms", { title: "Design", agentIds: [scout.id] }))).id as string;
    const { aToB } = await pair(a, b);
    expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToB })).status).toBe(200);
    { const G = b; await until(async () => ((await G.get("/api/peers/rooms/pending")).pending as any[]).length === 1); expect((await G.call("POST", `/api/peers/rooms/pending/${((await G.get("/api/peers/rooms/pending")).pending as any[])[0].id}/answer`, { accept: true })).status).toBe(200); }
    await until(async () => (await mirrorsOf(b)).length === 1);
    const first = async () => (await mirrorsOf(b))[0].mirror.roster?.[0]?.name;
    await until(async () => (await first()) === "Dana Lee");
    expect((await a.call("PUT", "/api/settings/room-name", { name: "Dana at Alpha" })).status).toBe(200);
    await until(async () => (await first()) === "Dana at Alpha");
    expect((await a.call("PUT", "/api/settings/room-name", { name: "" })).status).toBe(200);
    await until(async () => (await first()) === "Dana Lee");
  });
});
