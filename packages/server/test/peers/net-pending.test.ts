// C4 release 2 (docs/design/c4-rooms.md section 3, test 20): the pending invites and applications that came in by identifier.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ROOM_LIMITS } from "@orcie/contract";
import { openSqliteNetRooms, type NetRoomStore } from "../../src/adapters/sqlite-netrooms.js";

let dir = "", store: (NetRoomStore & { close(): void }) | undefined;
const t0 = Date.parse("2026-12-20T10:00:00Z");
const LIM = { perIdentifierPerDay: ROOM_LIMITS.pendingPerIdentifierPerDay, total: ROOM_LIMITS.pendingTotal, ttlMs: ROOM_LIMITS.inviteTtlMs };
const at = (ms: number) => new Date(t0 + ms);
const ident = (n: number) => `n${n}.user.orcie.automapal.com`;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-np-")); store = openSqliteNetRooms(dir, "w"); });
afterEach(() => { store?.close(); store = undefined; rmSync(dir, { recursive: true, force: true }); });

describe("pending invites and applications (release 2)", () => {
  it("keeps an item for 7 days, then it is gone", () => {
    const r = store!.addPending({ kind: "invite", identifier: ident(1), roomId: "r1" }, at(0), LIM);
    expect(r.ok).toBe(true);
    expect(store!.pendingList(at(6 * 86_400_000)).map((p) => [p.kind, p.identifier, p.roomId])).toEqual([["invite", ident(1), "r1"]]);
    expect(store!.pendingList(at(7 * 86_400_000 + 1))).toEqual([]);
  });

  it("refuses the 6th from one identifier in a day, even after answers, and allows it a day later", () => {
    for (let i = 0; i < 5; i++) {
      const r = store!.addPending({ kind: "apply", identifier: ident(1), roomId: `r${i}` }, at(i), LIM);
      expect(r.ok).toBe(true);
      if (r.ok) store!.answerPending(r.pending.id, at(i));
    }
    expect(store!.addPending({ kind: "apply", identifier: ident(1), roomId: "r9" }, at(10), LIM)).toEqual({ ok: false, reason: "identifier_limit" });
    expect(store!.addPending({ kind: "apply", identifier: ident(2), roomId: "r9" }, at(10), LIM).ok).toBe(true);
    expect(store!.addPending({ kind: "apply", identifier: ident(1), roomId: "r9" }, at(86_400_000 + 10), LIM).ok).toBe(true);
  });

  it("refuses the 51st pending overall; answering one frees a place", () => {
    const ids: number[] = [];
    for (let i = 0; i < 50; i++) { const r = store!.addPending({ kind: "invite", identifier: ident(i), roomId: "r" }, at(i), LIM); expect(r.ok).toBe(true); if (r.ok) ids.push(r.pending.id); }
    expect(store!.addPending({ kind: "invite", identifier: ident(99), roomId: "r" }, at(60), LIM)).toEqual({ ok: false, reason: "total_limit" });
    expect(store!.answerPending(ids[0]!, at(61))).toBe(true);
    expect(store!.answerPending(ids[0]!, at(62))).toBe(false);
    expect(store!.addPending({ kind: "invite", identifier: ident(99), roomId: "r" }, at(63), LIM).ok).toBe(true);
  });

  it("expired items do not count toward the total, and a second identical one is a duplicate", () => {
    for (let i = 0; i < 50; i++) store!.addPending({ kind: "invite", identifier: ident(i), roomId: "r" }, at(0), LIM);
    expect(store!.addPending({ kind: "invite", identifier: ident(0), roomId: "r" }, at(1), LIM)).toEqual({ ok: false, reason: "duplicate" });
    expect(store!.addPending({ kind: "invite", identifier: ident(77), roomId: "r" }, at(8 * 86_400_000), LIM).ok).toBe(true);
  });

  it("a pending item 2 days old is still listed; the day count looks at the last 24 hours only", () => {
    for (let i = 0; i < 5; i++) store!.addPending({ kind: "invite", identifier: ident(1), roomId: `r${i}` }, at(0), LIM);
    // 2 days later another identifier's request runs the cleanup; the five unanswered, unexpired ones must survive it.
    expect(store!.addPending({ kind: "invite", identifier: ident(2), roomId: "x" }, at(2 * 86_400_000), LIM).ok).toBe(true);
    expect(store!.pendingList(at(2 * 86_400_000)).filter((p) => p.identifier === ident(1))).toHaveLength(5);
    expect(store!.addPending({ kind: "invite", identifier: ident(1), roomId: "r0" }, at(2 * 86_400_000), LIM)).toEqual({ ok: false, reason: "duplicate" });
    expect(store!.addPending({ kind: "invite", identifier: ident(1), roomId: "new" }, at(2 * 86_400_000), LIM).ok).toBe(true);
  });

  it("survives a restart", () => {
    store!.addPending({ kind: "invite", identifier: ident(1), roomId: "r1" }, at(0), LIM);
    store!.close(); store = openSqliteNetRooms(dir, "w");
    expect(store.pendingList(at(1))).toHaveLength(1);
  });

  it("keeps our own outgoing applications limited per identifier and in total, across a restart", () => {
    const L = { perIdentifierPerDay: 2, total: 3 };
    expect(store!.recordOutgoing(ident(1), at(0), L)).toBe("ok");
    expect(store!.recordOutgoing(ident(1), at(1), L)).toBe("ok");
    store!.close(); store = openSqliteNetRooms(dir, "w");
    expect(store.recordOutgoing(ident(1), at(2), L)).toBe("identifier_limit");
    expect(store.recordOutgoing(ident(2), at(3), L)).toBe("ok");
    expect(store.recordOutgoing(ident(3), at(4), L)).toBe("total_limit");
    expect(store.recordOutgoing(ident(3), at(86_400_000 + 5), L)).toBe("ok");
  });
});
