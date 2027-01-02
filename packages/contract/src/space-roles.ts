// D3667 slice 1 (Q192) [automapal-orcie-fe] (docs/design/d3667-workspace-permissions.md §2, §4, §7): Slack-style roles,
// contract only. Two space roles (owner, member), two room roles (room owner, room member), and room invites that wait for
// a room owner. Slice 2 (Q193, server) serves the routes named below and registers them in routes.ts; until then no route
// here is live. Agents have no space role (§2 "What happens for agents") but can hold a room role.

import { PERMISSION_KEYS, type PermissionKey } from "./permissions.js";

/** §2: the only space roles. The first owner is an owner like any other, except they cannot be removed or demoted (§7 D). */
export const SPACE_ROLES = ["owner", "member"] as const;
export type SpaceRole = (typeof SPACE_ROLES)[number];

export function isSpaceRole(v: unknown): v is SpaceRole {
  return typeof v === "string" && (SPACE_ROLES as readonly string[]).includes(v);
}

/**
 * §2, §5: each space role's permission keys are fixed in code; nobody edits them. A member sees every agent and the org
 * chart, DMs any agent, creates rooms and takes part in the rooms they are in. Everything else is owner-only.
 */
export const SPACE_ROLE_PERMS: { readonly [R in SpaceRole]: readonly PermissionKey[] } = {
  owner: PERMISSION_KEYS,
  member: ["rooms.read", "rooms.post", "agents.view"],
};

/** §2: the only room roles. Space owners act as room owners in every room, even ones they are not in. */
export const ROOM_ROLES = ["room-owner", "member"] as const;
export type RoomRole = (typeof ROOM_ROLES)[number];

export function isRoomRole(v: unknown): v is RoomRole {
  return typeof v === "string" && (ROOM_ROLES as readonly string[]).includes(v);
}

/** A person or an agent, as a room sees them. */
export type RoomPartyKind = "person" | "agent";
export interface RoomParty {
  readonly kind: RoomPartyKind;
  readonly id: string;
  readonly name: string;
}

/** One row of Room settings → Members (§4). */
export interface RoomMember extends RoomParty {
  readonly role: RoomRole;
}

/**
 * §1 item 6: a room member's invite waits until a room owner approves or declines it. An invite made by a room owner (or a
 * space owner) is approved at once. `cancelled`: the inviter was removed from the space while it waited (§3).
 */
export const ROOM_INVITE_STATUSES = ["waiting", "approved", "declined", "cancelled"] as const;
export type RoomInviteStatus = (typeof ROOM_INVITE_STATUSES)[number];

export interface RoomInvite {
  readonly id: string;
  readonly roomId: string;
  /** Who would join. */
  readonly invitee: RoomParty;
  readonly invitedBy: RoomParty;
  readonly status: RoomInviteStatus;
  readonly createdAt: string;
  /** Set once the invite is no longer waiting. */
  readonly decidedBy?: RoomParty;
  readonly decidedAt?: string;
}

/**
 * `GET /api/rooms/:id/members` (room members and space owners): the members with their room role, and the invites still
 * waiting. `canManage` is true for a room owner or a space owner: they see Add, Remove, Make room owner, Approve and Decline.
 */
export interface RoomMembersBody {
  readonly members: readonly RoomMember[];
  readonly waiting: readonly RoomInvite[];
  readonly canManage: boolean;
}

/** `POST /api/rooms/:id/invites` body. 201 {@link RoomInvite}: `waiting` from a room member, `approved` from a room owner. */
export interface RoomInviteCreate {
  readonly kind: RoomPartyKind;
  readonly id: string;
}

/** `POST /api/rooms/:id/invites/:inviteId/decision` body (room owner). 200 {@link RoomInvite}. */
export interface RoomInviteDecision {
  readonly decision: "approve" | "decline";
}

/** `PUT /api/rooms/:id/members/:kind/:memberId/role` body (room owner): Make room owner, or back to member. */
export interface RoomRoleUpdate {
  readonly role: RoomRole;
}

/** `PUT /api/people/:id/role` body (space owner): Make owner / Make member (§4). */
export interface SpaceRoleUpdate {
  readonly role: SpaceRole;
}

/** Error codes of the routes above, besides `bad_request`, `not_found` and `forbidden_perm`. */
export const SPACE_ROLE_ERRORS = {
  /** 403: the caller is neither a room owner of this room nor a space owner. */
  notRoomOwner: "not_room_owner",
  /** 409: the change would leave the room with no room owner. */
  lastRoomOwner: "last_room_owner",
  /** 409: a decision on an invite that is no longer waiting. */
  inviteNotWaiting: "invite_not_waiting",
  /** 409: the invitee is already in the room, or already has a waiting invite to it. */
  alreadyInRoom: "already_in_room",
  /** 409: the first owner cannot be demoted or removed (§7 D). */
  firstOwner: "first_owner",
  /** 409: the change would leave the space with no owner. */
  lastOwner: "last_owner",
} as const;

/** Same id rule as ids.ts. */
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export type BodyParse<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: "bad_request"; readonly reason: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const exactly = (o: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(o).length === keys.length && keys.every((k) => k in o);
const bad = <T>(reason: string): BodyParse<T> => ({ ok: false, error: "bad_request", reason });

/** The closed {@link RoomInviteCreate} body: exactly `kind` and `id`. Whether the id exists (404) is the server's. */
export function parseRoomInviteCreate(body: unknown): BodyParse<RoomInviteCreate> {
  if (!isObj(body) || !exactly(body, ["kind", "id"])) return bad("unknown or missing key");
  if (body.kind !== "person" && body.kind !== "agent") return bad("kind must be person or agent");
  if (typeof body.id !== "string" || !ID.test(body.id)) return bad("bad id");
  return { ok: true, value: { kind: body.kind, id: body.id } };
}

/** The closed {@link RoomInviteDecision} body. */
export function parseRoomInviteDecision(body: unknown): BodyParse<RoomInviteDecision> {
  if (!isObj(body) || !exactly(body, ["decision"])) return bad("unknown or missing key");
  if (body.decision !== "approve" && body.decision !== "decline") return bad("decision must be approve or decline");
  return { ok: true, value: { decision: body.decision } };
}

/** The closed {@link RoomRoleUpdate} body. */
export function parseRoomRoleUpdate(body: unknown): BodyParse<RoomRoleUpdate> {
  if (!isObj(body) || !exactly(body, ["role"])) return bad("unknown or missing key");
  if (!isRoomRole(body.role)) return bad("role must be room-owner or member");
  return { ok: true, value: { role: body.role } };
}

/** The closed {@link SpaceRoleUpdate} body. `viewer` and custom role names are refused. */
export function parseSpaceRoleUpdate(body: unknown): BodyParse<SpaceRoleUpdate> {
  if (!isObj(body) || !exactly(body, ["role"])) return bad("unknown or missing key");
  if (!isSpaceRole(body.role)) return bad("role must be owner or member");
  return { ok: true, value: { role: body.role } };
}
