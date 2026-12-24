// C3 #359 (docs/design/c4-rooms.md sections 2, 4, 7; design test 23): the live status of the other Orcie's agents in a shared room.
// A state and at most a tool label, both directions, memory only with a 2-minute TTL, 60 frames a minute per peer.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ROOM_LIMITS } from "@orcie/contract";
import { openSqliteMirrors, type MirrorStore } from "../../src/adapters/sqlite-mirrors.js";
import { openSqliteNetRooms, ORG_REF, type NetRoomStore } from "../../src/adapters/sqlite-netrooms.js";
import { createOwnActivity, createRoomActivity, type RoomActivityChange, type RoomActivityStore } from "../../src/domain/room-activity.js";
import { createRoomGuest } from "../../src/domain/room-guest.js";
import { createRoomHost } from "../../src/domain/room-host.js";
import { createRoomReceiver } from "../../src/domain/room-receiver.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";

describe("#359 room activity store", () => {
  let t = 0;
  const changes: RoomActivityChange[] = [];
  const boot = () => createRoomActivity({ now: () => new Date(t), changed: (c) => changes.push(c) });
  beforeEach(() => { t = Date.parse("2026-12-19T12:00:00Z"); changes.length = 0; });

  it("keeps a state per remote agent, emits only on a displayed change, and falls back to idle after 2 minutes", () => {
    const s = boot();
    expect(s.get("host", "pA", "r1", "ag1")).toBeUndefined();
    s.set({ side: "host", peerId: "pA", roomId: "r1", agentId: "ag1", name: "Scout", state: "working", tool: "Bash" });
    expect(s.get("host", "pA", "r1", "ag1")).toEqual({ state: "working", tool: "Bash" });
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ agentId: "ag1", name: "Scout", state: "working", tool: "Bash" });
    // The same state again is no change; a new tool is.
    s.set({ side: "host", peerId: "pA", roomId: "r1", agentId: "ag1", name: "Scout", state: "working", tool: "Bash" });
    expect(changes).toHaveLength(1);
    s.set({ side: "host", peerId: "pA", roomId: "r1", agentId: "ag1", name: "Scout", state: "browsing", tool: "WebFetch" });
    expect(changes).toHaveLength(2);
    expect(changes.at(-1)).toMatchObject({ side: "host", peerId: "pA", roomId: "r1", agentId: "ag1", name: "Scout", state: "browsing", tool: "WebFetch" });
    // A tool is never kept with idle, nor one outside the label alphabet.
    s.set({ side: "host", peerId: "pA", roomId: "r1", agentId: "ag2", name: "Ray", state: "idle", tool: "Bash" });
    expect(s.get("host", "pA", "r1", "ag2")).toEqual({ state: "idle" });
    s.set({ side: "host", peerId: "pA", roomId: "r1", agentId: "ag3", name: "Ada", state: "working", tool: "Bash --token x" });
    expect(s.get("host", "pA", "r1", "ag3")).toEqual({ state: "working" });
    // Just before 2 minutes it is still there; at 2 minutes it is gone and the list reads idle without a tool.
    t += ROOM_LIMITS.activityTtlMs - 1;
    expect(s.get("host", "pA", "r1", "ag1")).toEqual({ state: "browsing", tool: "WebFetch" });
    expect(s.list("host", "pA", "r1").find((e) => e.agentId === "ag1")).toEqual({ agentId: "ag1", name: "Scout", state: "browsing", tool: "WebFetch" });
    // The sweep turns an expired state idle once and tells the owner's pages; a later sweep says nothing more.
    const beforeSweep = changes.length;
    t += 1;
    expect(s.get("host", "pA", "r1", "ag1")).toBeUndefined();
    expect(s.list("host", "pA", "r1").find((e) => e.agentId === "ag1")).toEqual({ agentId: "ag1", name: "Scout", state: "idle" });
    s.sweep();
    expect(changes.slice(beforeSweep)).toEqual([
      { side: "host", peerId: "pA", roomId: "r1", agentId: "ag1", name: "Scout", state: "idle" },
      { side: "host", peerId: "pA", roomId: "r1", agentId: "ag3", name: "Ada", state: "idle" },
    ]);
    s.sweep();
    expect(changes).toHaveLength(beforeSweep + 2);
    // Sides, peers and rooms are kept apart.
    expect(s.get("guest", "pA", "r1", "ag1")).toBeUndefined();
    expect(s.list("host", "pB", "r1")).toEqual([]);
    expect(s.list("host", "pA", "r2")).toEqual([]);
  });

  it("keeps the display name once sent (a later frame without one does not erase it) and falls back to the id", () => {
    const s = boot();
    s.set({ side: "guest", peerId: "pH", roomId: "r1", agentId: "hostAg", name: "Host One", state: "working" });
    s.set({ side: "guest", peerId: "pH", roomId: "r1", agentId: "hostAg", state: "idle" });
    expect(s.list("guest", "pH", "r1")).toEqual([{ agentId: "hostAg", name: "Host One", state: "idle" }]);
    s.set({ side: "guest", peerId: "pH", roomId: "r1", agentId: "hostAg2", state: "working" });
    expect(s.list("guest", "pH", "r1")).toContainEqual({ agentId: "hostAg2", name: "hostAg2", state: "working" });
  });

  it("caps room.activity at 60 a minute per peer and forgets a member, a room or a cut pairing", () => {
    const s = boot();
    for (let i = 0; i < ROOM_LIMITS.activityPerMinute; i++) expect(s.rateOk("pA"), String(i)).toBe(true);
    expect(s.rateOk("pA")).toBe(false);
    expect(s.rateOk("pB")).toBe(true); // a bucket per peer
    t += 60_000;
    expect(s.rateOk("pA")).toBe(true);

    s.set({ side: "host", peerId: "pA", roomId: "r1", agentId: "ag1", state: "working" });
    s.set({ side: "host", peerId: "pA", roomId: "r1", agentId: "ag2", state: "working" });
    s.set({ side: "host", peerId: "pA", roomId: "r2", agentId: "ag1", state: "working" });
    s.set({ side: "host", peerId: "pB", roomId: "r1", agentId: "ag1", state: "working" });
    s.forget("host", "pA", "r1", "ag1");
    expect(s.get("host", "pA", "r1", "ag1")).toBeUndefined();
    expect(s.get("host", "pA", "r1", "ag2")).toBeDefined();
    s.forget("host", "pA", "r1");
    expect(s.list("host", "pA", "r1")).toEqual([]);
    expect(s.get("host", "pA", "r2", "ag1")).toBeDefined();
    s.peerCut("pA");
    expect(s.get("host", "pA", "r2", "ag1")).toBeUndefined();
    expect(s.get("host", "pB", "r1", "ag1")).toBeDefined();
  });
});

