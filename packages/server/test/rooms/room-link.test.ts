// C4: the room frames on the peer link: one registration, a role per room, and senders whose frames pass the strict parse.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseRoomFrame, ROOM_LIMITS } from "@orcie/contract";
import type { PeerFrameHandler } from "../../src/adapters/peer-link.js";
import { openSqliteNetRooms, ORG_REF, type NetRoomStore } from "../../src/adapters/sqlite-netrooms.js";
import { createRoomLink, type RoomLink } from "../../src/domain/room-link.js";

let dir = "", store: (NetRoomStore & { close(): void }) | undefined;
const handlers = new Map<string, PeerFrameHandler>();
let sent: Array<{ peerId: string; type: string; body: Record<string, unknown> }> = [];
let audits: string[] = [];
let mirrors = new Set<string>();
let guest: any[] = []; let hostEv: any[] = [];
let link: RoomLink;
const t0 = Date.parse("2026-12-08T10:00:00Z");
let n = 0;
const fr = (t: string, body: Record<string, unknown>) => ({ t, seq: ++n, ts: t0, ...body });
const call = async (type: string, peerId: string, frame: Record<string, unknown>) => { await handlers.get(type)!({ peerId, frame }); };
const refusals = () => audits.filter((a) => a.includes("refused"));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "orcie-rl-")); store = openSqliteNetRooms(dir, "w");
  handlers.clear(); sent = []; audits = []; mirrors = new Set(); guest = []; hostEv = []; n = 0;
  link = createRoomLink({
    peers: { register: (t, h) => { if (handlers.has(t)) throw new Error("dup"); handlers.set(t, h); }, sendFrame: (peerId, type, body) => { sent.push({ peerId, type, body }); return true; } },
    store: store!, peer: (id) => ({ pA: { state: "active", name: "Alpha Org" }, pC: { state: "cut", name: "Cut Org" } } as Record<string, { state: string; name: string }>)[id],
    audit: (kind, detail) => audits.push(`${kind}: ${detail}`), now: () => new Date(t0), selfOrg: () => "Home Org",
    isMirror: (roomId, peerId) => mirrors.has(`${peerId}/${roomId}`),
    host: { joined: (j) => { hostEv.push(["joined", j]); }, left: (l) => { hostEv.push(["left", l]); }, reply: (r) => { hostEv.push(["reply", r]); } },
    guest: { invited: (r) => { guest.push(["invited", r]); }, msg: (r) => { guest.push(["msg", r]); }, ended: (r) => { guest.push(["ended", r]); }, orgs: (r) => { guest.push(["orgs", r]); }, roster: (r) => { guest.push(["roster", r]); }, postResult: (r) => { guest.push(["postResult", r]); }, activity: (r) => { guest.push(["activity", r]); }, agentAnswer: (r) => { guest.push(["agentAnswer", r]); } },
  });
});
afterEach(() => { store?.close(); store = undefined; rmSync(dir, { recursive: true, force: true }); });

