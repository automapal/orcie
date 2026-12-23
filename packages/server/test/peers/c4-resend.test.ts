// C4 design tests 9 and 17 [automapal-orcie-be-3]: the host's resend queue of room.msg frames per guest pairing. Frames go again in
// order when the session opens, an ack clears them, and the oldest over 5 MB or anything older than 24 hours is dropped with one
// "not delivered" line per peer and room.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSqliteNetRooms, type NetRoomStore } from "../../src/adapters/sqlite-netrooms.js";
import { createRoomOutbox, RESEND_LIMITS, type RoomOutboxDeps } from "../../src/domain/room-outbox.js";

let dir = "", store: (NetRoomStore & { close(): void }) | undefined;
let t = 0, online: Record<string, boolean> = {};
let sent: Array<{ peerId: string; roomId: unknown; roomSeq: unknown }> = [];
let lines: Array<{ peerId: string; roomId: string; count: number }> = [];
const H = 3_600_000;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "orcie-rs-")); store = openSqliteNetRooms(dir, "w");
  t = Date.parse("2026-12-22T10:00:00Z"); online = { pA: true, pB: true }; sent = []; lines = [];
});
afterEach(() => { store?.close(); store = undefined; rmSync(dir, { recursive: true, force: true }); });

// Both guests have acked before (a current guest), unless a test says otherwise: only those get a resend queue.
const outbox = (o: Partial<RoomOutboxDeps> = {}, acking = ["pA", "pB"]) => { for (const p of acking) store!.markAcks(p); return createRoomOutbox({
  store: store!, now: () => new Date(t),
  send: (peerId, body) => { if (!online[peerId]) return false; sent.push({ peerId, roomId: body.roomId, roomSeq: body.roomSeq }); return true; },
  notDelivered: (r) => { lines.push(r); }, ...o,
}); };
const body = (roomId: string, roomSeq: number, text = "hi") => ({ roomId, roomSeq, sender: { org: "Host", displayName: "Ann", kind: "person" }, text, wake: [] });
const seqs = () => sent.map((s) => s.roomSeq);

