// #1632 slice 4 (d1632 §3) [automapal-orcie-be-4]: groups from a sign-in plugin, and the owner's group-to-role map.
// Groups are opaque to core; the map only ever gives member or viewer, never owner, and never touches an owner.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { pluginSigninProvider, type MountedPlugin } from "../../src/adapters/plugin-routes.js";
import { openSqlitePeople } from "../../src/adapters/sqlite-people.js";
import { openSqliteSigninSources } from "../../src/adapters/sqlite-signin-sources.js";
import { groupRoleDecision } from "../../src/domain/group-roles.js";

let dir = "";
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
const fresh = () => (dir = mkdtempSync(join(tmpdir(), "orcie-1632-s4-")));

describe("#1632 slice 4: groups in signin.complete", () => {
  const mounted = (reply: unknown): MountedPlugin => ({ id: "acme", enabled: true, ports: { signin: [{ id: "main", label: "Acme" }] }, net: [], people: ["link"], async call() { return reply; } });
  const complete = (reply: unknown) => pluginSigninProvider(mounted(reply), { id: "main", label: "Acme" }).complete({ query: "" } as any);

  it("no groups field: no groups on the identity (old SDK plugins unchanged)", async () => {
    expect(await complete({ sub: "u1" })).toEqual({ sub: "u1" });
  });

  it("keeps plain-text groups of 1-128 characters, drops the rest, dedupes, keeps the first 50", async () => {
    const many = Array.from({ length: 60 }, (_, i) => `g${i}`);
    const id = await complete({ sub: "u1", groups: ["Staff", "", "x".repeat(129), "bad\u0007", 7, "Staff", "x".repeat(128), ...many] });
    expect(id?.groups?.slice(0, 2)).toEqual(["Staff", "x".repeat(128)]);
    expect(id?.groups).toHaveLength(50);
    expect(id?.groups?.at(-1)).toBe("g47");
  });

  it("a groups field that is not a list is a bad identity", async () => {
    await expect(complete({ sub: "u1", groups: "Staff" })).rejects.toThrow("bad_identity");
  });
});

describe("#1632 slice 4: the decision", () => {
  const map = [{ group: "Staff", role: "member" as const }, { group: "Guests", role: "viewer" as const }];
  const p = (o: Partial<{ role: "owner" | "member" | "viewer"; state: "pending" | "approved" | "disabled"; roleByHand: true; admitRole: "member" | "viewer" }> = {}) => ({ role: "viewer" as const, state: "approved" as const, ...o });

  it("the highest mapped role wins and can raise or lower", () => {
    expect(groupRoleDecision(p(), ["Guests", "Staff"], map)).toEqual({ kind: "set", from: "viewer", to: "member" });
    expect(groupRoleDecision(p({ role: "member" }), ["Guests"], map)).toEqual({ kind: "set", from: "member", to: "viewer" });
    expect(groupRoleDecision(p({ role: "member" }), ["Staff"], map)).toEqual({ kind: "skip" });
  });

  it("never touches an owner, a role set by hand, a disabled person, or anyone when the map is empty", () => {
    expect(groupRoleDecision(p({ role: "owner" }), ["Guests"], map)).toEqual({ kind: "skip" });
    expect(groupRoleDecision(p({ roleByHand: true }), ["Staff"], map)).toEqual({ kind: "skip" });
    expect(groupRoleDecision(p({ state: "disabled" }), ["Staff"], map)).toEqual({ kind: "skip" });
    expect(groupRoleDecision(p(), ["Staff"], [])).toEqual({ kind: "skip" });
  });

  it("with no mapped group left, falls back to the role set at approval, else keeps the role", () => {
    expect(groupRoleDecision(p({ role: "member", admitRole: "viewer" }), ["Other"], map)).toEqual({ kind: "set", from: "member", to: "viewer" });
    expect(groupRoleDecision(p({ role: "member" }), [], map)).toEqual({ kind: "skip" });
  });

  it("pending: grants nothing, only a suggestion for the asks-to-join card", () => {
    expect(groupRoleDecision(p({ state: "pending", role: "member" }), ["Guests", "Staff"], map)).toEqual({ kind: "suggest", role: "member" });
    expect(groupRoleDecision(p({ state: "pending", role: "member" }), ["Other"], map)).toEqual({ kind: "suggest", role: null });
  });
});

describe("#1632 slice 4: stores", () => {
  it("the map round-trips per source and is replaced whole", () => {
    const s = openSqliteSigninSources(fresh(), "default");
    expect(s.groupRoles("acme--main")).toEqual([]);
    s.setGroupRoles("acme--main", [{ group: "Staff", role: "member" }, { group: "Guests", role: "viewer" }], new Date("2026-12-28T10:00:00Z"));
    s.setGroupRoles("other--x", [{ group: "Staff", role: "viewer" }], new Date("2026-12-28T10:00:00Z"));
    expect(s.groupRoles("acme--main")).toEqual([{ group: "Guests", role: "viewer" }, { group: "Staff", role: "member" }]);
    s.setGroupRoles("acme--main", [{ group: "Staff", role: "viewer" }], new Date("2026-12-28T10:01:00Z"));
    expect(s.groupRoles("acme--main")).toEqual([{ group: "Staff", role: "viewer" }]);
    expect(s.groupRoles("other--x")).toEqual([{ group: "Staff", role: "viewer" }]);
    s.close();
  });

  it("people: setRole never changes an owner; the marks round-trip and stay off the record until set", () => {
    const ppl = openSqlitePeople(fresh(), "default", new Date("2026-12-28T10:00:00Z"));
    const a = ppl.create({ displayName: "Ann", email: "ann@acme.example", googleSub: null }, new Date("2026-12-28T10:00:00Z"));
    expect(ppl.get(a.id)).not.toHaveProperty("roleByHand");
    expect(ppl.setRole(a.id, "viewer")).toBe(true);
    expect(ppl.get(a.id)?.role).toBe("viewer");
    ppl.setRoleMarks(a.id, { byHand: true, admitRole: "member", suggestedRole: "viewer" });
    expect(ppl.get(a.id)).toMatchObject({ roleByHand: true, admitRole: "member", suggestedRole: "viewer" });
    ppl.setRoleMarks(a.id, { byHand: false, suggestedRole: null });
    expect(ppl.get(a.id)).not.toHaveProperty("roleByHand");
    expect(ppl.get(a.id)).not.toHaveProperty("suggestedRole");
    const owner = ppl.list().find((x) => x.role === "owner");
    if (owner) { expect(ppl.setRole(owner.id, "viewer")).toBe(false); expect(ppl.get(owner.id)?.role).toBe("owner"); }
    ppl.close();
  });
});
