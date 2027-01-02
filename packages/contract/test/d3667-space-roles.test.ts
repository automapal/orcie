// D3667 slice 1 (Q192): the space-role / room-role / room-invite contract. Author: [automapal-orcie-fe]
import { describe, expect, it } from "vitest";
import {
  BUILTIN_ROLES,
  PERMISSION_KEYS,
  ROOM_INVITE_STATUSES,
  ROOM_ROLES,
  SPACE_ROLE_ERRORS,
  SPACE_ROLE_PERMS,
  SPACE_ROLES,
  isRoomRole,
  isSpaceRole,
  parseRoomInviteCreate,
  parseRoomInviteDecision,
  parseRoomRoleUpdate,
  parseSpaceRoleUpdate,
} from "../src/index.js";

describe("D3667 slice 1: space and room roles", () => {
  it("space roles are owner and member only; viewer and custom names are not space roles", () => {
    expect(SPACE_ROLES).toEqual(["owner", "member"]);
    expect(BUILTIN_ROLES).toEqual(["owner", "member"]);
    expect(isSpaceRole("owner")).toBe(true);
    expect(isSpaceRole("member")).toBe(true);
    for (const v of ["viewer", "ops", "", null, 1]) expect(isSpaceRole(v)).toBe(false);
  });

  it("owner holds every permission key; a member only reads and posts in rooms and views agents", () => {
    expect([...SPACE_ROLE_PERMS.owner]).toEqual([...PERMISSION_KEYS]);
    expect([...SPACE_ROLE_PERMS.member].sort()).toEqual(["agents.view", "rooms.post", "rooms.read"]);
    for (const k of SPACE_ROLE_PERMS.member) expect(PERMISSION_KEYS).toContain(k);
  });

  it("room roles are room-owner and member; invites wait, then are approved, declined or cancelled", () => {
    expect(ROOM_ROLES).toEqual(["room-owner", "member"]);
    expect(isRoomRole("room-owner")).toBe(true);
    expect(isRoomRole("owner")).toBe(false);
    expect(ROOM_INVITE_STATUSES).toEqual(["waiting", "approved", "declined", "cancelled"]);
    expect(new Set(Object.values(SPACE_ROLE_ERRORS)).size).toBe(Object.keys(SPACE_ROLE_ERRORS).length);
  });

  it("parseRoomInviteCreate takes exactly kind and id", () => {
    expect(parseRoomInviteCreate({ kind: "person", id: "p-1" })).toEqual({ ok: true, value: { kind: "person", id: "p-1" } });
    expect(parseRoomInviteCreate({ kind: "agent", id: "a_2" })).toMatchObject({ ok: true });
    for (const b of [null, [], "x", {}, { kind: "person" }, { kind: "group", id: "g" }, { kind: "person", id: "bad id" },
      { kind: "person", id: "x".repeat(65) }, { kind: "person", id: "p", extra: 1 }]) {
      expect(parseRoomInviteCreate(b)).toMatchObject({ ok: false, error: "bad_request" });
    }
  });

  it("parseRoomInviteDecision takes approve or decline only", () => {
    expect(parseRoomInviteDecision({ decision: "approve" })).toEqual({ ok: true, value: { decision: "approve" } });
    expect(parseRoomInviteDecision({ decision: "decline" })).toMatchObject({ ok: true });
    for (const b of [{}, { decision: "cancel" }, { decision: "approve", why: "x" }]) expect(parseRoomInviteDecision(b)).toMatchObject({ ok: false });
  });

  it("parseRoomRoleUpdate and parseSpaceRoleUpdate refuse viewer, custom roles and extra keys", () => {
    expect(parseRoomRoleUpdate({ role: "room-owner" })).toEqual({ ok: true, value: { role: "room-owner" } });
    expect(parseRoomRoleUpdate({ role: "owner" })).toMatchObject({ ok: false });
    expect(parseSpaceRoleUpdate({ role: "owner" })).toEqual({ ok: true, value: { role: "owner" } });
    expect(parseSpaceRoleUpdate({ role: "member" })).toMatchObject({ ok: true });
    for (const b of [{ role: "viewer" }, { role: "ops" }, { role: "member", canSend: true }, {}]) {
      expect(parseSpaceRoleUpdate(b)).toMatchObject({ ok: false, error: "bad_request" });
    }
  });
});
