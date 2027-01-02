// D3667 slice 6 (Q197) [automapal-orcie-be]: agents create rooms and act as their room owners by tool
// (docs/design/d3667-workspace-permissions.md "What happens for agents", §112). create_room is open to any agent, which becomes the
// room's first room owner; room_members lists the room and, for an owner, its waiting invites; manage_room adds, removes, promotes,
// demotes, approves and rejects through the room-owner model (here a fake RoomOwnerActions that keeps the d3667 rules), with the
// calling agent as the actor. The taint gate (GATED) refuses both; a member's DM has neither.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TOOLS } from "@orcie/agent/tools";
import { EXTERNAL_TOOLS } from "../../src/adapters/external-tools.js";
import { createToolHandlers } from "../../src/domain/agent-tools.js";
import { createHiring } from "../../src/domain/hiring.js";
import { createRoomOwnerTools, type RoomOwnerActions, type RoomOwnerResult, type RoomPrincipal, type WaitingInvite } from "../../src/domain/room-owner-tools.js";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { openSqliteMemory } from "../../src/adapters/sqlite-memory.js";
import { openSqliteAudit } from "../../src/adapters/sqlite-audit.js";
import type { AuditLog, MemoryStore, Store, ToolContext } from "../../src/ports.js";

const key = (p: RoomPrincipal) => `${p.kind}:${p.id}`;
/** The d3667 rules in miniature: only a room owner acts; the first owner can't be removed or demoted. */
function fakeOwners() {
  const rooms = new Map<string, { first: string; m: Map<string, { who: RoomPrincipal; owner: boolean }>; invites: WaitingInvite[] }>();
  const calls: string[] = [];
  const gate = (roomId: string, actor: RoomPrincipal) => {
    const r = rooms.get(roomId);
    if (!r) return { r: undefined, no: { ok: false, code: "not_a_room" } as RoomOwnerResult };
    if (!r.m.get(key(actor))?.owner) return { r, no: { ok: false, code: "not_room_owner" } as RoomOwnerResult };
    return { r, no: undefined };
  };
  const owners: RoomOwnerActions = {
    isRoomOwner: (roomId, actor) => rooms.get(roomId)?.m.get(key(actor))?.owner === true,
    roomCreated(roomId, creator) { calls.push(`created ${roomId} ${key(creator)}`); rooms.set(roomId, { first: key(creator), m: new Map([[key(creator), { who: creator, owner: true }]]), invites: [] }); },
    members: (roomId) => { const r = rooms.get(roomId); return r ? [...r.m.values()] : undefined; },
    addMember(roomId, actor, member) {
      const { r, no } = gate(roomId, actor); if (no) return no;
      if (r!.m.has(key(member))) return { ok: false, code: "already_in_room" };
      r!.m.set(key(member), { who: member, owner: false }); calls.push(`add ${key(actor)} ${key(member)}`); return { ok: true };
    },
    removeMember(roomId, actor, member) {
      const { r, no } = gate(roomId, actor); if (no) return no;
      if (!r!.m.has(key(member))) return { ok: false, code: "not_in_room" };
      if (r!.first === key(member)) return { ok: false, code: "last_owner" };
      r!.m.delete(key(member)); return { ok: true };
    },
    setRoomOwner(roomId, actor, member, owner) {
      const { r, no } = gate(roomId, actor); if (no) return no;
      const m = r!.m.get(key(member)); if (!m) return { ok: false, code: "not_in_room" };
      if (!owner && r!.first === key(member)) return { ok: false, code: "last_owner" };
      m.owner = owner; return { ok: true };
    },
    waitingInvites(roomId, actor) { const { r, no } = gate(roomId, actor); return no && !no.ok ? no : { ok: true, invites: r!.invites }; },
    decideInvite(roomId, actor, inviteId, decision) {
      const { r, no } = gate(roomId, actor); if (no) return no;
      const i = r!.invites.findIndex((x) => x.id === inviteId); if (i < 0) return { ok: false, code: "no_invite" };
      const [inv] = r!.invites.splice(i, 1);
      if (decision === "approve") r!.m.set(key(inv!.invitee), { who: inv!.invitee, owner: false });
      return { ok: true };
    },
  };
  return { owners, rooms, calls };
}