describe("C4 link: registration and roles", () => {
  it("C4 test 8 [automapal-orcie-be-2]: registers each room frame type once, and no other (an unknown room type reaches no handler)", () => {
    expect([...handlers.keys()].sort()).toEqual(["room.ack", "room.activity", "room.agents", "room.answer", "room.apply", "room.file", "room.file_chunk", "room.file_get", "room.invite", "room.leave", "room.msg", "room.orgs", "room.post", "room.post_result", "room.reply", "room.roster", "room.slow"]);
  });

  it("room.apply and room.answer are refused when no pending handler is wired (frames are not handled without d.pending)", async () => {
    await call("room.apply", "pA", fr("room.apply", { roomId: "r1" }));
    await call("room.answer", "pA", fr("room.answer", { roomId: "r1", accept: false }));
    expect(guest).toEqual([]); expect(hostEv).toEqual([]);
  });

  it("test 20: a session with no active pairing (unknown or cut) reaches no room handler with any frame type, and each is audited", async () => {
    for (const peerId of ["pUnknown", "pC"]) for (const type of [...handlers.keys()]) await call(type, peerId, fr(type, { roomId: "r1" }));
    expect(guest).toEqual([]); expect(hostEv).toEqual([]); expect(sent).toEqual([]);
    expect(refusals()).toHaveLength(2 * handlers.size);
    expect(refusals().every((a) => a.endsWith("refused: pairing_not_active"))).toBe(true);
  });

  it("a room.invite is refused (not_offered) when no pending handler is wired: nothing is adopted (#198)", async () => {
    await call("room.invite", "pA", fr("room.invite", { roomId: "r1", roomName: "Plan", orgs: ["Alpha Org"] }));
    expect(guest).toEqual([]);
    expect(refusals()).toEqual(["room.refused: pairing pA: room.invite refused: not_offered"]);
  });

  it("C4 test 8 [automapal-orcie-be-2]: a bad, extra-field, inactive-pairing or already-known room.invite reaches no hook", async () => {
    await call("room.invite", "pA", fr("room.invite", { roomId: "r2", roomName: "Plan", orgs: [], agentId: "x" }));
    await call("room.invite", "pC", fr("room.invite", { roomId: "r3", roomName: "Plan", orgs: [] }));
    mirrors.add("pA/r1"); await call("room.invite", "pA", fr("room.invite", { roomId: "r1", roomName: "Again", orgs: [] }));
    expect(guest).toEqual([]);
    expect(refusals()).toEqual(["room.refused: pairing pA: room.invite refused: bad_frame", "room.refused: pairing pC: room.invite refused: pairing_not_active", "room.refused: pairing pA: room.invite refused: already_known"]);
  });

  it("D105: a room.post_result reaches the guest hook only for a mirror of that pairing", async () => {
    const res = (roomId: string, peerId = "pA") => call("room.post_result", peerId, fr("room.post_result", { roomId, postId: "p1", result: "accepted" }));
    await res("r1");
    expect(guest).toEqual([]);
    mirrors.add("pA/r1");
    await res("r1");
    expect(guest).toEqual([["postResult", { peerId: "pA", roomId: "r1", postId: "p1", result: "accepted" }]]);
    expect(refusals()).toEqual(["room.refused: pairing pA: room.post_result refused: not_a_mirror"]);
  });

  it("#357: a room.roster reaches the guest hook only for a mirror of that pairing, and must pass the strict parse", async () => {
    const roster = [{ org: "Alpha Org", kind: "person", name: "Dana" }, { org: "Alpha Org", kind: "agent", name: "Scout" }];
    const send = (body: Record<string, unknown>, roomId = "r1") => call("room.roster", "pA", fr("room.roster", { roomId, roster, ...body }));
    await send({});
    expect(guest).toEqual([]);
    await send({}, "r2");
    mirrors.add("pA/r1");
    await send({}, "r1");
    expect(guest).toEqual([["roster", { peerId: "pA", org: "Alpha Org", roomId: "r1", roster }]]);
    await send({ roster: [{ org: "Alpha Org", kind: "agent", name: "Scout", extra: 1 }] });
    expect(refusals()).toEqual([
      "room.refused: pairing pA: room.roster refused: not_a_mirror",
      "room.refused: pairing pA: room.roster refused: not_a_mirror",
      "room.refused: pairing pA: room.roster refused: bad_frame",
    ]);
  });

  it("a room.msg reaches the guest hook only for a mirror of that pairing, and never with this Orcie's own org as the sender (test 15)", async () => {
    const msg = (sender: object, roomId = "r1", peerId = "pA") => call("room.msg", peerId, fr("room.msg", { roomId, roomSeq: 1, sender, text: "hi", wake: ["ag1"] }));
    await msg({ org: "Alpha Org", displayName: "Dana", kind: "person" });
    expect(guest).toEqual([]);
    mirrors.add("pA/r1");
    await msg({ org: "Home Org", displayName: "Dana", kind: "person" });
    await msg({ org: "  home org".trim(), displayName: "Dana", kind: "person" });
    expect(guest).toEqual([]);
    await msg({ org: "Alpha Org", displayName: "Dana", kind: "person" });
    expect(guest).toHaveLength(1); expect((guest[0] as any[])[1]).toMatchObject({ peerId: "pA", org: "Alpha Org", roomId: "r1", roomSeq: 1, wake: ["ag1"] });
    expect(refusals()).toEqual(["not_a_mirror", "own_org", "own_org"].map((r) => `room.refused: pairing pA: room.msg refused: ${r}`));
    await msg({ org: "Alpha Org", displayName: "Dana", kind: "person" }, "r1", "pB");
    expect(refusals()).toHaveLength(4);
  });

  it("C4 test 12: a room.msg naming more than filesPerMsg files is refused and audited, and nothing of it reaches the guest [automapal-orcie-be-2]", async () => {
    mirrors.add("pA/r1");
    const files = (k: number) => Array.from({ length: k }, (_, i) => ({ fileId: "f_" + String(i).padStart(22, "a"), name: `f${i}.txt`, size: 10, contentType: "text/plain" }));
    const msg = (roomSeq: number, k: number) => call("room.msg", "pA", fr("room.msg", { roomId: "r1", roomSeq, sender: { org: "Alpha Org", displayName: "Dana", kind: "person" }, text: "hi", wake: [], files: files(k) }));
    await msg(1, ROOM_LIMITS.filesPerMsg + 1);
    expect(guest).toEqual([]);
    expect(refusals()).toEqual(["room.refused: pairing pA: room.msg refused: bad_frame"]);
    await msg(2, ROOM_LIMITS.filesPerMsg);
    expect(guest).toHaveLength(1); expect((guest[0] as any[])[1]).toMatchObject({ roomSeq: 2 });
    expect((guest[0] as any[])[1].files).toHaveLength(ROOM_LIMITS.filesPerMsg);
    expect(refusals()).toHaveLength(1);
  });

  it("room.leave for a mirror is the host ending it; for a hosted room it is the guest leaving", async () => {
    mirrors.add("pA/m1");
    await call("room.leave", "pA", fr("room.leave", { roomId: "m1", agentId: "ag1" }));
    await call("room.leave", "pA", fr("room.leave", { roomId: "m1" }));
    expect(guest).toEqual([["ended", { peerId: "pA", org: "Alpha Org", roomId: "m1", agentId: "ag1" }], ["ended", { peerId: "pA", org: "Alpha Org", roomId: "m1" }]]);
    store!.addInvite({ roomId: "h1", peerId: "pA", agentRef: ORG_REF, delivery: "all", createdAt: new Date(t0).toISOString(), expiresAt: new Date(t0 + 1e9).toISOString() });
    store!.addMember({ roomId: "h1", peerId: "pA", agentRef: "ag1", name: "Scout", delivery: "all", joinedAt: new Date(t0).toISOString() }, { agentsPerRoom: 10, roomsPerPeer: 50 });
    await call("room.leave", "pA", fr("room.leave", { roomId: "h1", agentId: "ag1" }));
    expect(store!.member("h1", "pA", "ag1")).toBeUndefined(); expect(hostEv).toEqual([["left", { peerId: "pA", org: "Alpha Org", roomId: "h1", agentRef: "ag1", name: "Scout" }]]);
    expect(guest).toHaveLength(2);
  });
});

