// C4 §3 step 4: a room.answer for a room hosted here and shared with the sender is the guest's acceptance, not an answer to our application [automapal-orcie-be-2].
import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PeerFrameHandler } from "../../src/adapters/peer-link.js";
import { ORG_REF, openSqliteNetRooms } from "../../src/adapters/sqlite-netrooms.js";
import { createRoomLink } from "../../src/domain/room-link.js";

describe("room.answer routing", () => {
  it("calls accepted for a shared hosted room, sends the rest to the pending record, and never accepts a decline or a removed org", async () => {
    const handlers = new Map<string, PeerFrameHandler>(); const ev: string[] = []; const audits: string[] = [];
    const store = openSqliteNetRooms(mkdtempSync(join(tmpdir(), "orcie-rl-")), "w");
    const now = new Date("2026-12-01T00:00:00Z");
    for (const roomId of ["hosted", "left"]) store.addInvite({ roomId, peerId: "pA", agentRef: ORG_REF, delivery: "all", createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + 86_400_000).toISOString() });
    store.leaveOrg("left", "pA", now);
    createRoomLink({
      peers: { register: (t: string, h: PeerFrameHandler) => { handlers.set(t, h); }, sendFrame: () => true },
      store, peer: () => ({ state: "active", name: "Alpha Org" }), audit: (k: string) => { audits.push(k); }, now: () => now, selfOrg: () => "Home",
      isMirror: () => false, host: { joined: () => {}, left: () => {}, reply: () => {} },
      accepted: (a: { peerId: string; org: string; roomId: string }) => { ev.push(`accepted ${a.peerId} ${a.org} ${a.roomId}`); },
      guest: {} as never,
      pending: { apply: () => {}, answer: (p: string, r: string, ok: boolean) => { ev.push(`pending ${p} ${r} ${ok}`); } },
    } as never);
    const answer = (roomId: string, accept: boolean) => handlers.get("room.answer")!({ peerId: "pA", frame: { t: "room.answer", seq: 1, ts: 0, roomId, accept } });
    await answer("hosted", true);
    await answer("hosted", false);
    await answer("left", true);
    await answer("applied", true);
    // A decline posts nothing; a removed org is no longer shared with, so its answer goes to the pending record (which holds nothing for it).
    expect(ev).toEqual(["accepted pA Alpha Org hosted", "pending pA left true", "pending pA applied true"]);
    expect(audits).toEqual([]); // the share's answers are never refused
    store.close();
  });
});
