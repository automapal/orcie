// #1633 [automapal-orcie-be-4] (d1632-signin-plugins.md §5): the permission keys and the routes that carry them.
import { describe, expect, it } from "vitest";
import { M1_ROUTES, OWNER_ONLY_PERMISSIONS, PERMISSION_KEYS, isPermissionKey } from "../src/index.js";

describe("#1633 permission keys", () => {
  it("lists the §5 keys once each; settings.*, people.*, vault and audit are owner-only", () => {
    expect(new Set(PERMISSION_KEYS).size).toBe(PERMISSION_KEYS.length);
    for (const k of ["rooms.read", "rooms.post", "agents.view", "agents.manage", "people.view", "people.manage", "people.signout", "vault.use", "settings.signin", "settings.plugins", "settings.billing", "audit.view"]) expect(isPermissionKey(k)).toBe(true);
    for (const k of ["", "rooms", "ROOMS.READ", "settings.*", 1, null]) expect(isPermissionKey(k)).toBe(false);
    for (const k of PERMISSION_KEYS.filter((k) => k.startsWith("settings."))) expect(OWNER_ONLY_PERMISSIONS).toContain(k);
  });
  it("every route perm is a known key, and no route carries an owner-only key", () => {
    const withPerm = M1_ROUTES.filter((r) => r.perm !== undefined);
    expect(withPerm.length).toBeGreaterThan(0);
    for (const r of withPerm) {
      expect(isPermissionKey(r.perm), `${r.method} ${r.pattern}`).toBe(true);
      expect(OWNER_ONLY_PERMISSIONS, `${r.method} ${r.pattern}`).not.toContain(r.perm);
    }
    // The member and viewer access levels are reachable by non-owners, so each must say which key it needs.
    for (const r of M1_ROUTES.filter((r) => r.access === "member" || r.access === "viewer")) expect(r.perm, `${r.method} ${r.pattern}`).toBeDefined();
    expect(M1_ROUTES.find((r) => r.method === "POST" && r.pattern === "/api/conversations/:id/messages")?.perm).toBe("rooms.post");
    expect(M1_ROUTES.find((r) => r.method === "POST" && r.pattern === "/api/agents/:id/stop")?.perm).toBe("agents.manage");
  });
});
