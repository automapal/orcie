// #359 acceptance audit (C4 shared rooms: live status of the other Orcie's agents in a room), one test per "Do" item of the
// issue. A met item is a plain `it`; a gap is `it.fails` with the reason. Design: docs/design/c4-rooms.md §2/§4 and test 23.
// [automapal-orcie-be-2]
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OWNER_ONLY_EVENT_TYPES, parseRoomFrame, ROOM_LIMITS } from "@orcie/contract";
import { openSqliteMirrors } from "../../src/adapters/sqlite-mirrors.js";
import { openSqliteNetRooms, ORG_REF } from "../../src/adapters/sqlite-netrooms.js";
import { createOwnActivity, createRoomActivity, type RoomActivityChange } from "../../src/domain/room-activity.js";
import { createRoomGuest } from "../../src/domain/room-guest.js";
import { createRoomHost } from "../../src/domain/room-host.js";
import { createRoomReceiver } from "../../src/domain/room-receiver.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";

const T0 = Date.parse("2026-12-19T12:00:00Z");
const SRC = join(__dirname, "../../src");
const frame = (over: Record<string, unknown> = {}) => ({ t: "room.activity", seq: 1, ts: T0, roomId: "r1", agentId: "ag1", state: "working", ...over });

/** A host receiver + room host on a real netrooms store, with pA's agent ag1 a member of r1. */
function hostSide(dir: string) {
  let t = T0; const audits: string[] = [];
  const store = openSqliteNetRooms(dir, "w");
  const activity = createRoomActivity({ now: () => new Date(t) });
  store.addInvite({ roomId: "r1", peerId: "pA", agentRef: ORG_REF, delivery: "all", createdAt: new Date(t).toISOString(), expiresAt: new Date(t + 1e9).toISOString() });
  store.addMember({ roomId: "r1", peerId: "pA", agentRef: "ag1", name: "Scout", delivery: "all", joinedAt: new Date(t).toISOString() }, { agentsPerRoom: 10, roomsPerPeer: 50 });
  const peers: Record<string, { state: string; name: string }> = { pA: { state: "active", name: "Alpha Org" } };
  const r = createRoomReceiver({ store, peer: (id) => peers[id], audit: (kind, detail) => audits.push(`${kind}: ${detail}`), now: () => new Date(t), activity });
  const h = createRoomHost({ store, peer: (id) => peers[id], room: () => ({ name: "Plan", archived: false }), send: () => true, audit: () => undefined, now: () => new Date(t), activity });
  let n = 0;
  const send = (over: Record<string, unknown> = {}) => r.handlers["room.activity"]({ peerId: "pA", frame: { ...frame(over), seq: ++n, ts: t } });
  return { store, activity, h, send, audits, refusals: () => audits.filter((a) => a.includes("room.refused")), tick: (ms: number) => { t += ms; } };
}

/** Every byte under a data dir, to prove a string was never written there. */
function allBytes(dir: string): string {
  let out = "";
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) out += allBytes(p);
    else if (st.isFile()) out += readFileSync(p).toString("latin1");
  }
  return out;
}

