// #1633 (D1632 §5 slice 6): the permission keys and the role table's ceiling.
// Author: [automapal-orcie-fe-3]
import { describe, expect, it } from "vitest";
import { clampPerms, grantablePerms, isPermissionKey, OWNER_ONLY_PERMS, parsePerms, permitted, PERMISSION_KEYS, ROLE_PERMISSION_DEFAULTS } from "../src/index.js";

describe("#1633 permission keys", () => {
  it("lists the design's keys, and the settings.* keys are owner-only", () => {
    expect(PERMISSION_KEYS).toEqual(["rooms.read", "rooms.post", "agents.view", "agents.manage", "people.view", "people.manage", "vault.use",
      "settings.signin", "settings.plugins", "settings.billing", "audit.view"]);
    expect(OWNER_ONLY_PERMS).toEqual(["settings.signin", "settings.plugins", "settings.billing"]);
    expect(isPermissionKey("rooms.read")).toBe(true);
    expect(isPermissionKey("settings.everything")).toBe(false);
    expect(isPermissionKey(3)).toBe(false);
  });
  it("never offers an owner-only key, and the grantable keys are the defaults", () => {
    for (const role of ["member", "viewer"] as const) {
      expect(grantablePerms(role).some((k) => OWNER_ONLY_PERMS.includes(k))).toBe(false);
      expect([...grantablePerms(role)].sort()).toEqual([...ROLE_PERMISSION_DEFAULTS[role]].sort());
    }
    expect(grantablePerms("viewer")).toEqual(["rooms.read", "agents.view"]);
  });
  it("clamps to the ceiling: an unknown, owner-only or above-default key is dropped", () => {
    expect(clampPerms("viewer", ["rooms.post", "agents.view", "settings.plugins", "nope", "agents.view"])).toEqual(["agents.view"]);
    expect(clampPerms("member", ["agents.manage", "rooms.read"])).toEqual(["rooms.read", "agents.manage"]);
  });
  it("no perms on the session means today's view; a list hides what it lacks", () => {
    expect(permitted(undefined, "audit.view")).toBe(true);
    expect(permitted([], "rooms.read")).toBe(false);
    expect(permitted(["agents.view"], "agents.view")).toBe(true);
    expect(parsePerms(undefined)).toBeUndefined();
    expect(parsePerms("rooms.read")).toBeUndefined();
    expect(parsePerms(["audit.view", "x", "rooms.read"])).toEqual(["rooms.read", "audit.view"]);
  });
});