let dir: string, store: Store, memory: MemoryStore & { close(): void }, audit: AuditLog & { close(): void };
let f: ReturnType<typeof fakeOwners>, changed: string[];
let tools: ReturnType<typeof createToolHandlers>;
let n = 0;
const clock = { now: () => new Date(Date.UTC(2027, 0, 2, 12, 0, n++)) };
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "orcie-3667s6-")); n = 0; changed = [];
  store = openSqliteStore(dir, clock, "w"); memory = openSqliteMemory(dir, "w"); audit = openSqliteAudit(dir, "w");
  f = fakeOwners();
  const hiring = createHiring({ store, providerIds: () => ["fake"], signedIn: async () => true, host: { cpus: 8, memoryMb: 16384 }, audit, clock, roomCreated: (id, c) => f.owners.roomCreated(id, c) });
  const roomOwners = createRoomOwnerTools({
    owners: f.owners, audit, clock, changed: (id) => changed.push(id),
    resolve: (who) => { const a = store.agents().find((x) => x.id === who || x.name.toLowerCase() === who.toLowerCase()); return a ? { kind: "agent", id: a.id } : who.startsWith("p_") ? { kind: "person", id: who } : undefined; },
    nameOf: (p) => p.kind === "agent" ? store.agent(p.id)?.name ?? p.id : p.id,
  });
  tools = createToolHandlers(memory, clock, undefined, hiring, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, audit, undefined, undefined, undefined, roomOwners);
});
afterEach(() => { memory.close(); audit.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });

const agent = (name: string) => store.createAgent({ name, providerId: "fake", model: "m" });
const ctxOf = (agentId: string, conversationId: string, o: Partial<ToolContext> = {}): ToolContext => ({ agentId, conversationId, tainted: false, ...o });
const run = async (ctx: ToolContext, name: string, args: unknown) => {
  try { return { ok: true, out: String(await tools(ctx)(name, args, undefined as never)) }; } catch (e) { return { ok: false, out: e instanceof Error ? e.message : "?" }; }
};
const kinds = () => audit.recent(200).map((e) => e.kind);