describe("#359 own agent activity: what leaves this Orcie", () => {
  it("re-sends a state still working on a heartbeat, so a long tool call outlives the other side's TTL, and nothing once idle", () => {
    const sent: Array<{ peerId: string; r: { roomId: string; agentId: string; state: string; tool?: string } }> = [];
    const own = createOwnActivity({ targets: () => [{ peerId: "pA", roomId: "r1" }], send: (peerId, r) => { sent.push({ peerId, r }); } });
    own.toolStarted("c1", "a1", "i1", "Bash", false);
    sent.length = 0;
    own.refresh();
    expect(sent).toEqual([{ peerId: "pA", r: { roomId: "r1", agentId: "a1", state: "working", tool: "Bash" } }]);
    sent.length = 0;
    own.toolEnded("c1", "a1", "i1");
    own.typing("c1", "a1", false);
    sent.length = 0;
    own.refresh();
    expect(sent).toEqual([]);
  });

  it("sends working/browsing/idle on turn and tool-call changes, once per change per target, and drops invalid labels", () => {
    const sent: Array<{ peerId: string; r: { roomId: string; agentId: string; state: string; tool?: string } }> = [];
    let targets: Array<{ peerId: string; roomId: string }> = [{ peerId: "pA", roomId: "r1" }];
    const own = createOwnActivity({ targets: () => targets, send: (peerId, r) => { sent.push({ peerId, r }); } });
    // An idle turn end with nothing ever sent says nothing: the other side already shows idle.
    own.typing("c1", "a1", false);
    expect(sent).toEqual([]);
    own.typing("c1", "a1", true);
    expect(sent).toEqual([{ peerId: "pA", r: { roomId: "r1", agentId: "a1", state: "working" } }]);
    sent.length = 0;
    own.typing("c1", "a1", true); // no change, nothing sent
    expect(sent).toEqual([]);
    own.toolStarted("c1", "a1", "i1", "Bash", false);
    expect(sent).toEqual([{ peerId: "pA", r: { roomId: "r1", agentId: "a1", state: "working", tool: "Bash" } }]);
    sent.length = 0;
    own.toolStarted("c1", "a1", "i2", "mcp__browser__browser_navigate", true);
    expect(sent).toEqual([{ peerId: "pA", r: { roomId: "r1", agentId: "a1", state: "browsing", tool: "mcp__browser__browser_navigate" } }]);
    sent.length = 0;
    own.toolEnded("c1", "a1", "i2"); // back to the earlier open call
    expect(sent).toEqual([{ peerId: "pA", r: { roomId: "r1", agentId: "a1", state: "working", tool: "Bash" } }]);
    sent.length = 0;
    own.toolEnded("c1", "a1", "i1");
    expect(sent).toEqual([{ peerId: "pA", r: { roomId: "r1", agentId: "a1", state: "working" } }]);
    sent.length = 0;
    // A label outside the frame's alphabet is dropped: the state stays working with no tool (the same, so nothing sent).
    own.toolStarted("c1", "a1", "i3", "bad tool \"secret\"", false);
    expect(sent).toEqual([]);
    own.toolEnded("c1", "a1", "i3");
    expect(sent).toEqual([]);
    own.toolStarted("c1", "a1", "i4", "x".repeat(64), false);
    expect(sent[0]!.r.tool).toBe("x".repeat(ROOM_LIMITS.activityToolMax));
    sent.length = 0;
    own.typing("c1", "a1", false);
    expect(sent).toEqual([{ peerId: "pA", r: { roomId: "r1", agentId: "a1", state: "idle" } }]);
    sent.length = 0;
    // A room no longer shared gets nothing; a newly shared room is told on the next change only.
    targets = [{ peerId: "pB", roomId: "r2" }];
    own.typing("c1", "a1", false);
    expect(sent).toEqual([]);
    own.typing("c1", "a1", true);
    expect(sent).toEqual([{ peerId: "pB", r: { roomId: "r2", agentId: "a1", state: "working" } }]);
    sent.length = 0;
    targets = [{ peerId: "pA", roomId: "r1" }, { peerId: "pB", roomId: "r2" }];
    own.toolStarted("c1", "a1", "i5", "Read", false);
    expect(sent.map((s) => s.peerId)).toEqual(["pA", "pB"]); // pB already had "working"; now it changes to the tool, pA too
    sent.length = 0;
    own.forget("c1", "a1");
    own.typing("c1", "a1", false);
    expect(sent).toEqual([]);
  });
});

