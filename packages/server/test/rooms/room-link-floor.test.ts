// C4 floor (QA, lead): frames for a room are acted on only from the pairing that is its host (guest side) or its guest (host side),
// and a host's removal ends what that pairing can add or reply. Written by a second author against the link as registered.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseRoomFrame } from "@orcie/contract";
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
    store: store!, peer: (id) => ({ pA: { state: "active", name: "Alpha Org" }, pB: { state: "active", name: "Beta Org" }, pC: { state: "cut", name: "Cut Org" } } as Record<string, { state: string; name: string }>)[id],
    audit: (kind, detail) => audits.push(`${kind}: ${detail}`), now: () => new Date(t0), selfOrg: () => "Home Org",
    isMirror: (roomId, peerId) => mirrors.has(`${peerId}/${roomId}`),
    host: { joined: (j) => { hostEv.push(["joined", j]); }, left: (l) => { hostEv.push(["left", l]); }, reply: (r) => { hostEv.push(["reply", r]); } },
    guest: { invited: (r) => { guest.push(["invited", r]); }, msg: (r) => { guest.push(["msg", r]); }, ended: (r) => { guest.push(["ended", r]); }, orgs: (r) => { guest.push(["orgs", r]); }, roster: (r) => { guest.push(["roster", r]); }, postResult: (r) => { guest.push(["postResult", r]); }, activity: (r) => { guest.push(["activity", r]); }, agentAnswer: (r) => { guest.push(["agentAnswer", r]); } },
  });
});
afterEach(() => { store?.close(); store = undefined; rmSync(dir, { recursive: true, force: true }); });


const msgFrame = (roomId: string) => fr("room.msg", { roomId, roomSeq: 1, sender: { org: "Alpha Org", displayName: "Dana", kind: "person" }, text: "hi", wake: ["ag1"] });

describe("C4 floor: a mirror answers only to its own host", () => {
  it("a room.msg for a mirror of pairing A is dropped when it arrives on another active pairing B, and audited", async () => {
    mirrors.add("pA/r1");
    await call("room.msg", "pB", msgFrame("r1"));
    expect(guest).toEqual([]);
    expect(refusals()).toEqual(["room.refused: pairing pB: room.msg refused: not_a_mirror"]);
    await call("room.msg", "pA", msgFrame("r1")); // the host's own still arrives
    expect(guest).toHaveLength(1);
  });
  it("a room.leave for a mirror of pairing A on another active pairing B does not end the mirror and is audited", async () => {
    mirrors.add("pA/r1");
    await call("room.leave", "pB", fr("room.leave", { roomId: "r1" }));
    await call("room.leave", "pB", fr("room.leave", { roomId: "r1", agentId: "ag1" }));
    expect(guest).toEqual([]);
    expect(refusals().length).toBe(1); // the same refusal twice in a minute is one row (throttled)
    await call("room.leave", "pA", fr("room.leave", { roomId: "r1" })); // the host ending it does
    expect(guest).toEqual([["ended", { peerId: "pA", org: "Alpha Org", roomId: "r1" }]]);
  });
  it("#357: a room.roster for a mirror of pairing A on another active pairing B is dropped and audited", async () => {
    mirrors.add("pA/r1");
    const frame = fr("room.roster", { roomId: "r1", roster: [{ org: "Alpha Org", kind: "person", name: "Dana" }] });
    await call("room.roster", "pB", frame);
    expect(guest).toEqual([]);
    expect(refusals()).toEqual(["room.refused: pairing pB: room.roster refused: not_a_mirror"]);
    await call("room.roster", "pA", fr("room.roster", { roomId: "r1", roster: [{ org: "Alpha Org", kind: "person", name: "Dana" }] }));
    expect(guest).toEqual([["roster", { peerId: "pA", org: "Alpha Org", roomId: "r1", roster: [{ org: "Alpha Org", kind: "person", name: "Dana" }] }]]);
  });
});

describe("C4 floor: the host's removal ends what the guest can do", () => {
  const share = () => {
    store!.addInvite({ roomId: "h1", peerId: "pA", agentRef: ORG_REF, delivery: "all", createdAt: new Date(t0).toISOString(), expiresAt: new Date(t0 + 1e9).toISOString() });
    store!.addMember({ roomId: "h1", peerId: "pA", agentRef: "ag1", name: "Scout", delivery: "all", joinedAt: new Date(t0).toISOString() }, { agentsPerRoom: 10, roomsPerPeer: 50 });
  };
  const reply = () => call("room.reply", "pA", fr("room.reply", { roomId: "h1", agentId: "ag1", text: "hi", inReplyTo: 1 }));
  const add = () => call("room.agents", "pA", fr("room.agents", { roomId: "h1", add: [{ agentId: "ag2", displayName: "Two" }] }));
  it("after the host removes that Orcie, a further reply and a further add are refused and audited, and nothing reaches the room", async () => {
    share();
    await reply(); expect(hostEv.map((e) => e[0])).toEqual(["reply"]);
    store!.leaveOrg("h1", "pA", new Date(t0)); // what the host's remove-Orcie route does
    await reply(); await add();
    expect(hostEv.map((e) => e[0])).toEqual(["reply"]);
    expect(store!.member("h1", "pA", "ag2")).toBeUndefined();
    expect(refusals().length).toBe(2);
  });
  it("after the host removes one agent, that agent's further reply is refused while its sibling still replies", async () => {
    share();
    store!.addMember({ roomId: "h1", peerId: "pA", agentRef: "ag3", name: "Three", delivery: "all", joinedAt: new Date(t0).toISOString() }, { agentsPerRoom: 10, roomsPerPeer: 50 });
    store!.leave("h1", "pA", "ag1", new Date(t0)); // what the host's remove-agent route does
    await reply();
    await call("room.reply", "pA", fr("room.reply", { roomId: "h1", agentId: "ag3", text: "hi", inReplyTo: 1 }));
    expect(hostEv.map((e) => (e[1] as any).agentRef ?? (e[1] as any).agentId)).toEqual(["ag3"]);
    expect(refusals().length).toBe(1);
  });
});