describe("C4 link: senders", () => {
  it("every frame a sender builds passes the strict parse once the link adds seq and ts", () => {
    link.sendInvite("pA", { roomId: "r1", roomName: "Plan", orgs: ["Home Org"] });
    link.sendAgents("pA", "r1", { add: [{ agentId: "ag1", displayName: "Scout" }], remove: ["ag2"] });
    link.sendLeave("pA", "r1"); link.sendLeave("pA", "r1", "ag1");
    link.sendReply("pA", { roomId: "r1", agentId: "ag1", text: "ok", inReplyTo: 3 });
    link.sendMsg("pA", { roomId: "r1", roomSeq: 4, sender: { org: "Home Org", displayName: "Dana", kind: "person" }, text: "hello", wake: ["ag1"], parentSeq: 2 });
    link.sendRoster("pA", { roomId: "r1", roster: [{ org: "Home Org", kind: "person", name: "Dana" }, { org: "Home Org", kind: "agent", name: "Scout" }] });
    expect(sent.map((s) => s.type)).toEqual(["room.invite", "room.agents", "room.leave", "room.leave", "room.reply", "room.msg", "room.roster"]);
    for (const s of sent) expect(parseRoomFrame({ ...s.body, t: s.type, seq: 1, ts: 1 }), s.type).toBeDefined();
  });
});