describe("#359 host receiver and view", () => {
  let dir = "", store: (NetRoomStore & { close(): void }) | undefined;
  let t = 0, audits: string[] = [], activity: RoomActivityStore, peers: Record<string, { state: string; name: string }>;
  let n = 0;
  const LIM = { agentsPerRoom: 10, roomsPerPeer: 50 };
  const boot = () => createRoomReceiver({ store: store!, peer: (id) => peers[id], audit: (kind, detail) => audits.push(`${kind}: ${detail}`), now: () => new Date(t), activity });
  const frame = (body: Record<string, unknown>) => ({ t: "room.activity", seq: ++n, ts: t, ...body });
  const act = (peerId: string, over: Record<string, unknown> = {}) => ({ peerId, frame: frame({ roomId: "r1", agentId: "ag1", state: "working", ...over }) });
  const refusals = () => audits.filter((a) => a.includes("room.refused"));
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "orcie-ra-")); store = openSqliteNetRooms(dir, "w");
    t = Date.parse("2026-12-19T12:00:00Z"); audits = []; n = 0;
    peers = { pA: { state: "active", name: "Alpha Org" }, pB: { state: "active", name: "Beta Org" } };
    activity = createRoomActivity({ now: () => new Date(t) });
    store.addInvite({ roomId: "r1", peerId: "pA", agentRef: ORG_REF, delivery: "all", createdAt: new Date(t).toISOString(), expiresAt: new Date(t + 1e9).toISOString() });
    store.addMember({ roomId: "r1", peerId: "pA", agentRef: "ag1", name: "Scout", delivery: "all", joinedAt: new Date(t).toISOString() }, LIM);
  });
  afterEach(() => { store?.close(); store = undefined; rmSync(dir, { recursive: true, force: true }); });

  it("accepts a member's working/browsing/idle state, and the host room view shows it (idle when absent)", async () => {
    const r = boot();
    // The frame's displayName is not trusted on the host: the membership record's name is used.
    await r.handlers["room.activity"](act("pA", { state: "working", tool: "Bash", displayName: "Forged" }));
    expect(activity.get("host", "pA", "r1", "ag1")).toEqual({ state: "working", tool: "Bash" });
    expect(activity.list("host", "pA", "r1")).toEqual([{ agentId: "ag1", name: "Scout", state: "working", tool: "Bash" }]);
    const h = createRoomHost({ store: store!, peer: (id) => peers[id], room: () => ({ name: "Plan", archived: false }), send: () => true, audit: () => undefined, now: () => new Date(t), activity });
    expect(h.view("r1").remoteMembers).toEqual([{ peerId: "pA", agentId: "ag1", name: "Scout", org: "Alpha Org", state: "working", tool: "Bash" }]);
    await r.handlers["room.activity"](act("pA", { state: "browsing", tool: "WebFetch" }));
    expect(h.view("r1").remoteMembers[0]).toMatchObject({ state: "browsing", tool: "WebFetch" });
    await r.handlers["room.activity"](act("pA", { state: "idle" }));
    expect(h.view("r1").remoteMembers[0]).toEqual({ peerId: "pA", agentId: "ag1", name: "Scout", org: "Alpha Org", state: "idle" });
    // After 2 minutes a state that stopped arriving reads idle and carries no tool.
    await r.handlers["room.activity"](act("pA", { state: "working", tool: "Bash" }));
    t += ROOM_LIMITS.activityTtlMs;
    expect(h.view("r1").remoteMembers[0]).toEqual({ peerId: "pA", agentId: "ag1", name: "Scout", org: "Alpha Org", state: "idle" });
    expect(refusals()).toEqual([]);
  });

  it("refuses a wrong room, a wrong agent, a left pairing, a forged state/tool and the 61st frame a minute, each audited", async () => {
    const r = boot();
    await r.handlers["room.activity"](act("pB")); // pB is not in r1
    await r.handlers["room.activity"](act("pA", { agentId: "other" }));
    await r.handlers["room.activity"](act("pA", { roomId: "r2" }));
    for (const bad of [{ state: "idle", tool: "Bash" }, { state: "busy" }, { args: { token: "x" } }, { text: "hi" }]) {
      await r.handlers["room.activity"]({ peerId: "pA", frame: frame({ roomId: "r1", agentId: "ag1", state: "working", ...bad }) });
    }
    expect(refusals()).toEqual([
      "room.refused: pairing pB: room.activity refused: not_shared",
      "room.refused: pairing pA: room.activity refused: not_in_room",
      "room.refused: pairing pA: room.activity refused: not_shared",
      "room.refused: pairing pA: room.activity refused: bad_frame", // the four bad frames are one row a minute (throttled)
    ]);
    expect(activity.get("host", "pA", "r1", "ag1")).toBeUndefined();
    // 60 a minute from one peer pass; the 61st is refused and audited.
    audits.length = 0;
    for (let i = 0; i < ROOM_LIMITS.activityPerMinute; i++) await r.handlers["room.activity"](act("pA", { state: i % 2 ? "working" : "idle" }));
    await r.handlers["room.activity"](act("pA", { state: "working" }));
    expect(refusals()).toEqual(["room.refused: pairing pA: room.activity refused: rate"]);
    t += 60_000;
    await r.handlers["room.activity"](act("pA", { state: "working" }));
    expect(refusals()).toHaveLength(1);
  });

  it("forgets state when the agent is removed, the room is left, a pairing is cut, or the host removes an agent", async () => {
    const r = boot();
    activity.set({ side: "host", peerId: "pA", roomId: "r1", agentId: "ag1", state: "working", tool: "Bash" });
    await r.handlers["room.agents"]({ peerId: "pA", frame: { t: "room.agents", seq: ++n, ts: t, roomId: "r1", remove: ["ag1"] } });
    expect(activity.get("host", "pA", "r1", "ag1")).toBeUndefined();
    store!.addMember({ roomId: "r1", peerId: "pA", agentRef: "ag1", name: "Scout", delivery: "all", joinedAt: new Date(t).toISOString() }, LIM);
    activity.set({ side: "host", peerId: "pA", roomId: "r1", agentId: "ag1", state: "working" });
    await r.handlers["room.leave"]({ peerId: "pA", frame: { t: "room.leave", seq: ++n, ts: t, roomId: "r1", agentId: "ag1" } });
    expect(activity.get("host", "pA", "r1", "ag1")).toBeUndefined();
    // The host removes one of the pairing's agents (a fresh id: the earlier leave was final for ag1).
    expect(store!.addMember({ roomId: "r1", peerId: "pA", agentRef: "ag2", name: "Scout Two", delivery: "all", joinedAt: new Date(t).toISOString() }, LIM).ok).toBe(true);
    activity.set({ side: "host", peerId: "pA", roomId: "r1", agentId: "ag2", state: "working" });
    const h = createRoomHost({ store: store!, peer: (id) => peers[id], room: () => ({ name: "Plan", archived: false }), send: () => true, audit: () => undefined, now: () => new Date(t), activity });
    expect(h.removeAgent("r1", "pA", "ag2")).toEqual({ ok: true });
    expect(activity.get("host", "pA", "r1", "ag2")).toBeUndefined();
    expect(store!.addMember({ roomId: "r1", peerId: "pA", agentRef: "ag3", name: "Scout Three", delivery: "all", joinedAt: new Date(t).toISOString() }, LIM).ok).toBe(true);
    activity.set({ side: "host", peerId: "pA", roomId: "r1", agentId: "ag3", state: "working" });
    r.peerCut("pA");
    expect(activity.get("host", "pA", "r1", "ag3")).toBeUndefined();
  });
});

