// #1632 slice 2 (d1632 §1) [automapal-orcie-be-4]: the sign-in source registry. Every way into the workspace is a source with an id:
// the built-in `google` and `password`, and one `<pluginId>--<signinId>` for each sign-in a plugin grants. The owner turns each one on or
// off; a source with no stored row keeps its default (the built-ins on, so an upgrade changes nothing; a plugin source off, so installing
// a plugin opens no door by itself). An off source can't start or finish a sign-in; the sessions it already made stay. LAN/local sign-in
// is not a source and is never listed. The last enabled source that reaches the owner can't be turned off.
import type { PluginSigninSource } from "./plugin-host.js";
import type { GroupRole, RoleBase } from "./group-roles.js";

export interface SigninSourceStore {
  /** The stored switch, or undefined when the owner never set it (the default applies). */
  enabled(id: string): boolean | undefined;
  setEnabled(id: string, enabled: boolean, now: Date): void;
  /** #1632 slice 4 [automapal-orcie-be-4]: the owner's group-to-role map for one source, sorted by group. */
  groupRoles(id: string): GroupRole[];
  /** #1632 slice 4: replaces the source's whole map. */
  setGroupRoles(id: string, entries: readonly GroupRole[], now: Date): void;
  /** #1632 slice 3 [automapal-orcie-be-4]: the stored join policy, or undefined when the owner never set it (the default applies). */
  join(id: string): JoinSetting | undefined;
  /** Sets the policy; a source with no row yet gets `enabledIfNew` as its switch, so setting a policy never flips it. */
  setJoin(id: string, join: JoinSetting, enabledIfNew: boolean, now: Date): void;
  /** Counts one auto-join for the source unless `max` already happened within `windowMs` (d1632 §7.5); false past the cap. */
  takeAutoJoin(id: string, at: Date, max: number, windowMs: number): boolean;
  /**
   * #1672 criterion 5 [automapal-orcie-be-4]: the groups a person's last sign-in through each source named, sorted by source then group.
   * Policy rows match them as `group:<source>:<group>` (d1672 §2).
   */
  signinGroups(personId: string): Array<{ source: string; group: string }>;
  /** Replaces the person's groups from this source with `groups` (an empty list clears them). */
  setSigninGroups(sourceId: string, personId: string, groups: readonly string[], now: Date): void;
  /** Drops every source's groups for the person: the person is removed. */
  dropPersonGroups(personId: string): void;
  /** Drops every person's groups from the plugin's sources (`<pluginId>--*`): the plugin is removed. */
  dropPluginGroups(pluginId: string): void;
}

/**
 * #1632 slice 3 (d1632 §3) [automapal-orcie-be-4]: what a first sign-in through a source does with someone Orcie doesn't know.
 * `invite`: refused as not_invited unless it came through an invite link. `pending`: an "asks to join" card for the owner. `auto`:
 * an approved person with `role` (member or viewer, never owner) and no other grants.
 */
export type JoinPolicy = "invite" | "pending" | "auto";
export type JoinSetting = { readonly policy: "invite" | "pending" } | { readonly policy: "auto"; readonly role: RoleBase };
export const JOIN_POLICIES: readonly JoinPolicy[] = ["invite", "pending", "auto"];
/** Auto-joins one source may make in a day; past it the source acts as `pending` (d1632 §7.5). */
export const AUTO_JOINS_PER_DAY = 20;

/** A PUT body: exactly {joinPolicy} or {joinPolicy: "auto", joinRole: "member"|"viewer"}; undefined when it is not one (an owner role included). */
export function parseJoinSetting(b: unknown): JoinSetting | undefined {
  if (typeof b !== "object" || b === null || Array.isArray(b)) return undefined;
  const o = b as Record<string, unknown>;
  if (Object.keys(o).some((k) => k !== "joinPolicy" && k !== "joinRole")) return undefined;
  if (o.joinPolicy === "invite" || o.joinPolicy === "pending") return o.joinRole === undefined || o.joinRole === null ? { policy: o.joinPolicy } : undefined;
  if (o.joinPolicy === "auto" && (o.joinRole === "member" || o.joinRole === "viewer")) return { policy: "auto", role: o.joinRole };
  return undefined;
}

export type SigninSourceKind = "google" | "password" | "plugin";

