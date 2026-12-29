// C4 (docs/design/c4-rooms.md sections 2 and 7; tests 8, 12, 15, 16): what the host accepts from a guest. These tests call the receiver's
// handlers the way the peer link's registry does.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ROOM_LIMITS } from "@orcie/contract";
import { openSqliteNetRooms, ORG_REF, type NetRoomStore } from "../../src/adapters/sqlite-netrooms.js";
import { createRoomReceiver, type RoomReceiverDeps } from "../../src/domain/room-receiver.js";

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
const join_ = (roomId: string, peerId: string, agentRef: string) => store!.addMember({ roomId, peerId, agentRef, name: `Agent ${agentRef}`, delivery: "all", joinedAt: new Date(t0).toISOString() }, LIM);
let n = 0;
const frame = (t: string, body: Record<string, unknown>) => ({ t, seq: ++n, ts: t0, ...body });
const reply = (peerId: string, roomId: string, agentId: string, text = "hello") => ({ peerId, frame: frame("room.reply", { roomId, agentId, text, inReplyTo: 1 }) });
const share = (roomId: string, peerId: string) => store!.addInvite({ roomId, peerId, agentRef: ORG_REF, delivery: "all", createdAt: new Date(t0).toISOString(), expiresAt: new Date(t0 + 1e9).toISOString() });
const agents = (peerId: string, roomId: string, body: Record<string, unknown>) => ({ peerId, frame: frame("room.agents", { roomId, ...body }) });
const add = (id: string, displayName = `Agent ${id}`) => ({ agentId: id, displayName });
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
    expect(refusals()).toEqual(["pairing pA: room.reply refused: bad_frame"]); // #122: one row a minute per peer, type and reason
  });

  it("C4 test 8 [automapal-orcie-be-2]: a guest cannot speak for another peer's agent or room, or for an agent that is not in the room", async () => {
    const r = boot(); join_("r1", "pA", "ag1");
    await r.handlers["room.reply"](reply("pB", "r1", "ag1"));       // B using A's room and agent
    await r.handlers["room.reply"](reply("pA", "r1", "ag-other"));  // A's other agent, not invited
    await r.handlers["room.reply"](reply("pA", "r-other", "ag1"));  // a room A is not in
    expect(replies).toEqual([]);
    expect(refusals()).toEqual(["pairing pB: room.reply refused: not_in_room", "pairing pA: room.reply refused: not_in_room"]);
  });

  it("only an active pairing's frames are acted on", async () => {
    const r = boot(); join_("r1", "pA", "ag1");
    peers["pA"] = { state: "cut", name: "Alpha Org" };
    await r.handlers["room.reply"](reply("pA", "r1", "ag1"));
    peers["pA"] = { state: "pending_confirm", name: "Alpha Org" };
    await r.handlers["room.reply"](reply("pA", "r1", "ag1"));
    expect(replies).toEqual([]);
    expect(refusals()).toEqual(["pairing pA: room.reply refused: pairing_not_active"]);
  });

  it("a frame of the wrong type for the handler, or bad input, is refused before anything is written", async () => {
    const r = boot();
    const bad = ["x".repeat(101), "a b", "a\nb", "a\u0000b", "", 7, null, { a: 1 }];
    for (const roomId of bad) await r.handlers["room.leave"]({ peerId: "pA", frame: frame("room.leave", { roomId, agentId: "ag1" }) });
    for (const agentId of bad) await r.handlers["room.agents"](agents("pA", "r1", { add: [{ agentId, displayName: "A" }] }));
    await r.handlers["room.leave"]({ peerId: "pA", frame: frame("room.reply", { roomId: "r1", agentId: "ag1", text: "x", inReplyTo: 1 }) });
    expect(refusals()).toEqual(["pairing pA: room.leave refused: bad_frame", "pairing pA: room.agents refused: bad_frame"]);
    expect(refusals().every((d) => d.endsWith("bad_frame"))).toBe(true);
    expect(store!.roomsOfPeer("pA")).toBe(0); expect(store!.members("r1")).toEqual([]);
    expect(store!.hasLeft("r1", "pA", "ag1")).toBe(false);
  });

  it("C4 test 12: a frame over 32 KiB is refused and audited, even when every field is in its own limit [automapal-orcie-be-3]", async () => {
    // A lone surrogate is one character of text but six bytes once serialized ("\ud800"), so a text well inside textMax
    // can make a frame larger than frameMaxBytes: only the size check tells these two replies apart.
    const r = boot(); join_("r1", "pA", "ag1");
    const size = (text: string) => new TextEncoder().encode(JSON.stringify(reply("pA", "r1", "ag1", text).frame)).length;
    const under = "\ud800".repeat(5400), over = "\ud800".repeat(5500);
    expect(over.length).toBeLessThan(ROOM_LIMITS.textMax);
    expect(size(under)).toBeLessThanOrEqual(ROOM_LIMITS.frameMaxBytes);
    expect(size(over)).toBeGreaterThan(ROOM_LIMITS.frameMaxBytes);
    await r.handlers["room.reply"](reply("pA", "r1", "ag1", over));
    expect(replies).toEqual([]);
    expect(refusals()).toEqual(["pairing pA: room.reply refused: bad_frame"]);
    await r.handlers["room.reply"](reply("pA", "r1", "ag1", under));
    expect(replies).toHaveLength(1);
    expect(refusals()).toHaveLength(1);
  });

  it("the audit rows name the frame type and the reason only, never the frame's text or ids", async () => {
    const r = boot();
    await r.handlers["room.reply"](reply("pA", "SECRET-ROOM", "SECRET-AGENT", "SECRET-TEXT"));
    expect(refusals()).toHaveLength(1);
    expect(JSON.stringify(audits)).not.toMatch(/SECRET/);
  });
});

