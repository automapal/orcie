// QA, Dec 8: the guest hook is wired in server.ts, and nothing else restricts a mirror's turns. These tests go through startServer with
// a real mirror (made by the guest's own invited hook) and no test-supplied `restricted`, and read the one function the router is given.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { GUEST_OWNER_NOTICE, GUEST_ROOM_NOTICE } from "../../src/domain/guest-restricted.js";

let dir = ""; let srv: RunningServer | undefined;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-gw-")); });
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); });

describe("a mirror room's turns are restricted by server.ts's own wiring", () => {
  const boot = async () => {
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, peerTimers: false });
    const agent = srv.store.agents()[0]!;
    await srv.roomsForTest!.guest.invited({ peerId: "p1", org: "Acme", roomId: "r1", roomName: "Acme room", orgs: ["Acme"] });
    const mirror = srv.store.conversations().find((c) => c.title === "Acme room")!;
    const own = srv.store.createRoom({ title: "Our room", agentIds: [agent.id] });
    if (own === "no-agent") throw new Error("room");
    return { agent, mirror, own, hook: srv.roomsForTest!.restricted };
  };
  it("a mirror gets no tools at all and is tainted; our own room and a DM get no restriction", async () => {
    const { agent, mirror, own, hook } = await boot();
    const h = hook(mirror.id, agent.id);
    expect(h?.tools).toEqual([]);
    expect(h?.tainted).toBe(true);
    expect(hook(own.id, agent.id)).toBeUndefined();
    expect(hook(agent.dmId, agent.id)).toBeUndefined();
  });
  it("when the image can't run it, the room and the owner's DM each get their one stored line", async () => {
    const { agent, mirror, hook } = await boot();
    const before = (id: string) => (srv!.store.messages(id, { limit: 200 }) ?? []).length;
    const m0 = before(mirror.id), d0 = before(agent.dmId);
    hook(mirror.id, agent.id)!.refused!("old");
    const room = (srv!.store.messages(mirror.id, { limit: 200 }) ?? []).slice(m0), dm = (srv!.store.messages(agent.dmId, { limit: 200 }) ?? []).slice(d0);
    expect(room.map((m) => m.text)).toEqual([GUEST_ROOM_NOTICE(agent.name)]);
    expect(dm.map((m) => m.text)).toEqual([GUEST_OWNER_NOTICE(agent.name, "Acme room")]);
    expect([...room, ...dm].every((m) => m.senderRole === "system")).toBe(true);
  });
});
