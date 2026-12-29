// D1632 §5 (#1633): permission keys, one per menu or settings area. Web and server share this list.
// A role holds a set of keys. `owner` holds every key and cannot be edited. `member` and `viewer` start at defaults equal
// to what their access levels allowed before keys existed; the owner may remove keys and add back only keys from the
// role's ceiling (its defaults). Keys in OWNER_ONLY_PERMISSIONS are never grantable to a non-owner in v1.
// Plugins have no call that reads or writes roles or keys.

export const PERMISSION_KEYS = [
  "rooms.read",
  "rooms.post",
  "agents.view",
  "agents.manage",
  "people.view",
  "people.manage",
  // D1660 §5 [automapal-orcie-be-4]: force sign-out (POST /api/people/:id/signout). Owner-only in v1 (open choice 3).
  "people.signout",
  "vault.use",
  "settings.signin",
  "settings.plugins",
  "settings.billing",
  "audit.view",
] as const;

export type PermissionKey = (typeof PERMISSION_KEYS)[number];

/** Never held by a member or viewer: owner-only areas (Settings, people, vault, audit). */
export const OWNER_ONLY_PERMISSIONS: readonly PermissionKey[] = [
  "people.view",
  "people.manage",
  "people.signout",
  "vault.use",
  "settings.signin",
  "settings.plugins",
  "settings.billing",
  "audit.view",
];

/** Roles the owner may edit. `owner` is fixed. */
export type EditableRole = "member" | "viewer";
export const EDITABLE_ROLES: readonly EditableRole[] = ["member", "viewer"];

export function isPermissionKey(v: unknown): v is PermissionKey {
  return typeof v === "string" && (PERMISSION_KEYS as readonly string[]).includes(v);
}

/** 403 body when the route's key is not held by the session's role. */
export interface ForbiddenPerm {
  readonly error: "forbidden_perm";
  readonly code: "forbidden_perm";
  readonly perm: PermissionKey;
}

/** One role in GET /api/roles (owner only). `perms` is what the role holds now; `ceiling` is what may be added back. */
export interface RolePerms {
  readonly role: "owner" | EditableRole;
  readonly perms: readonly PermissionKey[];
  readonly ceiling: readonly PermissionKey[];
  /** true for owner: it holds every key and cannot be edited. */
  readonly fixed: boolean;
}

/** GET /api/roles. */
export interface RolesBody {
  readonly roles: readonly RolePerms[];
}

/** PUT /api/roles/:role body: the full new key set. Keys outside the ceiling answer 400 `outside_ceiling`. */
export interface RolePermsUpdate {
  readonly perms: readonly PermissionKey[];
}
