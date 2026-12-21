// C4 2b: the invite hook for an application of ours reaches the pending record only after the mirror was made.
import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PeerFrameHandler } from "../src/adapters/peer-link.js";
import { openSqliteNetRooms } from "../src/adapters/sqlite-netrooms.js";
import { createRoomLink } from "../src/domain/room-link.js";

describe("room.invite after our application", () => {
  it("mirrors first, then tells the pending record; a refused invite does not", async () => {
    const handlers = new Map<string, PeerFrameHandler>(); const ev: string[] = []; const mirrors = new Set<string>();
    const store = openSqliteNetRooms(mkdtempSync(join(tmpdir(), "orcie-rl-")), "w");
    createRoomLink({
      peers: { register: (t: string, h: PeerFrameHandler) => { handlers.set(t, h); }, sendFrame: () => true },
      store, peer: () => ({ state: "active", name: "Alpha Org" }), audit: () => {}, now: () => new Date(0), selfOrg: () => "Home",
      isMirror: (r: string, p: string) => mirrors.has(`${p}/${r}`),
      host: { joined: () => {}, left: () => {}, reply: () => {} },
      guest: { invited: (r: { roomId: string }) => { ev.push(`invited ${r.roomId}`); }, msg: () => {}, ended: () => {}, orgs: () => {}, roster: () => {}, postResult: () => {} } as never,
      pending: { apply: () => {}, answer: () => {}, invited: (p: string, r: string) => { ev.push(`pending ${p} ${r}`); } },
    } as never);
    const call = (f: Record<string, unknown>) => handlers.get("room.invite")!({ peerId: "pA", frame: { t: "room.invite", seq: 1, ts: 0, ...f } });
    await call({ roomId: "r1", roomName: "Plan", orgs: [] });
    mirrors.add("pA/r1"); await call({ roomId: "r1", roomName: "Plan", orgs: [] });
    expect(ev).toEqual(["invited r1", "pending pA r1"]);
    store.close();
  });
});
