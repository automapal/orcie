// C4 part 1 (docs/design/c4-rooms.md sections 2 and 7; tests 8, 12, 15, 16): what the host accepts from a guest. The receiver is not wired
// into the peer link yet; these tests call its handlers the way the registry would.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSqliteNetRooms, type NetRoomStore } from "../src/adapters/sqlite-netrooms.js";
import { createRoomReceiver, type RoomReceiverDeps } from "../src/domain/room-receiver.js";

let dir = "", store: (NetRoomStore & { close(): void }) | undefined;
let t0 = Date.parse("2026-12-08T10:00:00Z");
let peers: Record<string, { state: string; name: string }> = {};
let audits: Array<{ kind: string; detail: string }> = [];
let replies: any[] = [];
const dirs: string[] = [];
const boot = (extra: Partial<RoomReceiverDeps> = {}) => createRoomReceiver({ store: store!, peer: (id) => peers[id], audit: (kind, detail) => audits.push({ kind, detail }), now: () => new Date(t0), hooks: { reply: (r) => { replies.push(r); } }, ...extra });
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "orcie-rr-")); dirs.push(dir); store = openSqliteNetRooms(dir, "w");
  t0 = Date.parse("2026-12-08T10:00:00Z"); peers = { pA: { state: "active", name: "Alpha Org" }, pB: { state: "active", name: "Beta Org" } }; audits = []; replies = [];
});
afterEach(() => { store?.close(); store = undefined; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const LIM = { agentsPerRoom: 10, roomsPerPeer: 50 };
const join_ = (roomId: string, peerId: string, agentRef: string) => store!.addMember({ roomId, peerId, agentRef, delivery: "all", joinedAt: new Date(t0).toISOString() }, LIM);
let n = 0;
const frame = (t: string, body: Record<string, unknown>) => ({ t, seq: ++n, ts: t0, ...body });
const reply = (peerId: string, roomId: string, agentId: string, text = "hello") => ({ peerId, frame: frame("room.reply", { roomId, agentId, text, inReplyTo: 1 }) });
const refusals = () => audits.filter((a) => a.kind === "room.refused").map((a) => a.detail);

describe("C4 receiver: who may send what", () => {
  it("a reply from an agent that is in the room reaches the hook with the org from the pairing record", async () => {
    const r = boot(); join_("r1", "pA", "ag1");
    await r.handlers["room.reply"](reply("pA", "r1", "ag1", "hi there"));
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({ peerId: "pA", org: "Alpha Org", roomId: "r1", agentRef: "ag1", text: "hi there", inReplyTo: 1 });
    expect(refusals()).toEqual([]);
  });

  it("a frame that claims a sender or an org is refused: the host never trusts a name from a frame (tests 8, 15)", async () => {
    const r = boot(); join_("r1", "pA", "ag1");
    for (const extra of [{ sender: { org: "Beta Org", displayName: "Boss", kind: "person" } }, { org: "Beta Org" }, { displayName: "Owner" }]) {
      await r.handlers["room.reply"]({ peerId: "pA", frame: frame("room.reply", { roomId: "r1", agentId: "ag1", text: "x", inReplyTo: 1, ...extra }) });
    }
    expect(replies).toEqual([]);
    expect(refusals()).toEqual(Array(3).fill("pairing pA: room.reply refused: bad_frame"));
  });

  it("a guest cannot speak for another peer's agent or room, or for an agent that is not in the room", async () => {
    const r = boot(); join_("r1", "pA", "ag1");
    await r.handlers["room.reply"](reply("pB", "r1", "ag1"));       // B using A's room and agent
    await r.handlers["room.reply"](reply("pA", "r1", "ag-other"));  // A's other agent, not invited
    await r.handlers["room.reply"](reply("pA", "r-other", "ag1"));  // a room A is not in
    expect(replies).toEqual([]);
    expect(refusals()).toEqual(["pairing pB: room.reply refused: not_in_room", "pairing pA: room.reply refused: not_in_room", "pairing pA: room.reply refused: not_in_room"]);
  });

  it("only an active pairing's frames are acted on", async () => {
    const r = boot(); join_("r1", "pA", "ag1");
    peers["pA"] = { state: "cut", name: "Alpha Org" };
    await r.handlers["room.reply"](reply("pA", "r1", "ag1"));
    peers["pA"] = { state: "pending_confirm", name: "Alpha Org" };
    await r.handlers["room.reply"](reply("pA", "r1", "ag1"));
    expect(replies).toEqual([]);
    expect(refusals()).toEqual(Array(2).fill("pairing pA: room.reply refused: pairing_not_active"));
  });

  it("a frame of the wrong type for the handler, or bad input, is refused before anything is written", async () => {
    const r = boot();
    const bad = ["x".repeat(101), "a b", "a\nb", "a\u0000b", "", 7, null, { a: 1 }];
    for (const roomId of bad) await r.handlers["room.leave"]({ peerId: "pA", frame: frame("room.leave", { roomId, agentId: "ag1" }) });
    for (const agentId of bad) await r.handlers["room.invite.answer"]({ peerId: "pA", frame: frame("room.invite.answer", { roomId: "r1", agentId, accept: true }) });
    await r.handlers["room.leave"]({ peerId: "pA", frame: frame("room.reply", { roomId: "r1", agentId: "ag1", text: "x", inReplyTo: 1 }) });
    expect(refusals()).toHaveLength(bad.length * 2 + 1);
    expect(refusals().every((d) => d.endsWith("bad_frame"))).toBe(true);
    expect(store!.roomsOfPeer("pA")).toBe(0); expect(store!.members("r1")).toEqual([]);
    expect(store!.hasLeft("r1", "pA", "ag1")).toBe(false);
  });

  it("the audit rows name the frame type and the reason only, never the frame's text or ids", async () => {
    const r = boot();
    await r.handlers["room.reply"](reply("pA", "SECRET-ROOM", "SECRET-AGENT", "SECRET-TEXT"));
    expect(refusals()).toHaveLength(1);
    expect(JSON.stringify(audits)).not.toMatch(/SECRET/);
  });
});

describe("C4 receiver: leaving is final (test 16)", () => {
  it("after room.leave, a reply, a second leave and an invite answer for that pair are refused, also after a restart", async () => {
    let r = boot(); join_("r1", "pA", "ag1");
    store!.addInvite({ roomId: "r1", peerId: "pA", agentRef: "ag1", delivery: "all", createdAt: new Date(t0).toISOString(), expiresAt: new Date(t0 + 1e6).toISOString() });
    await r.handlers["room.leave"]({ peerId: "pA", frame: frame("room.leave", { roomId: "r1", agentId: "ag1" }) });
    expect(store!.member("r1", "pA", "ag1")).toBeUndefined();
    const again = async () => {
      await r.handlers["room.reply"](reply("pA", "r1", "ag1"));
      await r.handlers["room.leave"]({ peerId: "pA", frame: frame("room.leave", { roomId: "r1", agentId: "ag1" }) });
      await r.handlers["room.invite.answer"]({ peerId: "pA", frame: frame("room.invite.answer", { roomId: "r1", agentId: "ag1", accept: true }) });
    };
    await again();
    expect(replies).toEqual([]); expect(store!.member("r1", "pA", "ag1")).toBeUndefined();
    expect(refusals()).toEqual(Array(3).fill(0).map((_, i) => `pairing pA: ${["room.reply", "room.leave", "room.invite.answer"][i]} refused: left`));
    // The server restarts: the database is the only memory.
    store!.close(); store = openSqliteNetRooms(dir, "w"); r = boot(); audits = [];
    await again();
    expect(replies).toEqual([]); expect(store!.member("r1", "pA", "ag1")).toBeUndefined();
    expect(refusals()).toHaveLength(3);
    // The store itself also refuses to add the pair back.
    expect(join_("r1", "pA", "ag1")).toEqual({ ok: false, reason: "left" });
  });

  it("a leave from one agent leaves the room's other agents of that peer alone", async () => {
    const r = boot(); join_("r1", "pA", "ag1"); join_("r1", "pA", "ag2");
    await r.handlers["room.leave"]({ peerId: "pA", frame: frame("room.leave", { roomId: "r1", agentId: "ag1" }) });
    await r.handlers["room.reply"](reply("pA", "r1", "ag2"));
    expect(replies).toHaveLength(1);
  });
});

describe("C4 receiver: limits (test 12)", () => {
  it("the 61st reply in a minute is refused, and the next minute starts fresh", async () => {
    const r = boot(); join_("r1", "pA", "ag1");
    for (let i = 0; i < 60; i++) await r.handlers["room.reply"](reply("pA", "r1", "ag1", `m${i}`));
    expect(replies).toHaveLength(60);
    await r.handlers["room.reply"](reply("pA", "r1", "ag1", "m60"));
    expect(replies).toHaveLength(60); expect(refusals()).toEqual(["pairing pA: room.reply refused: rate"]);
    t0 += 61_000;
    await r.handlers["room.reply"](reply("pA", "r1", "ag1", "later"));
    expect(replies).toHaveLength(61);
  });

  it("the limit is per peer", async () => {
    const r = boot(); join_("r1", "pA", "ag1"); join_("r1", "pB", "bg1");
    for (let i = 0; i < 60; i++) await r.handlers["room.reply"](reply("pA", "r1", "ag1"));
    await r.handlers["room.reply"](reply("pB", "r1", "bg1"));
    expect(replies).toHaveLength(61);
  });

  it("the 51st room for a peer and the 11th remote agent in a room are refused, from an invite answer", async () => {
    const r = boot();
    const invite = (roomId: string, peerId: string, agentRef: string) => store!.addInvite({ roomId, peerId, agentRef, delivery: "all", createdAt: new Date(t0).toISOString(), expiresAt: new Date(t0 + 1e6).toISOString() });
    const accept = (roomId: string, peerId: string, agentRef: string) => r.handlers["room.invite.answer"]({ peerId, frame: frame("room.invite.answer", { roomId, agentId: agentRef, accept: true }) });
    for (let i = 0; i < 50; i++) { invite(`room${i}`, "pA", "ag"); await accept(`room${i}`, "pA", "ag"); }
    expect(store!.roomsOfPeer("pA")).toBe(50);
    invite("room50", "pA", "ag"); await accept("room50", "pA", "ag");
    expect(store!.roomsOfPeer("pA")).toBe(50); expect(store!.member("room50", "pA", "ag")).toBeUndefined();
    expect(refusals()).toEqual(["pairing pA: room.invite.answer refused: peer_full"]);
    audits = [];
    // Ten agents from ten peers in one room, an eleventh refused.
    for (let i = 0; i < 10; i++) { peers[`q${i}`] = { state: "active", name: `Org ${i}` }; invite("big", `q${i}`, "a"); await accept("big", `q${i}`, "a"); }
    expect(store!.members("big")).toHaveLength(10);
    peers["q10"] = { state: "active", name: "Org 10" }; invite("big", "q10", "a"); await accept("big", "q10", "a");
    expect(store!.members("big")).toHaveLength(10);
    expect(refusals()).toEqual(["pairing q10: room.invite.answer refused: room_full"]);
  });
});

describe("C4 receiver: invite answers and acks", () => {
  const inv = (roomId: string, peerId: string, agentRef: string, ttl = 1e6) => store!.addInvite({ roomId, peerId, agentRef, delivery: "mentions", createdAt: new Date(t0).toISOString(), expiresAt: new Date(t0 + ttl).toISOString() });
  const ans = (r: ReturnType<typeof boot>, roomId: string, agentId: string, accept: boolean, peerId = "pA") => r.handlers["room.invite.answer"]({ peerId, frame: frame("room.invite.answer", { roomId, agentId, accept }) });

  it("an answer with no invite, or to an expired invite, or from another peer, adds nothing", async () => {
    const r = boot();
    await ans(r, "r1", "ag1", true);
    inv("r1", "pA", "ag1", 1000); t0 += 2000;
    await ans(r, "r1", "ag1", true);
    inv("r2", "pA", "ag1"); await ans(r, "r2", "ag1", true, "pB");
    expect(store!.members("r1")).toEqual([]); expect(store!.members("r2")).toEqual([]);
    expect(refusals()).toEqual(["pairing pA: room.invite.answer refused: no_invite", "pairing pA: room.invite.answer refused: no_invite", "pairing pB: room.invite.answer refused: no_invite"]);
  });

  it("accept adds the agent with the invite's delivery mode and calls joined; the invite is used up", async () => {
    const joined: any[] = []; const r = boot({ hooks: { joined: (j) => joined.push(j) } });
    inv("r1", "pA", "ag1"); await ans(r, "r1", "ag1", true);
    expect(store!.member("r1", "pA", "ag1")).toMatchObject({ delivery: "mentions" }); expect(joined).toEqual([{ peerId: "pA", roomId: "r1", agentRef: "ag1" }]);
    await ans(r, "r1", "ag1", true);
    expect(refusals()).toEqual(["pairing pA: room.invite.answer refused: no_invite"]);
  });

  it("decline leaves nothing behind", async () => {
    const r = boot(); inv("r1", "pA", "ag1"); await ans(r, "r1", "ag1", false);
    expect(store!.members("r1")).toEqual([]); expect(store!.invite("r1", "pA", "ag1", new Date(t0))).toBeUndefined(); expect(store!.hasLeft("r1", "pA", "ag1")).toBe(false);
  });

  it("an ack only moves forward, and only for a room the peer is in", async () => {
    const r = boot(); join_("r1", "pA", "ag1");
    const ack = (peerId: string, roomId: string, upTo: number) => r.handlers["room.ack"]({ peerId, frame: frame("room.ack", { roomId, upTo }) });
    await ack("pA", "r1", 5); await ack("pA", "r1", 3);
    expect(store!.member("r1", "pA", "ag1")!.ackedUpTo).toBe(5);
    await ack("pB", "r1", 9); await ack("pA", "nope", 9);
    expect(store!.member("r1", "pA", "ag1")!.ackedUpTo).toBe(5);
    expect(refusals()).toEqual(["pairing pB: room.ack refused: not_in_room", "pairing pA: room.ack refused: not_in_room"]);
  });
});

describe("C4 receiver: a cut pairing", () => {
  it("removes the peer's memberships and invites, keeps what has left, and later frames are refused", async () => {
    const r = boot(); join_("r1", "pA", "ag1"); join_("r2", "pA", "ag1"); join_("r1", "pB", "bg1");
    await r.handlers["room.leave"]({ peerId: "pA", frame: frame("room.leave", { roomId: "r2", agentId: "ag1" }) });
    r.peerCut("pA"); peers["pA"] = { state: "cut", name: "Alpha Org" };
    expect(store!.members("r1").map((m) => m.peerId)).toEqual(["pB"]); expect(store!.roomsOfPeer("pA")).toBe(0);
    expect(store!.hasLeft("r2", "pA", "ag1")).toBe(true);
    await r.handlers["room.reply"](reply("pA", "r1", "ag1"));
    expect(replies).toEqual([]);
  });
});

describe("C4 receiver: not wired in yet", () => {
  it("nothing in the server registers a room frame handler in this commit", () => {
    for (const f of ["src/adapters/http/server.ts", "src/adapters/peer-link.ts", "src/main.ts"]) {
      const src = readFileSync(join(__dirname, "..", f), "utf8");
      expect(src, f).not.toMatch(/room-receiver|createRoomReceiver|register\(\s*["']room\./);
    }
  });
});
