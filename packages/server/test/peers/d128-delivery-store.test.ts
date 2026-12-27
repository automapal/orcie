// D128 (design: docs/design/d128-async-delivery.md): the guest owner's post is stored before the host has it. Until it is delivered it
// is the owner's alone: no agent path (unseen, messagesAfter, recall, read_room), no search and no member's view or stream carries
// it; on delivery it takes the next number, so an agent whose read position moved on still gets it. Author: automapal-backend-dev-2.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { openSqliteMemory } from "../../src/adapters/sqlite-memory.js";
import { openSqliteDelivery } from "../../src/adapters/sqlite-delivery.js";
import { canSend, messageForViewer, type Viewer } from "../../src/domain/stream-filter.js";
import type { DeliveryStore, MemoryStore, Store } from "../../src/ports.js";

let dir: string; let store: Store; let mem: MemoryStore & { close(): void }; let del: DeliveryStore & { close(): void }; let t = 0;
const clock = { now: () => new Date(Date.UTC(2026, 11, 16, 0, 0, t++)) };
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-d128-")); store = openSqliteStore(dir, clock, "w"); mem = openSqliteMemory(dir, "w"); del = openSqliteDelivery(dir, "w"); });
afterEach(() => { del.close(); mem.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });

const setup = () => {
  const ada = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
  const room = store.createRoom({ title: "shared", agentIds: [ada.id] }); if (room === "no-agent") throw new Error("room");
  return { ada, cid: room.id };
};
const say = (cid: string, text: string, extra: Record<string, unknown> = {}) =>
  store.append({ conversationId: cid, senderId: "owner", senderName: "Owner", senderRole: "owner", text, ...extra } as never);
const member: Viewer = { role: "member", canSeeConversation: () => true, sharesAgent: () => true } as never;