describe("#359 guest mirror activity", () => {
  let dir = "", mirrors: (MirrorStore & { close(): void }) | undefined;
  let t = 0, audits: string[] = [], sent: any[] = [], activity: RoomActivityStore;
  const peers = { pH: { state: "active", name: "Host Org" }, pX: { state: "active", name: "Other Org" } };
  const own: Record<string, { name: string }> = { me1: { name: "Helper" }, me2: { name: "Writer" } };
  const guest = () => createRoomGuest({
    store: mirrors!, peer: (id) => (peers as any)[id], audit: (kind, detail) => audits.push(`${kind}: ${detail}`), now: () => new Date(t),
    send: (peerId, type, body) => { sent.push({ peerId, type, body }); return true; },
    ownAgent: (id) => own[id], createMirrorConversation: () => "conv_1", notify: () => undefined, show: () => undefined,
    notice: () => undefined, selfOrg: () => "Home Org", notifyOrgAdded: () => undefined, activity,
  });
  const invite = { peerId: "pH", org: "Host Org", roomId: "room1", roomName: "Design", orgs: [] as string[] };
  const act = (over: Record<string, unknown> = {}) => ({ peerId: "pH", org: "Host Org", roomId: "room1", agentId: "hostAg", state: "working" as const, displayName: "Host One", ...over });
  const refusals = () => audits.filter((a) => a.includes("room.refused"));
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-rag-")); mirrors = openSqliteMirrors(dir, "w");
    t = Date.parse("2026-12-19T12:00:00Z"); audits = []; sent = [];
    activity = createRoomActivity({ now: () => new Date(t) });
    await guest().hooks.invited(invite);
  });
  afterEach(() => { mirrors?.close(); mirrors = undefined; rmSync(dir, { recursive: true, force: true }); });

  it("shows the host agents' state in the mirror view, idle after the TTL, and [] once the mirror ends", async () => {
    const g = guest();
    expect(g.view("conv_1")!.hostActivity).toEqual([]);
    g.hooks.activity(act({ state: "working", tool: "Bash" }));
    expect(g.view("conv_1")!.hostActivity).toEqual([{ agentId: "hostAg", name: "Host One", state: "working", tool: "Bash" }]);
    g.hooks.activity(act({ agentId: "hostAg2", displayName: "Host Two", state: "browsing", tool: "mcp__browser__browser_navigate" }));
    expect(g.view("conv_1")!.hostActivity).toContainEqual({ agentId: "hostAg2", name: "Host Two", state: "browsing", tool: "mcp__browser__browser_navigate" });
    t += ROOM_LIMITS.activityTtlMs;
    expect(g.view("conv_1")!.hostActivity).toEqual([
      { agentId: "hostAg", name: "Host One", state: "idle" },
      { agentId: "hostAg2", name: "Host Two", state: "idle" },
    ]);
    g.hooks.activity(act({ state: "working" }));
    g.leave("conv_1");
    expect(g.view("conv_1")).toMatchObject({ state: "ended", ended: "left", hostActivity: [] });
    // An ended mirror refuses later states.
    g.hooks.activity(act());
    expect(refusals()).toContain("room.refused: pairing pH: room.activity refused: no_mirror");
  });

  it("takes a host agent whose id matches one of ours, refuses a wrong pairing and the 61st frame a minute, each audited", () => {
    const g = guest();
    // Agent ids are slugs per Orcie, so the host's agent can share an id with one of ours; it stays in hostActivity only.
    g.hooks.activity(act({ agentId: "me1" }));
    expect(g.view("conv_1")!.hostActivity).toEqual([{ agentId: "me1", name: "Host One", state: "working" }]);
    g.hooks.activity(act({ peerId: "pX", org: "Other Org", roomId: "room1" })); // no mirror of pX
    expect(refusals()).toEqual(["room.refused: pairing pX: room.activity refused: no_mirror"]);
    for (let i = 0; i < ROOM_LIMITS.activityPerMinute; i++) g.hooks.activity(act({ state: i % 2 ? "working" : "idle" }));
    g.hooks.activity(act({ state: "working" }));
    expect(refusals()).toHaveLength(3); // one before the loop, then the 60th and 61st in this minute of 60
    expect(refusals().at(-1)).toBe("room.refused: pairing pH: room.activity refused: rate");
    t += 60_000;
    g.hooks.activity(act({ state: "working" }));
    expect(refusals()).toHaveLength(3);
  });

  it("a cut pairing clears the host's agents' states", async () => {
    const g = guest();
    await g.hooks.invited({ ...invite, peerId: "pX", org: "Other Org", roomId: "room9" });
    g.hooks.activity(act());
    expect(g.view("conv_1")!.hostActivity).toHaveLength(1);
    g.peerCut("pH");
    expect(g.view("conv_1")!.hostActivity).toEqual([]);
  });
});