describe("C4 receiver: leaving is final (test 16)", () => {
  it("after room.leave, a reply, a second leave and an add for that pair are refused, also after a restart", async () => {
    let r = boot(); join_("r1", "pA", "ag1");
    share("r1", "pA");
    await r.handlers["room.leave"]({ peerId: "pA", frame: frame("room.leave", { roomId: "r1", agentId: "ag1" }) });
    expect(store!.member("r1", "pA", "ag1")).toBeUndefined();
    const again = async () => {
      await r.handlers["room.reply"](reply("pA", "r1", "ag1"));
      await r.handlers["room.leave"]({ peerId: "pA", frame: frame("room.leave", { roomId: "r1", agentId: "ag1" }) });
      await r.handlers["room.agents"](agents("pA", "r1", { add: [add("ag1")] }));
    };
    await again();
    expect(replies).toEqual([]); expect(store!.member("r1", "pA", "ag1")).toBeUndefined();
    expect(refusals()).toEqual(Array(3).fill(0).map((_, i) => `pairing pA: ${["room.reply", "room.leave", "room.agents"][i]} refused: left`));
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
  it("the 21st reply in a minute is refused, and the next minute starts fresh", async () => {
    const r = boot(); join_("r1", "pA", "ag1");
    for (let i = 0; i < 20; i++) await r.handlers["room.reply"](reply("pA", "r1", "ag1", `m${i}`));
    expect(replies).toHaveLength(20);
    await r.handlers["room.reply"](reply("pA", "r1", "ag1", "m20"));
    expect(replies).toHaveLength(20); expect(refusals()).toEqual(["pairing pA: room.reply refused: rate"]);
    t0 += 61_000;
    await r.handlers["room.reply"](reply("pA", "r1", "ag1", "later"));
    expect(replies).toHaveLength(21);
  });

  it("the limit is per peer", async () => {
    const r = boot(); join_("r1", "pA", "ag1"); join_("r1", "pB", "bg1");
    for (let i = 0; i < 20; i++) await r.handlers["room.reply"](reply("pA", "r1", "ag1"));
    await r.handlers["room.reply"](reply("pB", "r1", "bg1"));
    expect(replies).toHaveLength(21);
  });

  it("the 51st room for a peer and the 11th remote agent in a room are refused, from room.agents", async () => {
    const r = boot();
    for (let i = 0; i < 50; i++) { t0 += 3_700_000; share(`room${i}`, "pA"); await r.handlers["room.agents"](agents("pA", `room${i}`, { add: [add("ag")] })); }
    expect(store!.roomsOfPeer("pA")).toBe(50);
    t0 += 3_700_000; share("room50", "pA"); await r.handlers["room.agents"](agents("pA", "room50", { add: [add("ag")] }));
    expect(store!.roomsOfPeer("pA")).toBe(50); expect(store!.member("room50", "pA", "ag")).toBeUndefined();
    expect(refusals()).toEqual(["pairing pA: room.agents refused: peer_full"]);
    audits = [];
    for (let i = 0; i < 10; i++) { peers[`q${i}`] = { state: "active", name: `Org ${i}` }; share("big", `q${i}`); await r.handlers["room.agents"](agents(`q${i}`, "big", { add: [add("a")] })); }
    expect(store!.members("big")).toHaveLength(10);
    peers["q10"] = { state: "active", name: "Org 10" }; share("big", "q10"); await r.handlers["room.agents"](agents("q10", "big", { add: [add("a")] }));
    expect(store!.members("big")).toHaveLength(10);
    expect(refusals()).toEqual(["pairing q10: room.agents refused: room_full"]);
  });

  it("C4 test 12: a room.agents frame naming more than agentsPerFrame agents is refused and audited, joins no one and spends no change budget [automapal-orcie-be-2]", async () => {
    const r = boot(); share("r1", "pA");
    const many = Array.from({ length: ROOM_LIMITS.agentsPerFrame + 1 }, (_, i) => `a${i}`);
    await r.handlers["room.agents"](agents("pA", "r1", { add: many.map((x) => add(x)) }));
    expect(store!.members("r1")).toEqual([]);
    expect(refusals()).toEqual(["pairing pA: room.agents refused: bad_frame"]);
    t0 += 61_000; audits = []; // the audit is one row a minute per peer
    await r.handlers["room.agents"](agents("pA", "r1", { remove: many }));
    expect(refusals()).toEqual(["pairing pA: room.agents refused: bad_frame"]);
    // Neither refused frame used the hour's 30 changes: three frames of agentsPerFrame changes still go through.
    audits = [];
    const ten = many.slice(0, ROOM_LIMITS.agentsPerFrame);
    await r.handlers["room.agents"](agents("pA", "r1", { add: ten.map((x) => add(x)) }));
    await r.handlers["room.agents"](agents("pA", "r1", { remove: ten }));
    await r.handlers["room.agents"](agents("pA", "r1", { add: ten.map((x) => add(x)) }));
    expect(refusals()).toEqual([]);
    expect(store!.members("r1")).toHaveLength(ROOM_LIMITS.agentsPerFrame);
  });

  it("the 31st agent change in an hour is refused, and the hour starts fresh", async () => {
    const r = boot(); share("r1", "pA");
    for (let i = 0; i < 10; i++) await r.handlers["room.agents"](agents("pA", "r1", { add: [add(`a${i}`)], remove: [`a${i}`], }));
    // 10 frames of 2 changes = 20; one more frame of 10 adds would be 30, the next change is the 31st.
    await r.handlers["room.agents"](agents("pA", "r1", { remove: ["a0", "a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8", "a9"] }));
    expect(refusals().filter((x) => x.endsWith("rate"))).toEqual([]);
    audits = [];
    await r.handlers["room.agents"](agents("pA", "r1", { remove: ["a1"] }));
    expect(refusals()).toEqual(["pairing pA: room.agents refused: rate"]);
    t0 += 3_700_000; audits = [];
    await r.handlers["room.agents"](agents("pA", "r1", { add: [add("fresh")] }));
    expect(store!.member("r1", "pA", "fresh")).toBeDefined();
  });
});

describe("C4 receiver: room.agents, the whole Orcie leaving, and acks", () => {
  it("C4 test 8 [automapal-orcie-be-2]: an add for a room that is not shared with this pairing is refused, and so is one from another pairing", async () => {
    const r = boot();
    await r.handlers["room.agents"](agents("pA", "r1", { add: [add("ag1")] }));
    share("r1", "pA"); await r.handlers["room.agents"](agents("pB", "r1", { add: [add("bg1")] }));
    expect(store!.members("r1")).toEqual([]);
    expect(refusals()).toEqual(["pairing pA: room.agents refused: not_shared", "pairing pB: room.agents refused: not_shared"]);
  });

  it("an add of the pairing's own agent joins it under the pairing's org; the name is only a label; the share stays for more adds", async () => {
    const joined: any[] = []; const r = boot({ hooks: { joined: (j) => joined.push(j) } });
    share("r1", "pA");
    await r.handlers["room.agents"](agents("pA", "r1", { add: [add("ag1", "Scout")] }));
    await r.handlers["room.agents"](agents("pA", "r1", { add: [add("ag2", "Writer")] }));
    expect(store!.members("r1").map((m) => [m.agentRef, m.name])).toEqual([["ag1", "Scout"], ["ag2", "Writer"]]);
    expect(joined).toEqual([{ peerId: "pA", org: "Alpha Org", roomId: "r1", agentRef: "ag1", name: "Scout" }, { peerId: "pA", org: "Alpha Org", roomId: "r1", agentRef: "ag2", name: "Writer" }]);
    await r.handlers["room.agents"](agents("pA", "r1", { add: [add("ag1", "Scout")] }));
    expect(refusals()).toEqual(["pairing pA: room.agents refused: already_in"]);
  });

  it("C4 test 3 [automapal-orcie-be-2]: an add naming another side's agent never takes it over: the add only ever joins an agent of the sending pairing", async () => {
    const joined: any[] = []; const r = boot({ hooks: { joined: (j) => joined.push(j) } });
    share("r1", "pA"); share("r1", "pB"); join_("r1", "pB", "bg1");
    await r.handlers["room.agents"](agents("pA", "r1", { add: [add("bg1", "Not Mine")] }));
    expect(store!.member("r1", "pB", "bg1")).toMatchObject({ peerId: "pB", agentRef: "bg1" }); // the other pairing's agent is untouched
    expect(joined).toEqual([{ peerId: "pA", org: "Alpha Org", roomId: "r1", agentRef: "bg1", name: "Not Mine" }]); // keyed by the sender's pairing, labelled with its org
    await r.handlers["room.agents"](agents("pB", "r1", { remove: ["bg1"] }));
    expect(store!.member("r1", "pA", "bg1")).toBeDefined(); // and pB's remove can't take pA's
  });

  it("C4 test 3 [automapal-orcie-be-2]: a remove takes only an agent this pairing has in the room; a remove of anything else is refused", async () => {
    const left: any[] = []; const r = boot({ hooks: { left: (l) => left.push(l) } });
    share("r1", "pA"); join_("r1", "pA", "ag1"); join_("r1", "pB", "bg1");
    await r.handlers["room.agents"](agents("pA", "r1", { remove: ["bg1", "nope", "ag1"] }));
    expect(store!.member("r1", "pB", "bg1")).toBeDefined(); expect(store!.member("r1", "pA", "ag1")).toBeUndefined();
    expect(left).toEqual([{ peerId: "pA", org: "Alpha Org", roomId: "r1", agentRef: "ag1", name: "Agent ag1" }]);
    expect(refusals()).toEqual(["pairing pA: room.agents refused: not_in_room"]);
  });

  it("C4 test 3 [automapal-orcie-be-2]: the guest taking out its own agent is not final: the same pairing may add it back; the host's removal stays final", async () => {
    const r = boot(); share("r1", "pA");
    await r.handlers["room.agents"](agents("pA", "r1", { add: [add("ag1", "Scout")] }));
    await r.handlers["room.agents"](agents("pA", "r1", { remove: ["ag1"] }));
    expect(store!.member("r1", "pA", "ag1")).toBeUndefined();
    await r.handlers["room.agents"](agents("pA", "r1", { add: [add("ag1", "Scout")] }));
    expect(store!.member("r1", "pA", "ag1")).toMatchObject({ agentRef: "ag1", name: "Scout" });
    expect(refusals()).toEqual([]);
    // The host removes it (what DELETE …/remote-members/:peerId/:agentId does): now a re-add is refused, and the guest hears room.leave.
    store!.leave("r1", "pA", "ag1", new Date(t0));
    await r.handlers["room.agents"](agents("pA", "r1", { add: [add("ag1", "Scout")] }));
    expect(store!.member("r1", "pA", "ag1")).toBeUndefined();
    expect(refusals()).toEqual(["pairing pA: room.agents refused: left"]);
  });

  it("room.leave without an agent takes the whole Orcie out of this room only, and it cannot add or reply there again (test 16)", async () => {
    const left: any[] = []; const r = boot({ hooks: { reply: (x) => { replies.push(x); }, left: (l) => left.push(l) } });
    share("r1", "pA"); share("r2", "pA"); join_("r1", "pA", "ag1"); join_("r1", "pA", "ag2"); join_("r2", "pA", "ag1");
    await r.handlers["room.leave"]({ peerId: "pA", frame: frame("room.leave", { roomId: "r1" }) });
    expect(store!.members("r1")).toEqual([]); expect(left).toHaveLength(2);
    expect(store!.member("r2", "pA", "ag1")).toBeDefined(); expect(store!.invite("r2", "pA", ORG_REF, new Date(t0))).toBeDefined();
    await r.handlers["room.reply"](reply("pA", "r1", "ag1"));
    await r.handlers["room.agents"](agents("pA", "r1", { add: [add("ag1")] }));
    await r.handlers["room.leave"]({ peerId: "pA", frame: frame("room.leave", { roomId: "r1" }) });
    expect(replies).toEqual([]); expect(store!.members("r1")).toEqual([]);
    expect(refusals()).toEqual(["left", "left", "left"].map((x, i) => `pairing pA: ${["room.reply", "room.agents", "room.leave"][i]} refused: ${x}`));
    await r.handlers["room.reply"](reply("pA", "r2", "ag1"));
    expect(replies).toHaveLength(1);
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

  it("C4 test 9: a guest the room is shared with acks before any agent of its is in, and the host's resend queue hears it", async () => {
    const acked: any[] = []; const r = boot({ hooks: { acked: (a) => acked.push(a) } });
    share("r1", "pA");
    const ack = (peerId: string, roomId: string, upTo: number) => r.handlers["room.ack"]({ peerId, frame: frame("room.ack", { roomId, upTo }) });
    await ack("pA", "r1", 4); await ack("pB", "r1", 9);
    expect(acked).toEqual([{ peerId: "pA", roomId: "r1", upTo: 4 }]);
    expect(refusals()).toEqual(["pairing pB: room.ack refused: not_in_room"]);
  });
});

describe("C4 receiver: room.slow", () => {
  it("test 12: reaches the host hook for a peer in the room, with the pairing's org; a stranger's is refused", async () => {
    const slow: any[] = []; const r = boot({ hooks: { slow: (s) => slow.push(s) } }); join_("r1", "pA", "ag1");
    await r.handlers["room.slow"]({ peerId: "pA", frame: frame("room.slow", { roomId: "r1" }) });
    await r.handlers["room.slow"]({ peerId: "pB", frame: frame("room.slow", { roomId: "r1" }) });
    await r.handlers["room.slow"]({ peerId: "pA", frame: frame("room.slow", { roomId: "r1", extra: 1 }) });
    expect(slow).toEqual([{ peerId: "pA", org: peers["pA"]!.name, roomId: "r1" }]);
    expect(refusals()).toEqual(["pairing pB: room.slow refused: not_in_room", "pairing pA: room.slow refused: bad_frame"]);
  });
});

describe("C4 receiver: room.slow rate", () => {
  it("two frames in a row give one line; a minute later it counts again", async () => {
    const slow: any[] = []; let now = t0; const r = boot({ now: () => new Date(now), hooks: { slow: (s) => slow.push(s) } }); join_("r1", "pA", "ag1");
    for (let i = 0; i < 2; i++) await r.handlers["room.slow"]({ peerId: "pA", frame: frame("room.slow", { roomId: "r1" }) });
    expect(slow).toHaveLength(1); expect(refusals()).toEqual(["pairing pA: room.slow refused: rate"]);
    now = t0 + 61_000;
    await r.handlers["room.slow"]({ peerId: "pA", frame: frame("room.slow", { roomId: "r1" }) });
    expect(slow).toHaveLength(2);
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

describe("D105: room.post, the guest owner's own post", () => {
  const post = (peerId: string, roomId: string, text = "from Beta's owner", postId = "p1") => ({ peerId, frame: frame("room.post", { roomId, postId, text }) });
  let posts: any[] = []; let answers: any[] = []; let stores = true;
  const bootP = () => { posts = []; answers = []; stores = true; return boot({ answer: (peerId, r) => { answers.push({ peerId, ...r }); }, hooks: { reply: (r) => { replies.push(r); }, post: (p) => { posts.push(p); return stores; } } }); };
  it("reaches the hook only from an Orcie the room is shared with, with the org from the pairing record (never the frame); every parsed post is answered", async () => {
    const r = bootP(); share("r1", "pA");
    await r.handlers["room.post"](post("pA", "r1", "hello host", "p1"));
    expect(posts).toEqual([{ peerId: "pA", org: "Alpha Org", roomId: "r1", postId: "p1", text: "hello host" }]);
    await r.handlers["room.post"](post("pB", "r1", "x", "p2"));                 // not shared with B
    await r.handlers["room.post"]({ peerId: "pA", frame: frame("room.post", { roomId: "r1", postId: "p3", text: "x", sender: { org: "Beta Org", displayName: "Boss", kind: "person" } }) });
    stores = false;
    await r.handlers["room.post"](post("pA", "r1", "x", "p4"));                 // the hook couldn't store it
    peers["pA"] = { state: "cut", name: "Alpha Org" };
    await r.handlers["room.post"](post("pA", "r1", "x", "p5"));
    expect(posts).toHaveLength(2);
    expect(refusals()).toEqual(["pairing pB: room.post refused: not_shared", "pairing pA: room.post refused: bad_frame", "pairing pA: room.post refused: pairing_not_active"]);
    // A bad frame or a pairing not active gets no answer (the guest times out); everything else does, on the pairing it came on.
    expect(answers).toEqual([
      { peerId: "pA", roomId: "r1", postId: "p1", result: "accepted" },
      { peerId: "pB", roomId: "r1", postId: "p2", result: "not_shared" },
      { peerId: "pA", roomId: "r1", postId: "p4", result: "not_shared" },
    ]);
  });
  it("20 a minute per peer, a bucket of its own: replies don't use it up; the 21st is refused and answered room_post_rate; the minute starts fresh", async () => {
    const r = bootP(); share("r1", "pA"); join_("r1", "pA", "ag1");
    for (let i = 0; i < 20; i++) await r.handlers["room.reply"](reply("pA", "r1", "ag1"));
    for (let i = 0; i < 20; i++) await r.handlers["room.post"](post("pA", "r1"));
    expect(posts).toHaveLength(20);
    expect(refusals()).toEqual([]);
    await r.handlers["room.post"](post("pA", "r1", "x", "p21"));
    expect(posts).toHaveLength(20);
    expect(refusals()).toEqual(["pairing pA: room.post refused: rate"]);
    expect(answers.at(-1)).toEqual({ peerId: "pA", roomId: "r1", postId: "p21", result: "room_post_rate" });
    t0 += 61_000;
    await r.handlers["room.post"](post("pA", "r1"));
    expect(posts).toHaveLength(21);
  });
  it("D128: a resend of a post id already stored is answered accepted again and never counts against the 20 a minute; a new id still does", async () => {
    const stored = new Set<string>();
    posts = []; answers = []; stores = true;
    const r = boot({ answer: (peerId, x) => { answers.push({ peerId, ...x }); }, hooks: { seen: (x) => stored.has(x.postId), post: (p) => { posts.push(p); stored.add(p.postId); return true; } } });
    share("r1", "pA");
    for (let i = 0; i < 40; i++) await r.handlers["room.post"](post("pA", "r1", "same", "pSame")); // 1 new + 39 resends
    expect(answers).toHaveLength(40);
    expect(answers.every((x) => x.result === "accepted")).toBe(true);
    for (let i = 0; i < 19; i++) await r.handlers["room.post"](post("pA", "r1", "x", `n${i}`)); // 19 more new ids: 20 in all, none refused
    expect(refusals()).toEqual([]);
    await r.handlers["room.post"](post("pA", "r1", "x", "n20")); // the 21st new id
    expect(answers.at(-1)!.result).toBe("room_post_rate");
  });
  it("#122: resends of a stored post id are capped at 120 a minute per peer; over it they get no answer; the minute starts fresh", async () => {
    const stored = new Set<string>();
    posts = []; answers = []; stores = true;
    const r = boot({ answer: (peerId, x) => { answers.push({ peerId, ...x }); }, hooks: { seen: (x) => stored.has(x.postId), post: (p) => { posts.push(p); stored.add(p.postId); return true; } } });
    share("r1", "pA");
    await r.handlers["room.post"](post("pA", "r1", "same", "pSame")); // stored
    for (let i = 0; i < 120; i++) await r.handlers["room.post"](post("pA", "r1", "same", "pSame"));
    expect(answers).toHaveLength(121);
    for (let i = 0; i < 50; i++) await r.handlers["room.post"](post("pA", "r1", "same", "pSame"));
    expect(answers).toHaveLength(121);
    expect(posts).toHaveLength(121);
    expect(refusals()).toEqual(["pairing pA: room.post refused: resend_rate"]); // the 50 refusals are one audit row a minute (#122 item 1)
    t0 += 61_000;
    await r.handlers["room.post"](post("pA", "r1", "same", "pSame"));
    expect(answers).toHaveLength(122);
  });
  it("the guest owner's name, if sent, reaches the hook (the host cleans it again); a bad one makes the frame bad", async () => {
    const r = bootP(); share("r1", "pA");
    await r.handlers["room.post"]({ peerId: "pA", frame: frame("room.post", { roomId: "r1", postId: "n1", text: "hi", name: "Dana Lee" }) });
    await r.handlers["room.post"]({ peerId: "pA", frame: frame("room.post", { roomId: "r1", postId: "n2", text: "hi", name: "Dana\u202eLee" }) });
    expect(posts.map((p) => p.name)).toEqual(["Dana Lee"]);
    expect(refusals()).toEqual(["pairing pA: room.post refused: bad_frame"]);
  });
  it("refused once the Orcie left the room, answered not_shared", async () => {
    const r = bootP(); share("r1", "pA"); join_("r1", "pA", "ag1");
    await r.handlers["room.leave"]({ peerId: "pA", frame: frame("room.leave", { roomId: "r1" }) });
    await r.handlers["room.post"](post("pA", "r1"));
    expect(posts).toEqual([]);
    expect(refusals()).toEqual(["pairing pA: room.post refused: left"]);
    expect(answers).toEqual([{ peerId: "pA", roomId: "r1", postId: "p1", result: "not_shared" }]);
  });
});

describe("#122: refusal audits are throttled", () => {
  it("a flood of refused frames gives one audit row a minute per peer, type and reason; the next minute gives one more", async () => {
    const r = boot();
    for (let i = 0; i < 500; i++) await r.handlers["room.reply"](reply("pA", "r1", "nobody"));
    expect(refusals()).toEqual(["pairing pA: room.reply refused: not_in_room"]);
    await r.handlers["room.reply"](reply("pB", "r1", "nobody")); // another peer has its own row
    await r.handlers["room.leave"]({ peerId: "pA", frame: frame("room.reply", { roomId: "r1" }) }); // another type/reason too
    expect(refusals()).toHaveLength(3);
    t0 += 61_000;
    for (let i = 0; i < 5; i++) await r.handlers["room.reply"](reply("pA", "r1", "nobody"));
    expect(refusals()).toHaveLength(4);
  });
});

// byo-agents §9.6 test 2 [automapal-orcie-be-2]: consent on both sides. A guest's bring-your-own agent (external: true) waits for
// this room's owner; nothing about it is in the room until the owner accepts, and a refuse, a leave or a cut forgets the ask.
describe("§9.6: a bring-your-own agent waits for the host owner", () => {
  const ext = (id: string, name = `Agent ${id}`) => ({ agentId: id, displayName: name, external: true });
  const hooks = () => { const asked: any[] = [], joined: any[] = []; return { asked, joined, h: { externalAsk: (x: any) => { asked.push(x); }, joined: (x: any) => { joined.push(x); } } }; };

  it("the ask is held, not a member; accept adds it with the plain name and tells joined the labelled one", async () => {
    const k = hooks(); const r = boot({ hooks: k.h as any }); share("r1", "pA");
    await r.handlers["room.agents"](agents("pA", "r1", { add: [ext("ag1", "Scout")] }));
    expect(store!.members("r1")).toEqual([]);
    expect(k.asked).toEqual([{ peerId: "pA", org: "Alpha Org", roomId: "r1", agentRef: "ag1", name: "Scout" }]);
    expect(k.joined).toEqual([]);
    expect(r.externalPending("r1").map((a) => a.agentRef)).toEqual(["ag1"]);
    expect(r.externalPending("r2")).toEqual([]);
    // A reply from it before the accept is not in the room.
    await r.handlers["room.reply"](reply("pA", "r1", "ag1"));
    expect(replies).toEqual([]);
    expect(r.externalAnswer("r1", "pB", "ag1", true)).toEqual({ ok: false, reason: "not_found" });
    expect(r.externalAnswer("r1", "pA", "ag1", true)).toEqual({ ok: true });
    expect(store!.members("r1").map((m) => [m.agentRef, m.name])).toEqual([["ag1", "Scout"]]);
    expect(k.joined).toEqual([{ peerId: "pA", org: "Alpha Org", roomId: "r1", agentRef: "ag1", name: "Scout (external, bring-your-own)" }]);
    expect(r.externalPending("r1")).toEqual([]);
    expect(r.externalAnswer("r1", "pA", "ag1", true)).toEqual({ ok: false, reason: "not_found" });
  });

  it("refuse adds nothing and is audited; an ask for a room not shared with the pairing is refused before it is held", async () => {
    const k = hooks(); const r = boot({ hooks: k.h as any }); share("r1", "pA");
    await r.handlers["room.agents"](agents("pA", "r1", { add: [ext("ag1")] }));
    expect(r.externalAnswer("r1", "pA", "ag1", false)).toEqual({ ok: true });
    expect(store!.members("r1")).toEqual([]);
    expect(audits.some((a) => a.kind === "room.external_refused")).toBe(true);
    await r.handlers["room.agents"](agents("pB", "r1", { add: [ext("ag2")] }));
    expect(r.externalPending("r1")).toEqual([]);
    expect(refusals()).toContain("pairing pB: room.agents refused: not_shared");
  });

  it("the guest taking it back, leaving, or the pairing being cut forgets the ask; an accept after the pairing is cut adds nothing", async () => {
    const k = hooks(); const r = boot({ hooks: k.h as any }); share("r1", "pA");
    await r.handlers["room.agents"](agents("pA", "r1", { add: [ext("ag1")] }));
    await r.handlers["room.agents"](agents("pA", "r1", { remove: ["ag1"] }));
    expect(r.externalPending("r1")).toEqual([]);
    await r.handlers["room.agents"](agents("pA", "r1", { add: [ext("ag1")] }));
    await r.handlers["room.leave"]({ peerId: "pA", frame: frame("room.leave", { roomId: "r1" }) });
    expect(r.externalPending("r1")).toEqual([]);
    const s2 = boot({ hooks: k.h as any }); share("r3", "pA");
    await s2.handlers["room.agents"](agents("pA", "r3", { add: [ext("ag1")] }));
    s2.peerCut("pA");
    expect(s2.externalPending("r3")).toEqual([]);
    await s2.handlers["room.agents"](agents("pB", "r3", { add: [] }));
    share("r4", "pB"); await s2.handlers["room.agents"](agents("pB", "r4", { add: [ext("ag9")] }));
    peers["pB"] = { state: "cut", name: "Beta Org" };
    expect(s2.externalAnswer("r4", "pB", "ag9", true)).toEqual({ ok: false, reason: "pairing_not_active" });
    expect(store!.members("r4")).toEqual([]);
  });

  it("the guest hears the owner's answer either way (room.answer with the agentId); an accept for a room no longer shared is told as a refusal", async () => {
    const told: any[] = []; const k = hooks();
    const r = boot({ hooks: k.h as any, agentAnswer: (peerId, a) => { told.push({ peerId, ...a }); } }); share("r1", "pA");
    await r.handlers["room.agents"](agents("pA", "r1", { add: [ext("ag1"), ext("ag2"), ext("ag3")] }));
    expect(r.externalAnswer("r1", "pA", "ag1", true)).toEqual({ ok: true });
    expect(r.externalAnswer("r1", "pA", "ag2", false)).toEqual({ ok: true });
    expect(told).toEqual([{ peerId: "pA", roomId: "r1", agentId: "ag1", accept: true }, { peerId: "pA", roomId: "r1", agentId: "ag2", accept: false }]);
    store!.dropInvite("r1", "pA", ORG_REF);
    expect(r.externalAnswer("r1", "pA", "ag3", true)).toEqual({ ok: false, reason: "not_shared" });
    expect(told.at(-1)).toEqual({ peerId: "pA", roomId: "r1", agentId: "ag3", accept: false });
    expect(store!.members("r1").map((m) => m.agentRef)).toEqual(["ag1"]);
    expect(r.externalAnswer("r1", "pA", "ag1", false)).toEqual({ ok: false, reason: "not_found" }); // answered once
    expect(told).toHaveLength(3);
  });
});
