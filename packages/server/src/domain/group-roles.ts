// #1632 slice 4 (d1632 §3) [automapal-orcie-be-4]: what a sign-in's groups do to a person's role.
// The map gives member, viewer or a custom role. An owner is never changed; a role set by hand is left alone until the owner clears it.
// #1672 slice 4 [automapal-orcie-be-3] (d1672 §2): a mapped role is a role name: member, viewer or a custom role's name. A custom
// role ranks as its base (viewer < member); one that no longer exists (`baseOf` gives undefined) maps nothing.
export type MappedRole = string;
export type RoleBase = "member" | "viewer";
export type GroupRole = { readonly group: string; readonly role: MappedRole };
export type GroupRoleDecision = { kind: "skip" } | { kind: "suggest"; role: MappedRole | null } | { kind: "set"; from: MappedRole; to: MappedRole };
/** A mapped role name: the d1672 §8 role grammar, never owner. Whether a custom one exists is the caller's check. */
export const MAPPED_ROLE = /^[a-z][a-z0-9-]{1,30}$/;
/** The built-in bases only, for callers that know no custom roles. */
export const builtinBase = (name: string): RoleBase | undefined => (name === "member" || name === "viewer" ? name : undefined);

export const GROUPS_MAX = 50;
export const GROUP_MAX_LEN = 128;
export const GROUP_MAP_MAX = 200;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
/** A group name core keeps: plain text of 1-128 characters, no control characters (as the plugin route checks one). */
export const isGroupName = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= GROUP_MAX_LEN && !CONTROL.test(v);

/** A PUT body's map: exactly {groups: [{group, role}]}, at most 200 entries, each group once; undefined when it is not one. */
export function parseGroupMap(b: unknown): GroupRole[] | undefined {
  if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).join() !== "groups") return undefined;
  const g = (b as Record<string, unknown>)["groups"];
  if (!Array.isArray(g) || g.length > GROUP_MAP_MAX) return undefined;
  const out: GroupRole[] = [], seen = new Set<string>();
  for (const e of g) {
    if (!e || typeof e !== "object" || Array.isArray(e) || Object.keys(e).sort().join() !== "group,role") return undefined;
    const { group, role } = e as Record<string, unknown>;
    if (!isGroupName(group) || typeof role !== "string" || role === "owner" || !MAPPED_ROLE.test(role) || seen.has(group)) return undefined;
    seen.add(group); out.push({ group, role });
  }
  return out;
}

const RANK: Record<RoleBase, number> = { viewer: 1, member: 2 };

/** The highest role the map gives these groups (by base; at a tie the first in the map, which the store keeps sorted by group), or null when none of them is mapped. */
export function highestMapped(groups: readonly string[], map: readonly GroupRole[], baseOf: (name: string) => RoleBase | undefined = builtinBase): MappedRole | null {
  const have = new Set(groups);
  let best: MappedRole | null = null, bestRank = 0;
  for (const m of map) {
    const b = have.has(m.group) ? baseOf(m.role) : undefined;
    if (b !== undefined && RANK[b] > bestRank) { best = m.role; bestRank = RANK[b]; }
  }
  return best;
}

export function groupRoleDecision(
  person: { readonly role: "owner" | "member" | "viewer"; readonly customRole?: string; readonly state: string; readonly roleByHand?: boolean; readonly admitRole?: MappedRole },
  groups: readonly string[],
  map: readonly GroupRole[],
  baseOf: (name: string) => RoleBase | undefined = builtinBase,
): GroupRoleDecision {
  if (person.role === "owner") return { kind: "skip" };
  const best = highestMapped(groups, map, baseOf);
  // Before the empty-map check: an emptied map clears a pending person's old suggestion (lead #7405), so an approve with no role
  // doesn't take a role the map no longer gives. [automapal-orcie-be-4]
  if (person.state === "pending") return { kind: "suggest", role: best };
  if (map.length === 0 || person.state !== "approved" || person.roleByHand) return { kind: "skip" };
  // #1672 slice 4: an admit role that was a since-deleted custom role isn't given back
  const to = best ?? (person.admitRole !== undefined && baseOf(person.admitRole) !== undefined ? person.admitRole : undefined);
  const now = person.customRole ?? person.role;
  return to !== undefined && to !== now ? { kind: "set", from: now, to } : { kind: "skip" };
}
