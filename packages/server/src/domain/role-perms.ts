// #1633 [automapal-orcie-be-4] (d1632-signin-plugins.md §5): roles → permission keys.
// `owner` holds every key and is fixed. `member` and `viewer` start at defaults equal to what their access allowed before keys
// existed, and that default is also the ceiling: the owner may remove keys and add back only keys from it. A key only narrows.
import { PERMISSION_KEYS, isPermissionKey, type EditableRole, type PermissionKey, type RolePerms } from "@orcie/contract";

/**
 * D3667 slice 1 (Q192) [automapal-orcie-fe]: the contract has no viewer any more; a viewer is a server-side legacy role until
 * slice 2 (Q193) moves viewers to member (d3667 §5). It keeps its old keys here and is never sent: list() shows member only.
 */
export type LegacyRole = EditableRole | "viewer";

export const ROLE_DEFAULTS: Readonly<Record<LegacyRole, readonly PermissionKey[]>> = {
  member: ["rooms.read", "rooms.post", "agents.view", "agents.manage"],
  viewer: ["rooms.read", "agents.view"],
};

export const isEditableRole = (r: unknown): r is LegacyRole => r === "member" || r === "viewer";

/**
 * What the store keeps: only the keys the owner turned off for a role (D1632 §5a). Nothing stored means the defaults, and a key
 * added to a role's defaults in a later release is on without a migration. Unknown stored keys are ignored.
 */
export interface RolePermsStore {
  off(role: LegacyRole): readonly string[];
  setOff(role: LegacyRole, off: readonly PermissionKey[], at: Date): void;
}

export function rolePerms(store: RolePermsStore) {
  const current = (role: LegacyRole): PermissionKey[] => { const off = store.off(role); return ROLE_DEFAULTS[role].filter((k) => !off.includes(k)); };
  return {
    current,
    /** The keys a person of `role` holds now: every key for owner, none for an unknown role. */
    of: (role: string): PermissionKey[] => (role === "owner" ? [...PERMISSION_KEYS] : isEditableRole(role) ? current(role) : []),
    /**
     * Refused only when the owner removed the key from this role: a key outside the role's ceiling is left to the access
     * checks as before (a viewer's write stays `cannot_send`, an unreachable route 404), so nothing changes on upgrade.
     */
    removed: (role: string, perm: PermissionKey): boolean => isEditableRole(role) && ROLE_DEFAULTS[role].includes(perm) && !current(role).includes(perm),
    list: (): RolePerms[] => [
      { role: "owner", perms: [...PERMISSION_KEYS], ceiling: [...PERMISSION_KEYS], fixed: true },
      ...(["member"] as const).map((r) => ({ role: r, perms: current(r), ceiling: [...ROLE_DEFAULTS[r]], fixed: false })),
    ],
    /** Validates and stores a full new key set. */
    update: (role: string, perms: unknown, at: Date): { ok: true; before: PermissionKey[]; after: PermissionKey[] } | { ok: false; code: "fixed_role" | "bad_request" | "outside_ceiling"; perm?: string } => {
      if (!isEditableRole(role)) return { ok: false, code: "fixed_role" };
      if (!Array.isArray(perms) || perms.length > PERMISSION_KEYS.length * 2 || !perms.every(isPermissionKey)) return { ok: false, code: "bad_request" };
      const out = perms.find((k) => !ROLE_DEFAULTS[role].includes(k));
      if (out) return { ok: false, code: "outside_ceiling", perm: out };
      const before = current(role), after = ROLE_DEFAULTS[role].filter((k) => perms.includes(k));
      store.setOff(role, ROLE_DEFAULTS[role].filter((k) => !after.includes(k)), at);
      return { ok: true, before, after };
    },
  };
}
