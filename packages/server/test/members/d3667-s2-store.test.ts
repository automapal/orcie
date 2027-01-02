// D3667 slice 2 [automapal-orcie-be-2] (docs/design/d3667-workspace-permissions.md §2, §5): the room-roles store and the one-time
// move to fixed permissions. An existing workspace keeps its rooms and memberships; each room gets its creator (or the people
// holding room.manage there, or else the first owner) as room owner; viewers and custom roles become members; stored policies,
// share rows and custom roles move to archive tables and are no longer read.
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { openSqlitePeople } from "../../src/adapters/sqlite-people.js";
import { openSqlitePolicies } from "../../src/adapters/sqlite-policies.js";
import { openSqliteRoomRoles } from "../../src/adapters/sqlite-room-roles.js";
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

let dir = ""; const closers: Array<() => void> = [];
afterEach(() => { for (const c of closers.splice(0)) c(); if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
const at = new Date("2027-01-02T12:00:00Z"), clock = { now: () => at };

/** A workspace as it was before D3667: rooms, an agent, a member, a viewer, a custom role and stored policies. */
function before() {
  dir = mkdtempSync(join(tmpdir(), "orcie-d3667s2-"));
  const store = openSqliteStore(dir, clock, "w"), people = openSqlitePeople(dir, "w", at), policies = openSqlitePolicies(dir, "w");
  closers.push(() => policies.close(), () => people.close(), () => store.close());
  const ada = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
  const mk = (title: string, createdBy?: string) => { const r = store.createRoom({ title, agentIds: [ada.id], ...(createdBy !== undefined ? { createdBy } : {}) }); if (r === "no-agent") throw new Error("room"); return r.id; };
  const rae = people.create({ displayName: "Rae", email: "rae@example.com", googleSub: null }, at);
  const vic = people.create({ displayName: "Vic", email: "vic@example.com", googleSub: null }, at);
  const cam = people.create({ displayName: "Cam", email: "cam@example.com", googleSub: null }, at);
  for (const p of [rae, vic, cam]) people.setState(p.id, "approved", at);
  expect(policies.addCustomRole({ name: "ops", label: "Ops", base: "member" }, at)).toBe(true);
  people.setRole(rae.id, "member"); people.setRole(vic.id, "viewer"); people.setRole(cam.id, "member", "ops");
  people.setRoleMarks(vic.id, { admitRole: "viewer", suggestedRole: "ops" });
  policies.setDefaultRole("ops", at);
  const byRae = mk("Rae's", rae.id), byAda = mk("Ada's", ada.id), byOwner = mk("Owner's"), gone = mk("Gone", "someone-removed"), managed = mk("Managed", "");
  policies.add({ principalKind: "person", principalId: cam.id, effect: "allow", perm: "room.manage", resource: `room:${managed}`, createdBy: "owner" }, at);
  policies.add({ principalKind: "person", principalId: rae.id, effect: "allow", perm: "agent.talk", resource: `agent:${ada.id}`, createdBy: "owner" }, at);
  policies.add({ principalKind: "role", principalId: "member", effect: "deny", perm: "agent.run", resource: "*", createdBy: "owner" }, at);
  return { store, people, policies, ada, rae, vic, cam, rooms: { byRae, byAda, byOwner, gone, managed } };
}

describe("D3667 slice 2: the move to fixed permissions", () => {
  it("makes each room's creator its room owner, else the people with room.manage there, else the first owner", () => {
    const w = before();
    const roles = openSqliteRoomRoles(dir, "w", at); closers.unshift(() => roles.close());
    expect(roles.owners(w.rooms.byRae)).toEqual([{ kind: "person", id: w.rae.id }]);
    expect(roles.owners(w.rooms.byAda)).toEqual([{ kind: "agent", id: w.ada.id }]);
    expect(roles.owners(w.rooms.byOwner)).toEqual([{ kind: "person", id: "owner" }]);
    expect(roles.owners(w.rooms.gone)).toEqual([{ kind: "person", id: "owner" }]);
    expect(roles.owners(w.rooms.managed)).toEqual([{ kind: "person", id: w.cam.id }]);
    expect(roles.ownedBy({ kind: "person", id: w.rae.id })).toEqual([w.rooms.byRae]);
    // Room memberships are kept.
    expect(w.store.conversation(w.rooms.byRae)?.memberIds).toEqual([w.ada.id]);
  });

  it("makes viewers and custom-role people members, and clears roles other than owner and member", () => {
    const w = before();
    openSqliteRoomRoles(dir, "w", at).close();
    const vic = w.people.get(w.vic.id)!, cam = w.people.get(w.cam.id)!;
    expect([vic.role, vic.canSend, vic.admitRole, vic.suggestedRole]).toEqual(["member", true, undefined, undefined]);
    expect([cam.role, cam.customRole]).toEqual(["member", undefined]);
    expect(w.people.get("owner")!.role).toBe("owner");
  });

  it("archives every stored policy, share row and custom role, keeps them, and stops reading them", () => {
    const w = before();
    expect(w.policies.rows()).toHaveLength(3);
    openSqliteRoomRoles(dir, "w", at).close();
    // The policy store already open re-reads (the version moved) and finds nothing.
    expect([w.policies.rows(), w.policies.customRoles(), w.policies.defaultRole()]).toEqual([[], [], "viewer"]);
    const db = new DatabaseSync(join(dir, "orcie.db")); closers.unshift(() => db.close());
    const kept = db.prepare("SELECT principal_kind, perm, resource FROM policies_archive WHERE workspace_id='w' ORDER BY perm").all();
    expect(kept.map((r) => `${r["principal_kind"]} ${r["perm"]} ${r["resource"]}`)).toEqual([
      "role agent.run *", `person agent.talk agent:${w.ada.id}`, `person room.manage room:${w.rooms.managed}`]);
    expect(db.prepare("SELECT name FROM custom_roles_archive WHERE workspace_id='w'").all().map((r) => r["name"])).toEqual(["ops"]);
  });

  it("runs once: a second open changes nothing, and later rows stay", () => {
    const w = before();
    openSqliteRoomRoles(dir, "w", at).close();
    w.people.setRole(w.rae.id, "viewer");
    w.policies.add({ principalKind: "role", principalId: "member", effect: "deny", perm: "agent.run", resource: "*", createdBy: "owner" }, at);
    const roles = openSqliteRoomRoles(dir, "w", at); closers.unshift(() => roles.close());
    expect([w.people.get(w.rae.id)!.role, w.policies.rows().length]).toEqual(["viewer", 1]);
    expect(roles.owners(w.rooms.byRae)).toEqual([{ kind: "person", id: w.rae.id }]);
  });

  it("opens on a fresh data folder before the other stores", () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-d3667s2-"));
    const roles = openSqliteRoomRoles(dir, "w", at); closers.push(() => roles.close());
    expect(roles.owners("r1")).toEqual([]);
  });
});

describe("D3667 slice 2: room owners and waiting invites", () => {
  it("adds, lists and removes room owners, people and agents alike", () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-d3667s2-"));
    const roles = openSqliteRoomRoles(dir, "w", at); closers.push(() => roles.close());
    expect(roles.addOwner("r1", { kind: "person", id: "p1" }, "owner", at)).toBe(true);
    expect(roles.addOwner("r1", { kind: "person", id: "p1" }, "owner", at)).toBe(false);
    expect(roles.addOwner("r1", { kind: "agent", id: "a1" }, "p1", at)).toBe(true);
    expect(roles.owners("r1")).toEqual([{ kind: "person", id: "p1" }, { kind: "agent", id: "a1" }]);
    expect([roles.isOwner("r1", { kind: "agent", id: "a1" }), roles.isOwner("r1", { kind: "person", id: "a1" })]).toEqual([true, false]);
    expect(roles.removeOwner("r1", { kind: "person", id: "p1" })).toBe(true);
    expect(roles.removeOwner("r1", { kind: "person", id: "p1" })).toBe(false);
    expect(roles.owners("r1")).toEqual([{ kind: "agent", id: "a1" }]);
  });

  it("keeps one waiting invite per person and room until a room owner takes it", () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-d3667s2-"));
    const roles = openSqliteRoomRoles(dir, "w", at); closers.push(() => roles.close());
    const a = roles.invite("r1", "p2", "p1", at);
    expect(roles.invite("r1", "p2", "p3", at)).toEqual(a);
    expect(a).toMatchObject({ roomId: "r1", personId: "p2", invitedBy: "p1", createdAt: at.toISOString() });
    roles.invite("r2", "p4", "p1", at);
    expect(roles.invites("r1")).toEqual([a]);
    expect(roles.invitesBy("p1").map((i) => i.roomId)).toEqual(["r1", "r2"]);
    expect(roles.takeInvite("r2", a.id)).toBeUndefined();
    expect(roles.takeInvite("r1", a.id)).toEqual(a);
    expect(roles.invites("r1")).toEqual([]);
    expect(roles.dropInvitesOf("p1")).toBe(1);
    expect(roles.invitesBy("p1")).toEqual([]);
  });

  it("forgets a deleted room's owners and invites", () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-d3667s2-"));
    const roles = openSqliteRoomRoles(dir, "w", at); closers.push(() => roles.close());
    roles.addOwner("r1", { kind: "person", id: "p1" }, "owner", at); roles.invite("r1", "p2", "p1", at);
    roles.forgetRoom("r1");
    expect([roles.owners("r1"), roles.invites("r1")]).toEqual([[], []]);
  });
});
