// #1633, D1632 §5 slice 6 [automapal-orcie-fe-3]: the fixed permission keys, one per menu or settings area, and the role → keys
// table's defaults. Web and server share this list. `owner` holds every key and can't be edited. The owner may remove keys
// from `member` or `viewer` (Settings → People → Roles) and add back only keys up to that role's defaults (the ceiling).
// `settings.*` keys are owner-only and never offered to another role. Hiding a menu is for comfort only: the API's
// `RoutePolicy.perm` check is the rule. Plugins have no call that reads or writes this table.

export const PERMISSION_KEYS = [
  "rooms.read",
  "rooms.post",
  "agents.view",
  "agents.manage",
  "people.view",
  "people.manage",
  "vault.use",
  "settings.signin",
  "settings.plugins",
  "settings.billing",
  "audit.view",
] as const;

export type PermissionKey = (typeof PERMISSION_KEYS)[number];

/** The roles whose keys the owner may narrow. `owner` is never edited. */
export const EDITABLE_ROLES = ["member", "viewer"] as const;
export type EditableRole = (typeof EDITABLE_ROLES)[number];

/** Keys only an owner ever holds (v1): never grantable to another role. */
export const OWNER_ONLY_PERMS: readonly PermissionKey[] = PERMISSION_KEYS.filter((k) => k.startsWith("settings."));

/**
 * The defaults, equal to what each role's access allows today, so nothing changes on upgrade. They are also the ceiling:
 * a role's keys are always a subset of these. A member may read and post in granted rooms, see their agents and manage the
 * ones they manage (D125). A viewer may read and see.
 */
export const ROLE_PERMISSION_DEFAULTS: Readonly<Record<EditableRole, readonly PermissionKey[]>> = {
  member: ["rooms.read", "rooms.post", "agents.view", "agents.manage"],
  viewer: ["rooms.read", "agents.view"],
};

export function isPermissionKey(k: unknown): k is PermissionKey {
  return typeof k === "string" && (PERMISSION_KEYS as readonly string[]).includes(k);
}

export function isEditableRole(r: unknown): r is EditableRole {
  return typeof r === "string" && (EDITABLE_ROLES as readonly string[]).includes(r);
}

/** The keys the owner may give a role: its ceiling without owner-only keys, in PERMISSION_KEYS order. */
export function grantablePerms(role: EditableRole): readonly PermissionKey[] {
  const ceiling = ROLE_PERMISSION_DEFAULTS[role];
  return PERMISSION_KEYS.filter((k) => ceiling.includes(k) && !OWNER_ONLY_PERMS.includes(k));
}

/** Keeps only known keys a role may hold, once each, in PERMISSION_KEYS order. Never widens past the ceiling. */
export function clampPerms(role: EditableRole, keys: readonly unknown[]): PermissionKey[] {
  const ok = grantablePerms(role);
  return PERMISSION_KEYS.filter((k) => ok.includes(k) && keys.includes(k));
}

/** A session's `perms` as sent, or undefined when it isn't a list (an older server): unknown keys are dropped. */
export function parsePerms(v: unknown): PermissionKey[] | undefined {
  return Array.isArray(v) ? PERMISSION_KEYS.filter((k) => v.includes(k)) : undefined;
}

/** Whether a session may see an area. No `perms` (an older server) means today's view: everything the role already reaches. */
export function permitted(perms: readonly PermissionKey[] | undefined, key: PermissionKey): boolean {
  return perms === undefined || perms.includes(key);
}

/** GET /api/roles (owner, full): each editable role's keys. PUT /api/roles/:role takes `RolePermsSave` and answers this body. */
export interface RolePermsBody {
  readonly roles: Readonly<Record<EditableRole, readonly PermissionKey[]>>;
}
export interface RolePermsSave {
  readonly perms: readonly PermissionKey[];
}