export interface SigninSourceRow {
  readonly id: string;
  readonly kind: SigninSourceKind;
  readonly label: string;
  readonly enabled: boolean;
  /** "unavailable": a plugin source whose plugin is stopped, failing or no longer serves the entry. */
  readonly state: "ok" | "unavailable";
  /** The owner can sign in through it today. */
  readonly reachesOwner: boolean;
  readonly pluginId?: string;
  readonly signinId?: string;
  /** #1632 slice 3: what a first sign-in through it does (the stored policy, or the source's default). */
  readonly joinPolicy: JoinPolicy;
  /** The role `auto` gives; null for the other policies. */
  readonly joinRole: RoleBase | null;
}

export type SetSourceResult = { ok: true; row: SigninSourceRow } | { ok: false; code: "not_found" | "last_owner_source" };

export interface SigninSourcesDeps {
  readonly store: SigninSourceStore;
  /** Google sign-in is set up on this server (it is listed only then). */
  googleConfigured(): boolean;
  /** The sign-ins granted by installed plugins, with their live state. */
  plugins(): readonly PluginSigninSource[];
  /** The owner has a way in through this source (a linked Google account, a password, a plugin identity link). */
  ownerReaches(id: string, kind: SigninSourceKind): boolean;
}

export interface SigninSources {
  list(): SigninSourceRow[];
  get(id: string): SigninSourceRow | undefined;
  /** The switch for an id, listed or not: a built-in defaults on, anything else off. */
  enabled(id: string): boolean;
  set(id: string, enabled: boolean, now: Date): SetSourceResult;
  /** #1632 slice 3: the join policy for an id, listed or not (Google defaults to pending, everything else to invite). */
  join(id: string): JoinSetting;
  setJoin(id: string, join: JoinSetting, now: Date): SetSourceResult;
}

export const GOOGLE_SOURCE = "google";
export const PASSWORD_SOURCE = "password";
export const pluginSourceId = (pluginId: string, signinId: string) => `${pluginId}--${signinId}`;
const BUILTIN = new Set([GOOGLE_SOURCE, PASSWORD_SOURCE]);

export function createSigninSources(d: SigninSourcesDeps): SigninSources {
  const enabled = (id: string) => d.store.enabled(id) ?? BUILTIN.has(id);
  // d1632 §3 defaults: Google lets people ask to join (today's behaviour), password and every plugin need an invite.
  const join = (id: string): JoinSetting => d.store.join(id) ?? { policy: id === GOOGLE_SOURCE ? "pending" : "invite" };
  const row = (id: string, kind: SigninSourceKind, label: string, state: "ok" | "unavailable", extra: Partial<SigninSourceRow> = {}): SigninSourceRow => {
    const j = join(id);
    return { id, kind, label, enabled: enabled(id), state, reachesOwner: d.ownerReaches(id, kind), ...extra, joinPolicy: j.policy, joinRole: j.policy === "auto" ? j.role : null };
  };
  const list = (): SigninSourceRow[] => {
    const out: SigninSourceRow[] = [];
    if (d.googleConfigured()) out.push(row(GOOGLE_SOURCE, "google", "Google", "ok"));
    out.push(row(PASSWORD_SOURCE, "password", "Password", "ok"));
    const seen = new Set<string>();
    for (const p of d.plugins()) {
      const id = pluginSourceId(p.pluginId, p.signinId);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(row(id, "plugin", p.label, p.state, { pluginId: p.pluginId, signinId: p.signinId }));
    }
    return out;
  };
  return {
    list,
    get: (id) => list().find((r) => r.id === id),
    enabled,
    set(id, on, now) {
      const all = list();
      const target = all.find((r) => r.id === id);
      if (!target) return { ok: false, code: "not_found" };
      // The owner must keep one way in: refuse to turn off the last enabled source that reaches them. A source that is already off, or
      // one that doesn't reach the owner, can always be switched.
      if (!on && target.enabled && target.reachesOwner && !all.some((r) => r.id !== id && r.enabled && r.reachesOwner && r.state === "ok"))
        return { ok: false, code: "last_owner_source" };
      d.store.setEnabled(id, on, now);
      return { ok: true, row: { ...target, enabled: on } };
    },
    join,
    setJoin(id, j, now) {
      const target = list().find((r) => r.id === id);
      if (!target) return { ok: false, code: "not_found" };
      d.store.setJoin(id, j, target.enabled, now);
      return { ok: true, row: { ...target, joinPolicy: j.policy, joinRole: j.policy === "auto" ? j.role : null } };
    },
  };
}