describe("C4 test 9: the host resends room.msg frames to an offline guest", () => {
  it("sends while online, queues while offline, and on the next session sends the unacked ones again in order", () => {
    const ob = outbox();
    ob.msg("pA", body("r1", 1)); ob.msg("pA", body("r1", 2));
    expect(seqs()).toEqual([1, 2]);
    ob.acked({ peerId: "pA", roomId: "r1", upTo: 1 });
    online.pA = false;
    ob.msg("pA", body("r1", 3)); // fails: pA is now waiting
    online.pA = true;
    ob.msg("pA", body("r1", 4)); // still waiting: only queued, so it can't overtake 2 and 3
    expect(seqs()).toEqual([1, 2]);
    sent = [];
    ob.onSession("pA");
    expect(seqs()).toEqual([2, 3, 4]);
    ob.acked({ peerId: "pA", roomId: "r1", upTo: 4 });
    expect(store!.resendQueue("pA")).toEqual([]);
    expect(lines).toEqual([]);
  });

  it("a session that closed or is being replaced holds new frames until onSession replays the queue", () => {
    const ob = outbox();
    ob.msg("pA", body("r1", 1)); // written, but lost with the old session
    ob.offline("pA");
    ob.msg("pA", body("r1", 2));
    expect(seqs()).toEqual([1]);
    sent = [];
    ob.onSession("pA");
    expect(seqs()).toEqual([1, 2]);
  });

  it("a replay that fails part way stops there and keeps the order for the next session", () => {
    let budget = 1;
    const ob = outbox({ send: (peerId, b) => { if (budget-- <= 0) return false; sent.push({ peerId, roomId: b.roomId, roomSeq: b.roomSeq }); return true; } });
    budget = 0;
    ob.msg("pA", body("r1", 1)); ob.msg("pA", body("r1", 2)); ob.msg("pA", body("r1", 3));
    budget = 1; ob.onSession("pA");
    expect(seqs()).toEqual([1]);
    budget = 10; ob.msg("pA", body("r1", 4));
    expect(seqs()).toEqual([1]); // waiting again
    ob.onSession("pA");
    expect(seqs()).toEqual([1, 1, 2, 3, 4]); // the guest drops the second 1 by roomSeq
  });

  it("queues are per peer, an ack is per room, and leaving or a cut drops them without a line", () => {
    const ob = outbox();
    online.pB = false;
    ob.msg("pA", body("r1", 1)); ob.msg("pA", body("r2", 1)); ob.msg("pB", body("r1", 1));
    ob.acked({ peerId: "pA", roomId: "r1", upTo: 5 });
    expect(store!.resendQueue("pA").map((r) => [r.roomId, r.roomSeq])).toEqual([["r2", 1]]);
    expect(store!.resendPeers()).toEqual(["pA", "pB"]);
    ob.drop("pA", "r2"); ob.drop("pB");
    expect(store!.resendPeers()).toEqual([]);
    online.pB = true; ob.msg("pB", body("r1", 2));
    expect(sent.at(-1)).toEqual({ peerId: "pB", roomId: "r1", roomSeq: 2 }); // a cut forgets the waiting mark too
    expect(lines).toEqual([]);
  });

  it("a frame queued twice (the same room and seq) is kept once", () => {
    const ob = outbox();
    online.pA = false;
    ob.msg("pA", body("r1", 1, "a")); ob.msg("pA", body("r1", 1, "b"));
    expect(store!.resendQueue("pA").map((r) => JSON.parse(r.body).text)).toEqual(["b"]);
  });

  it("after 24 hours an unacked frame is dropped and the room says it was not delivered, once per peer and room", () => {
    expect(RESEND_LIMITS.maxAgeMs).toBe(24 * H);
    const ob = outbox();
    online.pA = false;
    ob.msg("pA", body("r1", 1)); ob.msg("pA", body("r1", 2)); ob.msg("pA", body("r2", 1));
    t += 2 * H; ob.msg("pA", body("r1", 3));
    t += 22 * H - 1; ob.sweep();
    expect(lines).toEqual([]);
    t += 1; ob.sweep();
    expect(lines).toEqual([{ peerId: "pA", roomId: "r1", count: 2 }, { peerId: "pA", roomId: "r2", count: 1 }]);
    expect(store!.resendQueue("pA").map((r) => r.roomSeq)).toEqual([3]);
    ob.sweep();
    expect(lines).toHaveLength(2);
  });
});

describe("an older guest that never sends room.ack", () => {
  it("gets frames sent directly as before: no queue, a reconnect resends nothing, and the sweep posts no line", () => {
    const ob = outbox({}, []);
    ob.msg("pA", body("r1", 1)); ob.msg("pA", body("r1", 2));
    online.pA = false; ob.msg("pA", body("r1", 3)); // lost, as before the queue
    online.pA = true; ob.offline("pA"); ob.msg("pA", body("r1", 4)); // not held back either
    expect(seqs()).toEqual([1, 2, 4]);
    expect(store!.resendQueue("pA")).toEqual([]);
    sent = []; ob.onSession("pA");
    expect(sent).toEqual([]);
    t += 25 * H; ob.sweep();
    expect(lines).toEqual([]);
  });

  it("gets a queue from its first ack on, and loses the mark when the pairing is cut", () => {
    const ob = outbox({}, []);
    ob.msg("pA", body("r1", 1));
    ob.acked({ peerId: "pA", roomId: "r1", upTo: 1 });
    expect(store!.acks("pA")).toBe(true);
    online.pA = false; ob.msg("pA", body("r1", 2));
    expect(store!.resendQueue("pA").map((r) => r.roomSeq)).toEqual([2]);
    online.pA = true; sent = []; ob.onSession("pA");
    expect(seqs()).toEqual([2]);
    ob.drop("pA");
    expect(store!.acks("pA")).toBe(false);
    ob.msg("pA", body("r1", 3));
    expect(store!.resendQueue("pA")).toEqual([]);
  });
});

