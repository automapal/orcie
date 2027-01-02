// #1672 slice 2 [automapal-orcie-be-3] (docs/design/d1672-policies.md §5-§7): the policy evaluator, pure.
// evaluate(rows, subject, perm, target): ceilings, then identity, then deny wins over allow, else default deny; then canSend.
// The built-in role defaults live here, in code (§7), so the store holds only what the owner wrote (and the migration's denies).
// #1659 slice 2 [automapal-orcie-be-4] (docs/design/d1659-agent-sharing.md §3, §4): `room` and `workspace` principals,
// the optional check context (a `room:<id>` row and the `agent:in-room` scope match only in that room), talk and execute
// each needing the verb before it (GRANT_NEEDS), and the member talk defaults.
import {
  GRANT_NEEDS, OWNER_ONLY_VERBS, isPermission, parseResource, parsePrincipal, principalInContext, resourceFits,
  type CheckContext, type EditableRole, type Permission, type Resource,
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
  /** The role's name: owner, member, viewer, or a custom role (§2; a person holds one role). */
  readonly role: string;
  /** #1672 slice 4 [automapal-orcie-be-3] (d1672 §2): a custom role's base, whose built-in defaults it starts from. */
  readonly base?: "member" | "viewer";
  readonly approved: boolean;
  readonly canPost: boolean;
  readonly grantedRooms: readonly string[];
  readonly grantedAgents: readonly string[];
  readonly managedAgents: readonly string[];
  /**
   * d1659 §4 `agent:in-room`: the built-in agents that are members of the context room, filled by the caller only for a
   * room the subject reads. Read only when the check's context is a room; absent means none.
   */
  readonly inRoomAgents?: readonly string[];
  /**
   * #1672 criterion 5 [automapal-orcie-be-3] (d1672 §2): the sign-in groups the subject is in, as `<sourceId>:<group>`, filled by
   * the caller from sign-in. A `group` row applies when its id is listed here; absent means none.
   */
  readonly groups?: readonly string[];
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
/** D3667 slice 1 (Q192) [automapal-orcie-fe]: `viewer` is server-side legacy until Q193 (see role-perms.ts LegacyRole). */
export const BUILTIN_DEFAULTS: Readonly<Record<EditableRole | "viewer", ReadonlyArray<{ readonly perm: Permission; readonly resource: Resource }>>> = {
  member: [
    { perm: "room.read", resource: "room:granted" }, { perm: "room.post", resource: "room:granted" },
    { perm: "agent.view", resource: "agent:managed" }, { perm: "agent.view", resource: "agent:granted" },
    { perm: "agent.configure", resource: "agent:managed" }, { perm: "agent.run", resource: "agent:managed" },
    // d1659 §4 items 1 and 2: D116 grants and D125 managers keep talking to their agents; a reader of a room talks to the
    // built-in agents in it. `agent.view agent:in-room` is there because talk needs view (GRANT_NEEDS).
    { perm: "agent.talk", resource: "agent:granted" }, { perm: "agent.talk", resource: "agent:managed" },
    { perm: "agent.view", resource: "agent:in-room" }, { perm: "agent.talk", resource: "agent:in-room" },
  ],
  viewer: [
    { perm: "room.read", resource: "room:granted" },
    { perm: "agent.view", resource: "agent:managed" }, { perm: "agent.view", resource: "agent:granted" },
  ],
};

/** §6 step 4: what canSend off refuses even with an allow. */
export const SEND_VERBS: readonly Permission[] = ["room.post", "agent.run", "agent.configure", "agent.talk", "agent.execute"];

export type Refusal = "ceiling" | "identity" | "deny" | "no_allow" | "cannot_send";
/**
 * `ok`: allowed. `reach`: whether a refusal should be told (403) rather than hidden (404): a built-in default covers the
 * target, or the subject holds an explicit allow for this permission somewhere. Denies only narrow; they never widen reach.
 */
export type Verdict = { readonly ok: true; readonly reach: true } | { readonly ok: false; readonly reason: Refusal; readonly reach: boolean };

const fits = (s: Subject, resource: string, t: Target, ctx?: CheckContext): boolean => {
  const r = parseResource(resource);
  if (!r) return false;
  if (r.kind === "all") return true;
  if (r.kind !== t.kind) return false;
  if ("id" in r) return r.id === t.id;
  if (r.kind === "room") return s.grantedRooms.includes(t.id);
  // d1659 §4 item 2: nothing with no context or in a DM.
  if (r.scope === "in-room") return ctx?.conversation?.kind === "room" && (s.inRoomAgents ?? []).includes(t.id);
  return (r.scope === "managed" ? s.managedAgents : s.grantedAgents).includes(t.id);
};

/** A row the evaluator reads: well formed, inside the §5 ceilings, never about the owner role (owners are fixed). Group rows too (d1672 §2). */
const usable = (row: PolicyRow): row is PolicyRow & { perm: Permission } => {
  if (row.effect !== "allow" && row.effect !== "deny") return false;
  if (!isPermission(row.perm) || OWNER_ONLY_VERBS.includes(row.perm) || !resourceFits(row.perm, row.resource)) return false;
  const p = parsePrincipal(`${row.principalKind}:${row.principalId}`);
  return !!p && !(p.kind === "role" && p.id === "owner");
};

/**
 * d1672 §2: `group:<sourceId>:<group>` names a subject whose groups list it. d1659 §4: `workspace:*` names every approved non-owner (owners never reach here); `room:<id>` names whoever asks in
 * that room. The caller passes a room context only for a room the subject reads, so a room row is "every reader of R".
 */
const names = (s: Subject, row: PolicyRow, ctx?: CheckContext): boolean =>
  (row.principalKind === "person" && row.principalId === s.id) || (row.principalKind === "role" && row.principalId === s.role)
  || (row.principalKind === "group" && (s.groups ?? []).includes(row.principalId))
  || (row.principalKind === "workspace" && row.principalId === "*" && s.approved)
  || (row.principalKind === "room" && principalInContext(`room:${row.principalId}`, ctx));

/** The rows that apply to this subject and permission (any resource), in this context. */
export const applicable = (rows: readonly PolicyRow[], s: Subject, perm: Permission, ctx?: CheckContext): PolicyRow[] =>
  rows.filter((r) => r.perm === perm && usable(r) && names(s, r, ctx));

const defaultAllows = (s: Subject, perm: Permission, t: Target, ctx?: CheckContext): boolean => {
  const base = s.role === "member" || s.role === "viewer" ? s.role : s.role === "owner" ? undefined : s.base;
  return base !== undefined && BUILTIN_DEFAULTS[base].some((d) => d.perm === perm && fits(s, d.resource, t, ctx));
};

export function evaluate(rows: readonly PolicyRow[], s: Subject, perm: Permission, t: Target, ctx?: CheckContext): Verdict {
  const v = evaluateOne(rows, s, perm, t, ctx);
  const need = GRANT_NEEDS[perm];
  if (!v.ok || !need) return v;
  // d1659 §3: talk without view (or execute without talk) has no effect. The reach stays this verb's.
  const before = evaluate(rows, s, need, t, ctx);
  return before.ok ? v : { ok: false, reason: before.reason, reach: v.reach };
}

function evaluateOne(rows: readonly PolicyRow[], s: Subject, perm: Permission, t: Target, ctx?: CheckContext): Verdict {
  if (s.role === "owner") return { ok: true, reach: true }; // §5 ceiling 5: owners are fixed (ownerScope is the caller's, §6 step 5)
  if (OWNER_ONLY_VERBS.includes(perm) || t.dm) return { ok: false, reason: "ceiling", reach: false };
  if (!s.approved) return { ok: false, reason: "identity", reach: false };
  const mine = applicable(rows, s, perm, ctx);
  const explicitAllow = mine.some((r) => r.effect === "allow");
  const dflt = defaultAllows(s, perm, t, ctx);
  const reach = dflt || explicitAllow;
  if (mine.some((r) => r.effect === "deny" && fits(s, r.resource, t, ctx))) return { ok: false, reason: "deny", reach };
  if (!dflt && !mine.some((r) => r.effect === "allow" && fits(s, r.resource, t, ctx))) return { ok: false, reason: "no_allow", reach };
  if (SEND_VERBS.includes(perm) && !s.canPost) return { ok: false, reason: "cannot_send", reach };
  return { ok: true, reach: true };
}

/** Whether an explicit deny covers the target (used where the default allow comes from a grant check, not a policy). */
export const denied = (rows: readonly PolicyRow[], s: Subject, perm: Permission, t: Target, ctx?: CheckContext): boolean =>
  s.role !== "owner" && applicable(rows, s, perm, ctx).some((r) => r.effect === "deny" && fits(s, r.resource, t, ctx));

/** Whether an explicit allow covers the target. */
export const explicitlyAllowed = (rows: readonly PolicyRow[], s: Subject, perm: Permission, t: Target, ctx?: CheckContext): boolean =>
  s.role !== "owner" && !t.dm && !OWNER_ONLY_VERBS.includes(perm) && applicable(rows, s, perm, ctx).some((r) => r.effect === "allow" && fits(s, r.resource, t, ctx));

/** #1672 slice 3 [automapal-orcie-be-3] (§8 GET /api/access): the rows that apply and cover the target, to say why. */
export const matching = (rows: readonly PolicyRow[], s: Subject, perm: Permission, t: Target, ctx?: CheckContext): PolicyRow[] =>
  applicable(rows, s, perm, ctx).filter((r) => fits(s, r.resource, t, ctx));
