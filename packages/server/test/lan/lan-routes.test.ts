import { describe, it, expect } from "vitest";
import { M1_ROUTES } from "@orcie/contract";
import { LAN_SECRET, LAN_POWER, LAN_OK, lanClassOf, lanRefusal } from "../../src/domain/lan-routes.js";

// Author: automapal-backend-dev-2. Platform-neutral (table only).
describe("D136 LAN route classes", () => {
  it("every registry route is classified", () => {
    const missing = M1_ROUTES.filter((r) => lanClassOf(r.method, r.pattern) === "unclassified").map((r) => `${r.method} ${r.pattern}`);
    expect(missing).toEqual([]);
  });
  it("no route is in two classes and no entry is stale", () => {
    const keys = new Set(M1_ROUTES.map((r) => `${r.method} ${r.pattern}`));
    for (const k of [...LAN_SECRET, ...LAN_POWER, ...LAN_OK]) expect(keys.has(k), k).toBe(true);
    for (const k of LAN_SECRET) { expect(LAN_POWER.has(k), k).toBe(false); expect(LAN_OK.has(k), k).toBe(false); }
    for (const k of LAN_POWER) expect(LAN_OK.has(k), k).toBe(false);
  });
  it("sign-in and secret-handling routes", () => {
    expect(lanClassOf("POST", "/api/2fa/verify")).toBe("ok");
    expect(lanClassOf("POST", "/api/2fa/enroll")).toBe("secret");
    expect(lanClassOf("PUT", "/api/agents/:id/sudo")).toBe("power");
  });
  it("taking control of the browser is secret (the owner types site passwords there); viewing stays ok", () => {
    expect(lanClassOf("POST", "/api/agents/:id/browser/take")).toBe("secret");
    expect(lanClassOf("POST", "/api/agents/:id/browser/type")).toBe("secret");
    expect(lanClassOf("GET", "/api/agents/:id/browser")).toBe("ok");
    expect(lanClassOf("GET", "/api/agents/:id/browser/screenshot")).toBe("ok");
    expect(lanClassOf("GET", "/api/agents/:id/browser/live")).toBe("ok");
  });
  it("D131 export and import: passphrase and bundle bytes are secret, apply is power, reads and deletes are ok", () => {
    for (const [m, r] of [["POST", "/api/exports"], ["GET", "/api/exports/:id/file"], ["POST", "/api/imports"], ["POST", "/api/imports/:id/preview"]] as const)
      expect(lanClassOf(m, r), `${m} ${r}`).toBe("secret");
    expect(lanClassOf("POST", "/api/imports/:id/apply")).toBe("power");
    for (const [m, r] of [["GET", "/api/exports"], ["GET", "/api/exports/:id"], ["DELETE", "/api/exports/:id"], ["DELETE", "/api/imports/:id"]] as const)
      expect(lanClassOf(m, r), `${m} ${r}`).toBe("ok");
  });
  it("#1633 roles: reading the role table is ok, changing a role's keys is owner power [automapal-orcie-be-4]", () => {
    expect(lanClassOf("GET", "/api/roles")).toBe("ok");
    expect(lanClassOf("PUT", "/api/roles/:role")).toBe("power");
    expect(lanRefusal("PUT", "/api/roles/:role", { role: "owner" })).toEqual({ status: 403, code: "lan_owner_power" });
    // #1672 slice 4 [automapal-orcie-be-3]: creating, deleting and defaulting roles are power; reading the default is ok.
    for (const k of [["POST", "/api/roles"], ["DELETE", "/api/roles/:role"], ["PUT", "/api/settings/default-role"]] as const) expect(lanClassOf(k[0], k[1]), k.join(" ")).toBe("power");
    expect(lanClassOf("GET", "/api/settings/default-role")).toBe("ok");
  });
  it("byo §9.5 room policy: PATCH /api/rooms/:id (note, title, policy) is owner power over the LAN [automapal-orcie-be-4]", () => {
    expect(lanClassOf("PATCH", "/api/rooms/:id")).toBe("power");
  });
  it("byo-agents §9.7 claims are external-listener routes, not /api: no LAN class, so the LAN refuses them closed [automapal-orcie-be-4]", () => {
    // GET /x/v1/claims/:id and GET /x/v1/claims?taskId= live on the external listener (its own token, no session, no LAN policy).
    expect(M1_ROUTES.filter((r) => r.pattern.startsWith("/x/v1"))).toEqual([]);
    for (const p of ["/x/v1/claims/:id", "/x/v1/claims"]) {
      expect(lanClassOf("GET", p), p).toBe("unclassified");
      expect(lanRefusal("GET", p, { role: "owner" }), p).toEqual({ status: 403, code: "needs_encrypted_connection" });
    }
  });
  it("refusals", () => {
    expect(lanRefusal("POST", "/api/2fa/enroll", { role: "owner" })).toEqual({ status: 403, code: "needs_encrypted_connection" });
    expect(lanRefusal("PUT", "/api/agents/:id/sudo", { role: "owner" })).toEqual({ status: 403, code: "lan_owner_power" });
    expect(lanRefusal("GET", "/api/nope", { role: "owner" })?.code).toBe("needs_encrypted_connection");
    expect(lanRefusal("POST", "/api/2fa/verify", { role: "member" })?.code).toBe("lan_owner_only");
    expect(lanRefusal("POST", "/api/2fa/verify", undefined)).toBeUndefined();
    expect(lanRefusal("POST", "/api/2fa/verify", { role: "owner" })).toBeUndefined();
  });
});