describe("D128 a stored pending post", () => {
  it("is in the owner's list with its delivery, and in no agent path, search or member view", () => {
    const { ada, cid } = setup();
    const p = say(cid, "zebra pending post", { clientMessageId: "c1", delivery: "pending" });
    expect(p.status).toBe("created");
    expect(store.messages(cid, {})!.find((m) => m.text === "zebra pending post")).toMatchObject({ delivery: "pending" });
    expect(del.unseen(ada.id, cid, 50).map((m) => m.text)).toEqual([]);
    expect(del.messagesAfter(cid, 0, 50).map((m) => m.text)).toEqual([]);
    expect(mem.recall(ada.id, "zebra", 10).messages).toEqual([]);
    expect(mem.readRoom(ada.id, cid, 50)!.map((m) => m.text)).toEqual([]);
    expect(store.search("zebra", { limit: 10, showTaint: false, canSee: () => true }).results).toEqual([]);
    // A member's stream and view: the event is refused, and the fields never reach a member.
    expect(canSend(member, { type: "message", message: { conversationId: cid, seq: 1, delivery: "pending" } })).toBe(false);
    expect(canSend(member, { type: "message", message: { conversationId: cid, seq: 1, delivery: "failed", deliveryFailure: "not_shared" } })).toBe(false);
    expect(canSend(member, { type: "message", message: { conversationId: cid, seq: 1, delivery: "delivered" } })).toBe(true);
    expect(canSend(member, { type: "message", message: { conversationId: cid, seq: 1 } })).toBe(true);
    expect(messageForViewer(member, { delivery: "delivered" as const, deliveryFailure: "not_shared" as const, text: "x" })).toEqual({ text: "x" });
  });

  it("failed is just as hidden; the reason is in the owner's view only", () => {
    const { ada, cid } = setup();
    say(cid, "zebra failed post", { clientMessageId: "c2", delivery: "pending" });
    store.setDelivery!(cid, 1, { delivery: "failed", failure: "host_unreachable" });
    expect(store.messages(cid, {})!.find((m) => m.clientMessageId === "c2")).toMatchObject({ delivery: "failed", deliveryFailure: "host_unreachable" });
    expect(mem.recall(ada.id, "zebra", 10).messages).toEqual([]);
    expect(del.unseen(ada.id, cid, 50)).toEqual([]);
  });

  it("delivered late: it takes the next number, so an agent whose position moved past it still gets it once, and recall finds it", () => {
    const { ada, cid } = setup();
    say(cid, "late zebra", { clientMessageId: "c3", delivery: "pending" }); // seq 1
    say(cid, "later line A"); say(cid, "later line B");  // seq 2, 3
    del.advance(ada.id, cid, 3); // the agent read everything it could see
    expect(del.unseen(ada.id, cid, 50)).toEqual([]);
    const m = store.setDelivery!(cid, 1, { delivery: "delivered" })!;
    expect(m.seq).toBe(4); expect(m.delivery).toBe("delivered");
    expect(del.unseen(ada.id, cid, 50).map((x) => x.text)).toEqual(["late zebra"]);
    expect(mem.recall(ada.id, "zebra", 10).messages.map((x) => x.text)).toEqual(["late zebra"]);
    expect(store.messageByClientId!(cid, "owner", "c3")!.seq).toBe(4);
    expect(store.search("zebra", { limit: 10, showTaint: false, canSee: () => true }).results.map((r) => r.seq)).toEqual([4]);
    // Delivering again changes nothing.
    expect(store.setDelivery!(cid, 4, { delivery: "delivered" })!.seq).toBe(4);
  });

  it("only a failed post can be deleted, and then it is gone for everyone; pendingPosts lists the pending ones", () => {
    const { cid } = setup();
    say(cid, "one", { clientMessageId: "d1", delivery: "pending" }); say(cid, "two", { clientMessageId: "d2", delivery: "pending" });
    expect(store.pendingPosts!().map((p) => p.clientMessageId)).toEqual(["d1", "d2"]);
    expect(store.pendingCount!(cid)).toBe(2);
    expect(store.deleteFailedPost!(cid, 1)).toBe(false); // pending
    store.setDelivery!(cid, 1, { delivery: "failed", failure: "room_post_rate" });
    expect(store.pendingCount!(cid)).toBe(1);
    expect(store.deleteFailedPost!(cid, 1)).toBe(true);
    expect(store.messageBySeq!(cid, 1)).toBeUndefined();
    expect(store.setDelivery!(cid, 1, { delivery: "delivered" })).toBeUndefined(); // a late accepted finds no line to bring back
    expect(store.deleteFailedPost!(cid, 2)).toBe(false);
  });

  it("a local message has no delivery at all and stays visible everywhere", () => {
    const { ada, cid } = setup();
    say(cid, "ordinary zebra");
    expect(store.messages(cid, {})![0]!.delivery).toBeUndefined();
    expect(mem.recall(ada.id, "zebra", 10).messages.map((m) => m.text)).toEqual(["ordinary zebra"]);
    expect(store.setDelivery!(cid, 1, { delivery: "failed", failure: "not_shared" })).toBeUndefined(); // not a mirror post
  });

  it("taint stays: a peer line that came in while the post was pending is still unreviewed after the post is delivered (QA on bf78f083)", () => {
    const { cid } = setup();
    say(cid, "my post", { clientMessageId: "t1", delivery: "pending" }); // seq 1: the owner said this before seeing what follows
    store.append({ conversationId: cid, senderId: "remote", senderName: "Wes", senderRole: "member", senderOrg: "Acme", senderPeer: "pA", text: "peer line", tainted: true } as never); // seq 2
    store.append({ conversationId: cid, senderId: "m1", senderName: "Mia", senderRole: "member", text: "member line" } as never); // seq 3
    expect(store.setDelivery!(cid, 1, { delivery: "delivered" })!.seq).toBe(4);
    const r = del.review!;
    expect(r.lastOwnerSeq(cid)).toBe(1); // not 4: the lines in between were not reviewed by the owner
    expect(r.peerKeysAfter(cid, r.lastOwnerSeq(cid)).length).toBeGreaterThan(0);
    expect(r.memberLineAfter(cid, r.lastOwnerSeq(cid))).toBe(true);
    expect(r.ownerPostsDesc(cid, 5).map((p) => p.seq)).toEqual([1]);
  });

  it("the owner's unread count and read position don't move past lines that came in while the post was pending (lead)", () => {
    const { cid } = setup();
    say(cid, "my post", { clientMessageId: "u1", delivery: "pending" }); // seq 1
    for (const t of ["peer one", "peer two"]) store.append({ conversationId: cid, senderId: "remote", senderName: "Wes", senderRole: "member", senderOrg: "Acme", senderPeer: "pA", text: t, tainted: true } as never);
    const before = store.conversation(cid)!;
    expect(before.unread).toBe(2);
    expect(store.setDelivery!(cid, 1, { delivery: "delivered" })!.seq).toBe(4);
    const after = store.conversation(cid)!;
    expect(after.unread).toBe(2); // both peer lines still unread
    const readSeq = (new DatabaseSync(join(dir, "orcie.db")).prepare("SELECT read_seq FROM conversations WHERE id=?").get(cid) as { read_seq: number }).read_seq;
    expect(readSeq).toBeLessThan(2); // the owner has not read past them
    store.markRead(cid);
    expect(store.conversation(cid)!.unread).toBe(0); // reading the room reads the moved post too
  });

  it("a member line that came in while the post was pending is still unhandled after it is delivered (QA on 67b54b26)", () => {
    const { ada, cid } = setup();
    say(cid, "my post", { clientMessageId: "h1", delivery: "pending" }); // seq 1, sent before the member line
    store.append({ conversationId: cid, senderId: "m1", senderName: "Mia", senderRole: "member", text: "member line" } as never); // seq 2
    expect(store.setDelivery!(cid, 1, { delivery: "delivered" })!.seq).toBe(3);
    del.advance(ada.id, cid, 3); // the agent has read everything, the moved post included
    expect(del.unhandledMember(ada.id, cid)).toBe(true); // the owner's post does not count as an answer to a line it never saw
  });
});
