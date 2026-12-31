// #1672 slice 5 web part 2 (d1672 §8, §9) [automapal-orcie-fe-2]: the answers of GET /api/policies, /api/access and
// /api/access/me, read defensively (an unknown verb, principal or effect is dropped, never shown), and the grid the
// "Who can do what here" table draws from them. Pure, so the tests read it without a page.
import { GRANT_NEEDS, IMPLICIT_ONLY_VERBS, OWNER_ONLY_VERBS, PERMISSION_VERBS, PERMISSIONS, isPermission, parsePrincipal } from "./contract";
import type { AccessRow, Permission, Policy, PolicyEffect } from "./contract";

export type AccessKind = "agent" | "room";
export type AccessVia = AccessRow["via"];
const VIAS: readonly AccessVia[] = ["owner", "role", "person", "group", "scope", "room", "workspace", "sharer"];

/** The verbs a "who can do what here" table shows for this kind: what a policy may name there (no owner-only, no implicit). */
export function tableVerbs(kind: AccessKind): readonly Permission[] {
  return PERMISSION_VERBS.filter((v) => PERMISSIONS[v].resourceKinds.includes(kind) && !OWNER_ONLY_VERBS.includes(v) && !IMPLICIT_ONLY_VERBS.includes(v));
}

/** `agent:<id>` or `room:<id>`, or undefined for an id the server would refuse. */
export function accessResource(kind: AccessKind, id: string): `agent:${string}` | `room:${string}` | undefined {
  const r = `${kind}:${id}` as const;
  return /^[A-Za-z0-9_-]{1,64}$/.test(id) ? r : undefined;
}

const isEffect = (v: unknown): v is PolicyEffect => v === "allow" || v === "deny";
const str = (v: unknown, max = 200): v is string => typeof v === "string" && v.length > 0 && v.length <= max;

/** GET /api/access/me: the verbs held here. A list with no valid verb is an empty list; not a list is undefined. */
export function parseAccessMe(body: unknown): readonly Permission[] | undefined {
  const list = (body as { perms?: unknown } | null)?.perms;
  if (!Array.isArray(list)) return undefined;
  return [...new Set(list.filter(isPermission))];
}

/** GET /api/access: rows with a known verb, effect, via and principal; anything else is dropped. */
export function parseAccessRows(body: unknown): readonly AccessRow[] {
  const list = (body as { rows?: unknown } | null)?.rows;
  if (!Array.isArray(list)) return [];
  const out: AccessRow[] = [];
  for (const r of list.slice(0, 5000) as Array<Record<string, unknown> | null>) {
    if (!r || typeof r !== "object") continue;
    const { principal, name, perm, effect, via, policyId } = r;
    if (!isPermission(perm) || !isEffect(effect) || !VIAS.includes(via as AccessVia) || typeof principal !== "string" || !parsePrincipal(principal)) continue;
    out.push({ principal: principal as AccessRow["principal"], name: str(name) ? name : principal, perm, effect, via: via as AccessVia, ...(str(policyId, 64) ? { policyId } : {}) });
  }
  return out;
}

/** One cell: allow or deny and why; none is no row (the person cannot). A deny wins over an allow on the same cell. */
export interface AccessCell { readonly effect: PolicyEffect; readonly via: AccessVia; readonly policyId?: string }
export interface AccessLine { readonly principal: string; readonly name: string; readonly cells: Readonly<Partial<Record<Permission, AccessCell>>> }

/** The table: the owner first, then people by name; each verb's cell, or none. Rows for verbs not in `verbs` are dropped. */
export function accessGrid(rows: readonly AccessRow[], verbs: readonly Permission[]): readonly AccessLine[] {
  const by = new Map<string, { name: string; cells: Partial<Record<Permission, AccessCell>> }>();
  for (const r of rows) {
    if (!verbs.includes(r.perm)) continue;
    const line = by.get(r.principal) ?? { name: r.name, cells: {} };
    const was = line.cells[r.perm];
    if (!was || (was.effect === "allow" && r.effect === "deny")) line.cells[r.perm] = { effect: r.effect, via: r.via, ...(r.policyId ? { policyId: r.policyId } : {}) };
    by.set(r.principal, line);
  }
  const lines = [...by.entries()].map(([principal, l]) => ({ principal, name: l.name, cells: l.cells }));
  const owner = (p: string) => (p === "role:owner" ? 0 : 1);
  return lines.sort((a, b) => owner(a.principal) - owner(b.principal) || a.name.localeCompare(b.name));
}

/** d1659 §3: a talk allow does nothing without view, execute without talk. The verb a cell still needs, or undefined. */
export function missingNeed(cells: AccessLine["cells"], perm: Permission): Permission | undefined {
  const need = GRANT_NEEDS[perm];
  return need && cells[perm]?.effect === "allow" && cells[need]?.effect !== "allow" ? need : undefined;
}

/** What Person → Access lists: this person's own rows, then their role's rows (greyed, "from role"). */
export interface PersonAccessRow { readonly policy: Policy; readonly fromRole?: string }
export function personAccessRows(own: readonly Policy[], role: readonly Policy[], roleName: string): readonly PersonAccessRow[] {
  const order = (p: Policy) => `${p.resource === "*" ? "0" : "1"}${p.resource}\u0000${PERMISSION_VERBS.indexOf(p.perm).toString().padStart(2, "0")}`;
  const sort = (l: readonly Policy[]) => [...l].sort((a, b) => order(a).localeCompare(order(b)));
  return [...sort(own).map((policy) => ({ policy })), ...sort(role).map((policy) => ({ policy, fromRole: roleName }))];
}

/** The verbs an owner may write for a person on this kind of resource (POST /api/policies takes no other). */
export function writableVerbs(kind: AccessKind | "any"): readonly Permission[] {
  return kind === "any" ? (["agent", "room"] as const).flatMap((k) => tableVerbs(k)) : tableVerbs(kind);
}