describe("#359 over a real link: both directions reach the other side's view", () => {
  let dirs: string[] = []; let servers: RunningServer[] = [];
  const now = Date.parse("2026-12-04T12:00:00Z");
  const clock = { now: () => new Date(now) };
  const j = (r: Response) => r.json() as Promise<any>;
  async function instance(name: string) {
    const dir = mkdtempSync(join(tmpdir(), "orcie-ral-")); dirs.push(dir);
    const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, clock, instanceName: name, peerTimers: false, peer: { host: "127.0.0.1", port: 0 } });
    servers.push(srv);
    const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
    const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const csrf = (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken as string;
    const call = (method: string, path: string, body?: unknown) => fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const get = async (path: string) => j(await call("GET", path));
    return { srv, call, get };
  }
  type I = Awaited<ReturnType<typeof instance>>;
  const until = async (f: () => Promise<boolean> | boolean, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error("timed out"); };
  const peersOf = async (x: I) => (await x.get("/api/peers")).peers as any[];
  async function pair(a: I, b: I) {
    const code = await j(await a.call("POST", "/api/peers/codes", {}));
    await b.call("POST", "/api/peers/accept", { code: code.code });
    await until(async () => (await peersOf(a)).length === 1 && (await peersOf(a))[0].connected === true);
    const pa = (await peersOf(a))[0], pb = (await peersOf(b))[0];
    await a.call("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint });
    await b.call("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint });
    await until(async () => (await peersOf(a)).length === 1 && (await peersOf(a))[0].state === "active" && (await peersOf(b))[0].state === "active");
    return { aToB: pa.id as string, bToA: pb.id as string };
  }
  beforeEach(() => { dirs = []; servers = []; });
  afterEach(async () => { for (const s of servers) await s.stop(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

  it("host and guest see each other's agents' state and tool, and the owner's stream gets room_activity events", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB, bToA } = await pair(a, b);
    const aag = a.srv.store.createAgent({ name: "Alpha One", providerId: "fake", model: "fake" });
    const bag = b.srv.store.createAgent({ name: "Beta Two", providerId: "fake", model: "fake" });
    const created = a.srv.store.createRoom({ title: "Plan", agentIds: [aag.id] });
    if (created === "no-agent") throw new Error("no room");
    const shared = created.id;
    a.srv.roomsForTest!.share(shared, aToB);
    // The mirror on B (the real guest hook creates it and its notice).
    b.srv.roomsForTest!.guest.invited({ peerId: bToA, org: "Alpha", roomId: shared, roomName: "Plan", orgs: [] });
    const convs = (await b.get("/api/conversations")).conversations as any[];
    const mirror = convs.find((c) => c.kind === "room" && c.mirror);
    expect(mirror).toBeDefined();
    // B adds its own agent to the mirror: the host learns it is in the room.
    expect((await b.call("POST", `/api/conversations/${mirror.id}/mirror/agents`, { agentId: bag.id })).status).toBe(200);
    await until(() => a.srv.roomsForTest!.members(shared).length === 1);

    // Owner stream events, as the web will receive them.
    const aEvents: any[] = [], bEvents: any[] = [];
    a.srv.store.onEvent((_id, json) => { const ev = JSON.parse(json); if (ev.type === "room_activity") aEvents.push(ev); });
    b.srv.store.onEvent((_id, json) => { const ev = JSON.parse(json); if (ev.type === "room_activity") bEvents.push(ev); });

    // Host -> guest: A's agent works, uses a web tool, then goes idle.
    a.srv.store.publishEvent({ type: "typing", conversationId: shared, agentId: aag.id, on: true });
    await until(async () => ((await b.get("/api/conversations")).conversations.find((c: any) => c.id === mirror.id)?.mirror?.hostActivity ?? []).length > 0);
    const viewB = async () => ((await b.get("/api/conversations")).conversations.find((c: any) => c.id === mirror.id)) as any;
    expect((await viewB()).mirror.hostActivity).toEqual([{ agentId: aag.id, name: "Alpha One", state: "working" }]);
    a.srv.store.publishEvent({ type: "activity", conversationId: shared, agentId: aag.id, item: { id: "t1", tool: "WebFetch", summary: "Reading example.com", startedAt: new Date(now).toISOString(), hasDetail: false, tainted: false } });
    await until(async () => (await viewB()).mirror.hostActivity[0]?.state === "browsing");
    expect((await viewB()).mirror.hostActivity).toEqual([{ agentId: aag.id, name: "Alpha One", state: "browsing", tool: "WebFetch" }]);
    a.srv.store.publishEvent({ type: "activity", conversationId: shared, agentId: aag.id, update: { id: "t1", ok: true, endedAt: new Date(now).toISOString() } });
    await until(async () => (await viewB()).mirror.hostActivity[0]?.state === "working" && !(await viewB()).mirror.hostActivity[0]?.tool);
    a.srv.store.publishEvent({ type: "typing", conversationId: shared, agentId: aag.id, on: false });
    await until(async () => (await viewB()).mirror.hostActivity[0]?.state === "idle");
    await until(() => bEvents.some((e) => e.state === "idle" && e.agentId === aag.id));
    expect(bEvents[0]).toMatchObject({ type: "room_activity", conversationId: mirror.id, agentId: aag.id, name: "Alpha One", state: "working" });
    expect(bEvents.every((e) => e.conversationId === mirror.id && e.agentId === aag.id)).toBe(true);

    // Guest -> host: B's agent works and the host owner's room view shows it on the remote member.
    b.srv.store.publishEvent({ type: "typing", conversationId: mirror.id, agentId: bag.id, on: true });
    await until(async () => {
      const cs = (await a.get("/api/conversations")).conversations as any[];
      return cs.find((c) => c.id === shared)?.remoteMembers?.some((m: any) => m.agentId === bag.id && m.state === "working") === true;
    });
    b.srv.store.publishEvent({ type: "activity", conversationId: mirror.id, agentId: bag.id, item: { id: "t2", tool: "Bash", summary: "Bash", startedAt: new Date(now).toISOString(), hasDetail: false, tainted: false } });
    await until(async () => {
      const cs = (await a.get("/api/conversations")).conversations as any[];
      return cs.find((c) => c.id === shared)?.remoteMembers?.some((m: any) => m.agentId === bag.id && m.tool === "Bash") === true;
    });
    expect(a.srv.roomsForTest!.members(shared)).toEqual([{ peerId: aToB, agentRef: bag.id, name: "Beta Two" }]);
    const hostRoom = (await a.get("/api/conversations")).conversations.find((c: any) => c.id === shared);
    expect(hostRoom.remoteMembers).toEqual([{ peerId: aToB, agentId: bag.id, name: "Beta Two", org: "Beta", state: "working", tool: "Bash" }]);
    b.srv.store.publishEvent({ type: "typing", conversationId: mirror.id, agentId: bag.id, on: false });
    await until(async () => {
      const cs = (await a.get("/api/conversations")).conversations as any[];
      return cs.find((c) => c.id === shared)?.remoteMembers?.some((m: any) => m.agentId === bag.id && m.state === "idle") === true;
    });
    await until(() => aEvents.some((e) => e.state === "working" && e.agentId === bag.id));
    expect(aEvents.find((e) => e.state === "working" && e.agentId === bag.id)).toMatchObject({ name: "Beta Two" });
    expect(aEvents.every((e) => e.conversationId === shared && e.agentId === bag.id)).toBe(true);
    // Members never receive the room_activity event (owner-only in the stream filter).
    expect(JSON.stringify((await a.get("/api/conversations")).conversations)).not.toContain("room_activity");
  });
});