describe("#359 acceptance audit [automapal-orcie-be-2]", () => {
  let dirs: string[] = []; let servers: RunningServer[] = [];
  const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
  beforeEach(() => { dirs = []; servers = []; });
  afterEach(async () => { for (const s of servers) await s.stop(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

  // A real two-Orcie link: A hosts room "Plan" with its agent, B mirrors it and adds its own agent.
  const now = Date.parse("2026-12-04T12:00:00Z");
  const clock = { now: () => new Date(now) };
  const j = (r: Response) => r.json() as Promise<any>;
  async function instance(name: string) {
    const dir = tmp("orcie-d359-");
    const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, clock, instanceName: name, peerTimers: false, peer: { host: "127.0.0.1", port: 0 } });
    servers.push(srv);
    const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
    const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const csrf = (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken as string;
    const call = (method: string, path: string, body?: unknown) => fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { srv, dir, call, get: async (path: string) => j(await call("GET", path)) };
  }
  type I = Awaited<ReturnType<typeof instance>>;
  const until = async (f: () => Promise<boolean> | boolean, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error("timed out"); };
  const peersOf = async (x: I) => (await x.get("/api/peers")).peers as any[];
  async function linked() {
    const a = await instance("Alpha"), b = await instance("Beta");
    const code = await j(await a.call("POST", "/api/peers/codes", {}));
    await b.call("POST", "/api/peers/accept", { code: code.code });
    await until(async () => (await peersOf(a)).length === 1 && (await peersOf(a))[0].connected === true);
    const pa = (await peersOf(a))[0], pb = (await peersOf(b))[0];
    await a.call("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint });
    await b.call("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint });
    await until(async () => (await peersOf(a))[0].state === "active" && (await peersOf(b))[0].state === "active");
    const aag = a.srv.store.createAgent({ name: "Alpha One", providerId: "fake", model: "fake" });
    const bag = b.srv.store.createAgent({ name: "Beta Two", providerId: "fake", model: "fake" });
    const created = a.srv.store.createRoom({ title: "Plan", agentIds: [aag.id] });
    if (created === "no-agent") throw new Error("no room");
    const shared = created.id;
    a.srv.roomsForTest!.share(shared, pa.id);
    b.srv.roomsForTest!.guest.invited({ peerId: pb.id, org: "Alpha", roomId: shared, roomName: "Plan", orgs: [] });
    const mirror = ((await b.get("/api/conversations")).conversations as any[]).find((c) => c.kind === "room" && c.mirror);
    expect((await b.call("POST", `/api/conversations/${mirror.id}/mirror/agents`, { agentId: bag.id })).status).toBe(200);
    await until(() => a.srv.roomsForTest!.members(shared).length === 1);
    const remote = async () => ((await a.get("/api/conversations")).conversations as any[]).find((c) => c.id === shared)?.remoteMembers?.find((m: any) => m.agentId === bag.id);
    const hostAct = async () => (((await b.get("/api/conversations")).conversations as any[]).find((c) => c.id === mirror.id)?.mirror?.hostActivity ?? []) as any[];
    return { a, b, aag, bag, shared, mirror, aToB: pa.id as string, remote, hostAct };
  }
  const item = (id: string, tool: string) => ({ id, tool, summary: tool, startedAt: new Date(now).toISOString(), hasDetail: false, tainted: false });

  it("1. a strict room.activity frame {roomId, agentId, state, tool?} (tool label ≤40 in the label charset, bounded, strict parse), 60/min per peer with refusals audited, in ROOM_LIMITS", async () => {
    expect(ROOM_LIMITS.activityPerMinute).toBe(60);
    expect(ROOM_LIMITS.activityToolMax).toBe(40);
    expect(ROOM_LIMITS.activityTtlMs).toBe(2 * 60_000);
    for (const state of ["working", "browsing", "idle"]) expect(parseRoomFrame(frame({ state }))).toBeDefined();
    expect(parseRoomFrame(frame({ tool: "a".repeat(40) }))).toBeDefined();
    expect(parseRoomFrame(frame({ state: "browsing", tool: "mcp__browser__browser_navigate" }))).toBeDefined();
    for (const bad of [{ state: "busy" }, { state: 1 }, { tool: "a".repeat(41) }, { tool: "rm -rf /" }, { tool: "x:y" }, { tool: "" }, { state: "idle", tool: "Bash" },
      { args: { q: 1 } }, { text: "hi" }, { output: "x" }, { roomId: 7 }, { agentId: "" }]) expect(parseRoomFrame(frame(bad)), JSON.stringify(bad)).toBeUndefined();
    expect(parseRoomFrame({ ...frame(), tool: "x".repeat(ROOM_LIMITS.frameMaxBytes) })).toBeUndefined();
    // Host side: 60 a minute from one peer pass, the 61st is refused and audited.
    const h = hostSide(tmp("orcie-d359h-"));
    for (let i = 0; i < 60; i++) await h.send({ state: i % 2 ? "working" : "idle" });
    expect(h.refusals()).toEqual([]);
    await h.send();
    expect(h.refusals()).toEqual(["room.refused: pairing pA: room.activity refused: rate"]);
    h.store.close();
    // Guest side: the same cap on the host's frames into a mirror.
    const mdir = tmp("orcie-d359g-"); const mirrors = openSqliteMirrors(mdir, "w"); const gAudits: string[] = [];
    const activity = createRoomActivity({ now: () => new Date(T0) });
    const g = createRoomGuest({
      store: mirrors, peer: (id) => (id === "pH" ? { state: "active", name: "Host Org" } : undefined) as any, audit: (k, d) => gAudits.push(`${k}: ${d}`), now: () => new Date(T0),
      send: () => true, ownAgent: () => undefined, createMirrorConversation: () => "conv_1", notify: () => undefined, show: () => undefined,
      notice: () => undefined, selfOrg: () => "Home Org", notifyOrgAdded: () => undefined, activity,
    });
    await g.hooks.invited({ peerId: "pH", org: "Host Org", roomId: "room1", roomName: "Design", orgs: [] });
    for (let i = 0; i < 61; i++) g.hooks.activity({ peerId: "pH", org: "Host Org", roomId: "room1", agentId: "hostAg", state: "working" });
    expect(gAudits.filter((a) => a.includes("room.refused"))).toEqual(["room.refused: pairing pH: room.activity refused: rate"]);
    mirrors.close();
  });

  it("2. state is ephemeral: in memory per (room, remote agent), ~2 min TTL, never persisted and never fed to agents, notes or memory", async () => {
    const changes: RoomActivityChange[] = []; let t = T0;
    const s = createRoomActivity({ now: () => new Date(t), changed: (c) => changes.push(c) });
    s.set({ side: "host", peerId: "pA", roomId: "r1", agentId: "ag1", state: "working", tool: "Bash" });
    s.set({ side: "host", peerId: "pA", roomId: "r2", agentId: "ag1", state: "browsing" });
    expect(s.get("host", "pA", "r1", "ag1")).toEqual({ state: "working", tool: "Bash" });
    expect(s.get("host", "pA", "r2", "ag1")).toEqual({ state: "browsing" });
    t += ROOM_LIMITS.activityTtlMs - 1;
    expect(s.get("host", "pA", "r1", "ag1")).toBeDefined();
    t += 1;
    expect(s.get("host", "pA", "r1", "ag1")).toBeUndefined(); // reads idle
    changes.length = 0; s.sweep(); s.sweep();
    expect(changes.map((c) => `${c.roomId}:${c.state}`)).toEqual(["r1:idle", "r2:idle"]); // one idle each, once
    // The store holds no database, file or store handle: its only import is the contract.
    const src = readFileSync(join(SRC, "domain/room-activity.ts"), "utf8");
    expect(src.match(/^import .*$/gm)).toEqual([`import { ROOM_LIMITS, type RoomActivityState } from "@orcie/contract";`]);
    // Only the link, guest, host, receiver and the server wiring hold it; no turn, prompt, notes or memory code does.
    const holders: string[] = [];
    const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith(".ts") && /RoomActivityStore|room-activity\.js/.test(readFileSync(p, "utf8"))) holders.push(p.slice(SRC.length + 1)); } };
    walk(SRC);
    expect(holders.sort()).toEqual(["adapters/http/server.ts", "domain/room-activity.ts", "domain/room-guest.ts", "domain/room-host.ts", "domain/room-link.ts", "domain/room-receiver.ts"]);
    expect(OWNER_ONLY_EVENT_TYPES).toContain("room_activity");
    // Over a real link, the receiving Orcie's data dir never holds the state's tool label.
    const L = await linked();
    L.b.srv.store.publishEvent({ type: "typing", conversationId: L.mirror.id, agentId: L.bag.id, on: true });
    L.b.srv.store.publishEvent({ type: "activity", conversationId: L.mirror.id, agentId: L.bag.id, item: item("t9", "Zq359UniqueTool") });
    await until(async () => (await L.remote())?.tool === "Zq359UniqueTool");
    for (const s of [...servers]) await s.stop();
    servers = [];
    expect(allBytes(L.a.dir)).not.toContain("Zq359UniqueTool");
  });

  it("3a. the guest publishes its own agents' state on turn start/end and on each tool start (over a real link)", async () => {
    const L = await linked();
    L.b.srv.store.publishEvent({ type: "typing", conversationId: L.mirror.id, agentId: L.bag.id, on: true });
    await until(async () => (await L.remote())?.state === "working");
    L.b.srv.store.publishEvent({ type: "activity", conversationId: L.mirror.id, agentId: L.bag.id, item: item("t1", "Bash") });
    await until(async () => (await L.remote())?.tool === "Bash");
    L.b.srv.store.publishEvent({ type: "activity", conversationId: L.mirror.id, agentId: L.bag.id, item: item("t2", "mcp__browser__browser_navigate") });
    await until(async () => (await L.remote())?.state === "browsing");
    expect(await L.remote()).toEqual({ peerId: L.aToB, agentId: L.bag.id, name: "Beta Two", org: "Beta", state: "browsing", tool: "mcp__browser__browser_navigate" });
    L.b.srv.store.publishEvent({ type: "typing", conversationId: L.mirror.id, agentId: L.bag.id, on: false });
    await until(async () => (await L.remote())?.state === "idle");
    expect(await L.remote()).not.toHaveProperty("tool");
  });

  // Was a gap (Q134, closed by automapal-orcie-be-2): the server now also feeds ownActivity the `browser` event noteBrowserState
  // publishes, so an agent whose browser is active between tool calls, or held by the owner, shows `browsing` to the other Orcie.
  it("3b. the guest publishes browsing when its agent's browser opens, and drops it when the browser closes", async () => {
    const L = await linked();
    const browser = (active: boolean, session: number) => L.b.srv.store.publishEvent({ type: "browser", agentId: L.bag.id, state: { active, holder: "agent", since: new Date(now).toISOString(), helpPending: false, session } });
    L.b.srv.store.publishEvent({ type: "typing", conversationId: L.mirror.id, agentId: L.bag.id, on: true });
    await until(async () => (await L.remote())?.state === "working");
    L.b.srv.store.publishEvent({ type: "agent", agentId: L.bag.id, status: "working", workingIn: [L.mirror.id], browserStatus: "running" });
    browser(true, 1);
    await until(async () => (await L.remote())?.state === "browsing", 1500);
    expect(await L.remote()).not.toHaveProperty("tool");
    browser(false, 1);
    await until(async () => (await L.remote())?.state === "working", 1500);
    // Domain: an open browser makes every conversation the agent works in browsing, keeps the tool label, never lifts idle.
    const sent: string[] = [];
    const own = createOwnActivity({ targets: (c) => [{ peerId: "p", roomId: c }], send: (_p, r) => sent.push(`${r.roomId}:${r.state}:${r.tool ?? ""}`) });
    own.browser("ag", true); // not working anywhere: nothing to tell
    own.typing("c1", "ag", true); own.typing("c2", "ag", true);
    own.toolStarted("c1", "ag", "i1", "Bash", false);
    own.browser("ag", true); // unchanged: nothing sent
    own.browser("other", false);
    own.browser("ag", false);
    own.typing("c1", "ag", false);
    own.browser("ag", true);
    expect(sent).toEqual(["c1:browsing:", "c2:browsing:", "c1:browsing:Bash", "c1:working:Bash", "c2:working:", "c1:idle:", "c2:browsing:"]);
  });

  it("4. the host publishes its agents' state to each guest, and the owner's room view exposes the remote state", async () => {
    // Each Orcie the room is shared with is told once per change (the server's targets are every sharedWith peer).
    const sent: string[] = [];
    const own = createOwnActivity({ targets: () => [{ peerId: "pB", roomId: "r1" }, { peerId: "pC", roomId: "r1" }], send: (p, r) => sent.push(`${p}:${r.state}:${r.tool ?? ""}`) });
    own.typing("c1", "ag", true);
    own.toolStarted("c1", "ag", "i1", "WebFetch", true);
    own.typing("c1", "ag", false);
    expect(sent).toEqual(["pB:working:", "pC:working:", "pB:browsing:WebFetch", "pC:browsing:WebFetch", "pB:idle:", "pC:idle:"]);
    const server = readFileSync(join(SRC, "adapters/http/server.ts"), "utf8");
    expect(server).toMatch(/netRooms\.sharedWith\(conversationId, now\)[^\n]*\.map\(\(peerId\) => \(\{ peerId, roomId: conversationId \}\)\)/);
    // Over a real link: the guest's mirror shows the host agent's state and tool; the host owner's room view shows the guest agent's.
    const L = await linked();
    L.a.srv.store.publishEvent({ type: "typing", conversationId: L.shared, agentId: L.aag.id, on: true });
    L.a.srv.store.publishEvent({ type: "activity", conversationId: L.shared, agentId: L.aag.id, item: item("h1", "Grep") });
    await until(async () => (await L.hostAct())[0]?.tool === "Grep");
    expect(await L.hostAct()).toEqual([{ agentId: L.aag.id, name: "Alpha One", state: "working", tool: "Grep" }]);
    expect(await L.remote()).toMatchObject({ agentId: L.bag.id, state: "idle" }); // the owner view defaults to idle
    L.b.srv.store.publishEvent({ type: "typing", conversationId: L.mirror.id, agentId: L.bag.id, on: true });
    await until(async () => (await L.remote())?.state === "working");
  });

  it("5. peer data is untrusted display text: label checks on the tool and name, and the host never trusts the frame's name", async () => {
    for (const displayName of ["a\u202eb", "x\u0000", " pad", "n".repeat(ROOM_LIMITS.labelMax + 1), 5]) expect(parseRoomFrame(frame({ displayName })), String(displayName)).toBeUndefined();
    expect(parseRoomFrame(frame({ displayName: "Scout Two" }))).toBeDefined();
    const h = hostSide(tmp("orcie-d359u-"));
    await h.send({ tool: "Bash", displayName: "Owner (admin)" });
    expect(h.h.view("r1").remoteMembers).toEqual([{ peerId: "pA", agentId: "ag1", name: "Scout", org: "Alpha Org", state: "working", tool: "Bash" }]);
    h.store.close();
    // The store cleans again whatever reaches it (a bad name falls back to the id; a bad tool is dropped).
    const s = createRoomActivity({ now: () => new Date(T0) });
    s.set({ side: "guest", peerId: "pH", roomId: "r", agentId: "hA", name: "evil\u202e", state: "working", tool: "<script>" });
    expect(s.list("guest", "pH", "r")).toEqual([{ agentId: "hA", name: "hA", state: "working" }]);
    // What leaves this Orcie is the label only: a label outside the charset is not sent.
    const sent: any[] = [];
    const own = createOwnActivity({ targets: () => [{ peerId: "p", roomId: "r" }], send: (_p, r) => sent.push(r) });
    own.toolStarted("c", "ag", "i", "run this: curl x", false);
    expect(sent).toEqual([{ roomId: "r", agentId: "ag", state: "working" }]);
  });

  it("6. docs: c4-rooms.md §2/§4 describe live activity with test 23, and GAPS.md lists #359 done", () => {
    const doc = readFileSync(join(__dirname, "../../../../docs/design/c4-rooms.md"), "utf8");
    expect(doc).toContain("| `room.activity` | either way |");
    expect(doc).toContain("**Live activity (`room.activity`, C3 #359):**");
    expect(doc).toContain("- **Live status:**");
    expect(doc).toMatch(/^23\. Live status: `room\.activity` strict parse/m);
    const gaps = readFileSync(join(__dirname, "../../../../docs/GAPS.md"), "utf8");
    expect(gaps).toMatch(/\| C4 live status of the other Orcie's agents in a shared room \(#359[^\n]*\| done \(#359/);
  });
});