describe("D3667 slice 6: agents create rooms and act as room owners", () => {
  it("any agent creates a room, is put in it and becomes its first room owner", async () => {
    const ann = agent("ann"), bob = agent("bob");
    const r = await run(ctxOf(ann.id, ann.dmId), "create_room", { title: "Launch", agentIds: [bob.id] });
    expect(r.ok).toBe(true);
    expect(r.out).toMatch(/^created room Launch \(id .+\); you are its room owner/);
    const roomId = /\(id ([^)]+)\)/.exec(r.out)![1]!;
    expect(f.calls).toContain(`created ${roomId} agent:${ann.id}`);
    expect(memory.rooms(ann.id).map((x) => x.id)).toContain(roomId);
    const list = await run(ctxOf(ann.id, roomId), "room_members", {});
    expect(list.out).toContain("1 in this room; you are a room owner:");
    expect(list.out).toContain(`- ann (agent ${ann.id}), room owner`);
    expect(list.out).toContain("No invites are waiting.");
  });

  it("creating a room is refused in a tainted turn, a member's DM and to a connected agent", async () => {
    const ann = agent("ann");
    expect(await run(ctxOf(ann.id, ann.dmId, { tainted: true }), "create_room", { title: "X", agentIds: [] })).toEqual({ ok: false, out: "not available while handling untrusted input" });
    expect((await run(ctxOf(ann.id, ann.dmId, { memberDm: true }), "create_room", { title: "X", agentIds: [] })).ok).toBe(false);
    expect(f.calls).toEqual([]);
  });

  it("manage_room: the owner adds, promotes, demotes and removes; the first owner stays", async () => {
    const ann = agent("ann"), bob = agent("bob"), cy = agent("cy");
    const roomId = /\(id ([^)]+)\)/.exec((await run(ctxOf(ann.id, ann.dmId), "create_room", { title: "Launch", agentIds: [bob.id] })).out)![1]!;
    const asAnn = ctxOf(ann.id, roomId);
    expect(await run(asAnn, "manage_room", { action: "add", who: "@cy" })).toEqual({ ok: true, out: `cy (agent ${cy.id}) added to the room` });
    expect(await run(asAnn, "manage_room", { action: "add", who: "cy" })).toEqual({ ok: false, out: "already_in_room: they are already in this room" });
    expect(await run(asAnn, "manage_room", { action: "promote", who: cy.id })).toEqual({ ok: true, out: `cy (agent ${cy.id}) is now a room owner` });
    // A promoted owner acts too, but can't remove or demote the first owner.
    const asCy = ctxOf(cy.id, roomId);
    expect(await run(asCy, "manage_room", { action: "demote", who: "ann" })).toEqual({ ok: false, out: "last_owner: the room's first owner can't be removed or demoted" });
    expect(await run(asCy, "manage_room", { action: "remove", who: "ann" })).toEqual({ ok: false, out: "last_owner: the room's first owner can't be removed or demoted" });
    expect(await run(asAnn, "manage_room", { action: "demote", who: "cy" })).toEqual({ ok: true, out: `cy (agent ${cy.id}) is no longer a room owner` });
    expect(await run(asCy, "manage_room", { action: "remove", who: "ann" })).toEqual({ ok: false, out: "not_room_owner: only a room owner of this room can do that" });
    expect(await run(asAnn, "manage_room", { action: "remove", who: "cy" })).toEqual({ ok: true, out: `cy (agent ${cy.id}) removed from the room` });
    expect(changed).toEqual([roomId, roomId, roomId, roomId]);
    expect(kinds()).toEqual(expect.arrayContaining(["agent.room_created", "room.member_added", "room.member_promoted", "room.member_demoted", "room.member_removed", "room.owner_refused"]));
  });

  it("manage_room: approve and reject waiting invites by id; room_members lists them for owners only", async () => {
    const ann = agent("ann"), bob = agent("bob");
    const roomId = /\(id ([^)]+)\)/.exec((await run(ctxOf(ann.id, ann.dmId), "create_room", { title: "Launch", agentIds: [bob.id] })).out)![1]!;
    f.rooms.get(roomId)!.m.set(`agent:${bob.id}`, { who: { kind: "agent", id: bob.id }, owner: false });
    f.rooms.get(roomId)!.invites.push({ id: "inv_1", invitee: { kind: "person", id: "p_mia" }, invitedBy: { kind: "agent", id: bob.id } },
      { id: "inv_2", invitee: { kind: "person", id: "p_ola" }, invitedBy: { kind: "agent", id: bob.id } });
    const asAnn = ctxOf(ann.id, roomId), asBob = ctxOf(bob.id, roomId);
    const mine = (await run(asAnn, "room_members", { room: "#Launch" })).out;
    expect(mine).toContain("2 invites waiting for a room owner:");
    expect(mine).toContain(`- invite inv_1: p_mia (person p_mia), invited by bob (agent ${bob.id})`);
    const theirs = (await run(asBob, "room_members", { room: roomId })).out;
    expect(theirs).not.toContain("invite");
    expect(theirs).toContain(`- bob (agent ${bob.id})`);
    expect(await run(asBob, "manage_room", { action: "approve", inviteId: "inv_1" })).toEqual({ ok: false, out: "not_room_owner: only a room owner of this room can do that" });
    expect(await run(asAnn, "manage_room", { action: "approve", inviteId: "inv_1" })).toEqual({ ok: true, out: "invite inv_1 approved: they are in the room" });
    expect(await run(asAnn, "manage_room", { action: "reject", inviteId: "inv_2" })).toEqual({ ok: true, out: "invite inv_2 rejected" });
    expect(await run(asAnn, "manage_room", { action: "reject", inviteId: "inv_2" })).toEqual({ ok: false, out: "no_invite: no waiting invite with that id in this room; room_members lists them" });
    expect(f.rooms.get(roomId)!.m.has("person:p_mia")).toBe(true);
    expect(f.rooms.get(roomId)!.m.has("person:p_ola")).toBe(false);
  });

  it("refuses bad arguments, rooms the agent is not in, taint and a member's DM", async () => {
    const ann = agent("ann"), eve = agent("eve");
    const roomId = /\(id ([^)]+)\)/.exec((await run(ctxOf(ann.id, ann.dmId), "create_room", { title: "Launch", agentIds: [] })).out)![1]!;
    const asAnn = ctxOf(ann.id, roomId);
    expect((await run(asAnn, "manage_room", { action: "ban", who: "eve" })).out).toBe("action must be one of add, remove, promote, demote, approve, reject");
    expect((await run(asAnn, "manage_room", { action: "approve", who: "eve" })).out).toBe("approve takes inviteId, not who");
    expect((await run(asAnn, "manage_room", { action: "add", inviteId: "inv_1" })).out).toBe("add takes who, not inviteId");
    expect((await run(asAnn, "manage_room", { action: "approve", inviteId: "../x" })).out).toBe("inviteId must be the invite's id, from room_members");
    expect((await run(asAnn, "manage_room", { action: "add", who: "nobody" })).out).toBe('no agent or person "nobody"');
    expect((await run(asAnn, "manage_room", { action: "add", who: "eve", extra: 1 })).ok).toBe(false);
    // eve is in no room: she can't reach ann's room by id or name, and her DM is not a room.
    expect((await run(ctxOf(eve.id, eve.dmId), "manage_room", { room: roomId, action: "add", who: "eve" })).out).toMatch(/^you are not in a room named/);
    expect((await run(ctxOf(eve.id, eve.dmId), "room_members", {})).out).toBe("not_a_room: that conversation is not a room");
    expect(await run(ctxOf(ann.id, roomId, { tainted: true }), "manage_room", { action: "add", who: "eve" })).toEqual({ ok: false, out: "not available while handling untrusted input" });
    expect(await run(ctxOf(ann.id, roomId, { tainted: true }), "room_members", {})).toEqual({ ok: false, out: "not available while handling untrusted input" });
    expect((await run(ctxOf(ann.id, roomId, { memberDm: true }), "manage_room", { action: "add", who: "eve" })).ok).toBe(false);
    expect(f.rooms.get(roomId)!.m.has(`agent:${eve.id}`)).toBe(false);
  });

  it("without the room-owner model the tools are unknown and create_room stays HR's", async () => {
    const ann = agent("ann");
    const bare = createToolHandlers(memory, clock, undefined, createHiring({ store, providerIds: () => ["fake"], signedIn: async () => true, host: { cpus: 8, memoryMb: 16384 }, audit, clock }));
    const go = async (name: string, args: unknown) => { try { return await bare(ctxOf(ann.id, ann.dmId))(name, args, undefined as never); } catch (e) { return (e as Error).message; } };
    expect(await go("manage_room", { action: "add", who: "x" })).toBe("unknown tool");
    expect(await go("room_members", {})).toBe("unknown tool");
    expect(await go("create_room", { title: "X", agentIds: [] })).toBe("only the HR agent can do that");
  });

  it("the agent package offers both tools, and the external set is the agent package's", () => {
    for (const t of ["room_members", "manage_room"]) {
      expect(TOOLS.some((x) => x.name === t)).toBe(true);
      expect(EXTERNAL_TOOLS.some((x) => x.name === t)).toBe(true);
    }
  });
});