describe("C4 test 17: at most 5 MB queued per peer", () => {
  it("drops the oldest frames over the limit and says they were not delivered; other peers keep theirs", () => {
    expect(RESEND_LIMITS.maxBytesPerPeer).toBe(5 * 1024 * 1024);
    const one = JSON.stringify(body("r1", 1, "x".repeat(100))).length;
    const ob = outbox({ maxBytesPerPeer: one * 3 + 2 });
    online.pA = false; online.pB = false;
    for (let i = 1; i <= 3; i++) ob.msg("pA", body("r1", i, "x".repeat(100)));
    ob.msg("pB", body("r1", 1, "x".repeat(100)));
    expect(lines).toEqual([]);
    ob.msg("pA", body("r1", 4, "x".repeat(100)));
    expect(lines).toEqual([{ peerId: "pA", roomId: "r1", count: 1 }]);
    ob.msg("pA", body("r2", 1, "x".repeat(one * 2 + 50))); // about 3 frames' worth: all three r1 frames go
    expect(lines.slice(1)).toEqual([{ peerId: "pA", roomId: "r1", count: 3 }]);
    expect(store!.resendQueue("pA").map((r) => [r.roomId, r.roomSeq])).toEqual([["r2", 1]]);
    expect(store!.resendQueue("pB")).toHaveLength(1);
  });

  it("the real limit holds 5 MB of 8000-character messages", () => {
    const ob = outbox();
    online.pA = false;
    const big = "y".repeat(8000);
    const per = JSON.stringify(body("r1", 1, big)).length;
    const fits = Math.floor(RESEND_LIMITS.maxBytesPerPeer / per);
    for (let i = 1; i <= fits; i++) ob.msg("pA", body("r1", i, big));
    expect(lines).toEqual([]);
    ob.msg("pA", body("r1", fits + 1, big));
    expect(lines).toEqual([{ peerId: "pA", roomId: "r1", count: 1 }]);
    expect(store!.resendQueue("pA")[0]!.roomSeq).toBe(2);
  });

  it("a failing line does not stop the queue, and a frame over the limit on its own is not sent", () => {
    const ob = outbox({ maxBytesPerPeer: 10, notDelivered: () => { throw new Error("x"); } });
    expect(() => ob.msg("pA", body("r1", 1))).not.toThrow();
    expect(sent).toEqual([]); // trimmed before it was sent: over the limit on its own
  });
});

describe("the resend store", () => {
  it("belongs to one workspace", () => {
    const other = openSqliteNetRooms(dir, "w2");
    try {
      store!.queueResend({ peerId: "pA", roomId: "r1", roomSeq: 1, body: "{}", at: new Date(t) });
      store!.markAcks("pA");
      expect(other.resendQueue("pA")).toEqual([]);
      expect(other.acks("pA")).toBe(false);
      expect(other.expireResend(new Date(t + H))).toEqual([]);
      expect(store!.resendQueue("pA")).toHaveLength(1);
    } finally { other.close(); }
  });

  it("a guest leaving a room or a removed peer takes its frames", () => {
    store!.queueResend({ peerId: "pA", roomId: "r1", roomSeq: 1, body: "{}", at: new Date(t) });
    store!.queueResend({ peerId: "pA", roomId: "r2", roomSeq: 1, body: "{}", at: new Date(t) });
    store!.leaveOrg("r1", "pA", new Date(t));
    expect(store!.resendQueue("pA").map((r) => r.roomId)).toEqual(["r2"]);
    store!.markAcks("pA");
    store!.removePeer("pA");
    expect(store!.resendPeers()).toEqual([]);
    expect(store!.acks("pA")).toBe(false);
  });
});
