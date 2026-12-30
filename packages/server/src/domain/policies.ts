// #1672 slice 2 [automapal-orcie-be-3] (docs/design/d1672-policies.md §5-§7): the policy evaluator, pure.
// evaluate(rows, subject, perm, target): ceilings, then identity, then deny wins over allow, else default deny; then canSend.
// The built-in role defaults live here, in code (§7), so the store holds only what the owner wrote (and the migration's denies).
import {
  OWNER_ONLY_VERBS, isPermission, parseResource, parsePrincipal, resourceFits,
  type EditableRole, type Permission, type Resource,
} from "@orcie/contract";

/** One stored policy row (§7 `policies`), as read. Rows that do not parse are ignored, never trusted. */
export interface PolicyRow {
  readonly id?: string;
  readonly principalKind: string;
  readonly principalId: string;
  readonly effect: string;
  readonly perm: string;
  readonly resource: string;
}

/** Who is asking, resolved fresh per request by the caller (grants and D125 managers). */
export interface Subject {
  readonly id: string;
  readonly role: string;
  readonly approved: boolean;
  readonly canPost: boolean;
  readonly grantedRooms: readonly string[];
  readonly grantedAgents: readonly string[];
  readonly managedAgents: readonly string[];
}

/** What the check is about. `dm` marks a direct conversation: §5 ceiling 1, no policy reaches it. */
export interface Target {
  readonly kind: "room" | "agent" | "workspace";
  readonly id: string;
  readonly dm?: boolean;
}

/**
 * §7 built-in defaults, matching today's access. #1672 slice 1 review (lead): no `room.manage room:granted` for member; the
 * one member route under room.manage (POST /api/rooms/:id/agents) keeps reaching a granted room through the room grant itself.
 * `agent.view agent:granted` is list-only (the org chart); the per-agent owner routes stay `agent:managed`.
 */
export const BUILTIN_DEFAULTS: Readonly<Record<EditableRole, ReadonlyArray<{ readonly perm: Permission; readonly resource: Resource }>>> = {
  member: [
    { perm: "room.read", resource: "room:granted" }, { perm: "room.post", resource: "room:granted" },
    { perm: "agent.view", resource: "agent:managed" }, { perm: "agent.view", resource: "agent:granted" },
    { perm: "agent.configure", resource: "agent:managed" }, { perm: "agent.run", resource: "agent:managed" },
  ],
  viewer: [
    { perm: "room.read", resource: "room:granted" },
    { perm: "agent.view", resource: "agent:managed" }, { perm: "agent.view", resource: "agent:granted" },
  ],
};

/** §6 step 4: what canSend off refuses even with an allow. */
export const SEND_VERBS: readonly Permission[] = ["room.post", "agent.run", "agent.configure"];

export type Refusal = "ceiling" | "identity" | "deny" | "no_allow" | "cannot_send";
/**
 * `ok`: allowed. `reach`: whether a refusal should be told (403) rather than hidden (404): a built-in default covers the
 * target, or the subject holds an explicit allow for this permission somewhere. Denies only narrow; they never widen reach.
 */
export type Verdict = { readonly ok: true; readonly reach: true } | { readonly ok: false; readonly reason: Refusal; readonly reach: boolean };

const fits = (s: Subject, resource: string, t: Target): boolean => {
  const r = parseResource(resource);
  if (!r) return false;
  if (r.kind === "all") return true;
  if (r.kind !== t.kind) return false;
  if ("id" in r) return r.id === t.id;
  if (r.kind === "room") return s.grantedRooms.includes(t.id);
  return (r.scope === "managed" ? s.managedAgents : s.grantedAgents).includes(t.id);
};

/** A row the evaluator reads: well formed, inside the §5 ceilings, never about the owner role (owners are fixed). */
const usable = (row: PolicyRow): row is PolicyRow & { perm: Permission } => {
  if (row.effect !== "allow" && row.effect !== "deny") return false;
  if (!isPermission(row.perm) || OWNER_ONLY_VERBS.includes(row.perm) || !resourceFits(row.perm, row.resource)) return false;
  const p = parsePrincipal(`${row.principalKind}:${row.principalId}`);
  return !!p && p.kind !== "group" && !(p.kind === "role" && p.id === "owner");
};

const names = (s: Subject, row: PolicyRow): boolean =>
  (row.principalKind === "person" && row.principalId === s.id) || (row.principalKind === "role" && row.principalId === s.role);

/** The rows that apply to this subject and permission (any resource). */
export const applicable = (rows: readonly PolicyRow[], s: Subject, perm: Permission): PolicyRow[] =>
  rows.filter((r) => r.perm === perm && usable(r) && names(s, r));

const defaultAllows = (s: Subject, perm: Permission, t: Target): boolean =>
  (s.role === "member" || s.role === "viewer") && BUILTIN_DEFAULTS[s.role].some((d) => d.perm === perm && fits(s, d.resource, t));

export function evaluate(rows: readonly PolicyRow[], s: Subject, perm: Permission, t: Target): Verdict {
  if (s.role === "owner") return { ok: true, reach: true }; // §5 ceiling 5: owners are fixed (ownerScope is the caller's, §6 step 5)
  if (OWNER_ONLY_VERBS.includes(perm) || t.dm) return { ok: false, reason: "ceiling", reach: false };
  if (!s.approved) return { ok: false, reason: "identity", reach: false };
  const mine = applicable(rows, s, perm);
  const explicitAllow = mine.some((r) => r.effect === "allow");
  const dflt = defaultAllows(s, perm, t);
  const reach = dflt || explicitAllow;
  if (mine.some((r) => r.effect === "deny" && fits(s, r.resource, t))) return { ok: false, reason: "deny", reach };
  if (!dflt && !mine.some((r) => r.effect === "allow" && fits(s, r.resource, t))) return { ok: false, reason: "no_allow", reach };
  if (SEND_VERBS.includes(perm) && !s.canPost) return { ok: false, reason: "cannot_send", reach };
  return { ok: true, reach: true };
}

/** Whether an explicit deny covers the target (used where the default allow comes from a grant check, not a policy). */
export const denied = (rows: readonly PolicyRow[], s: Subject, perm: Permission, t: Target): boolean =>
  s.role !== "owner" && applicable(rows, s, perm).some((r) => r.effect === "deny" && fits(s, r.resource, t));

/** Whether an explicit allow covers the target. */
export const explicitlyAllowed = (rows: readonly PolicyRow[], s: Subject, perm: Permission, t: Target): boolean =>
  s.role !== "owner" && !t.dm && !OWNER_ONLY_VERBS.includes(perm) && applicable(rows, s, perm).some((r) => r.effect === "allow" && fits(s, r.resource, t));
