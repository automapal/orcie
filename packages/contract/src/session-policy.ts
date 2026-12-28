// D1660 §2 (#1660 slice 2) [automapal-orcie-be-4]: session policy per workspace, with a per-source override.
// GET/PUT /api/settings/sessions carry SessionPolicySettings. A field missing from an override falls back to the
// workspace row, and a field missing there falls back to SESSION_POLICY_DEFAULTS.

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export type SessionGeo = "off" | "local";
export const SESSION_GEO_MODES: readonly SessionGeo[] = ["off", "local"];

/** Built-in session sources. Plugin sources are `<pluginId>--<signinId>`; rows from before #1660 read as `legacy`. */
export const SESSION_BUILTIN_SOURCES = ["google", "password", "lan", "automapal"] as const;
export const SESSION_LEGACY_SOURCE = "legacy";
/** The workspace row's source value in storage. Never valid as an override source. */
export const SESSION_WORKSPACE_SOURCE = "*";

/** The effective policy of one source: every field set. */
export interface SessionPolicy {
  readonly idleMs: number;
  readonly maxMs: number;
  readonly renew: boolean;
  readonly recheckMs: number;
  readonly graceMs: number;
  readonly geo: SessionGeo;
}

export type SessionPolicyWorkspace = SessionPolicy;

export interface SessionPolicyOverride {
  readonly source: string;
  readonly idleMs?: number;
  readonly maxMs?: number;
  readonly renew?: boolean;
  readonly recheckMs?: number;
  /** Plugin sources only. */
  readonly graceMs?: number;
}

export interface SessionPolicySettings {
  readonly workspace: SessionPolicyWorkspace;
  readonly overrides: readonly SessionPolicyOverride[];
}

/** Today's behaviour (14 d idle, 30 d max, renew on) plus the proposed §9 defaults for re-check and grace. */
export const SESSION_POLICY_DEFAULTS: SessionPolicy = {
  idleMs: 14 * DAY, maxMs: 30 * DAY, renew: true, recheckMs: 15 * MIN, graceMs: HOUR, geo: "off",
};

export const SESSION_POLICY_LIMITS = {
  idleMs: { min: 5 * MIN, max: 90 * DAY },
  maxMs: { max: 365 * DAY },
  recheckMs: { min: MIN, max: DAY },
  graceMs: { min: 0, max: 7 * DAY },
  overrides: 100,
} as const;

/** 400 body for a refused PUT /api/settings/sessions; `field` names the first bad field, e.g. `overrides[0].graceMs`. */
export interface SessionPolicyInvalid {
  readonly error: "policy_invalid";
  readonly code: "policy_invalid";
  readonly field: string;
}

const PLUGIN_SOURCE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}--[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** A plugin sign-in source id (`<pluginId>--<signinId>`, d1632 §1). */
export function isPluginSessionSource(v: unknown): v is string {
  return typeof v === "string" && PLUGIN_SOURCE.test(v);
}

export function isSessionOverrideSource(v: unknown): v is string {
  return typeof v === "string" && ((SESSION_BUILTIN_SOURCES as readonly string[]).includes(v) || isPluginSessionSource(v));
}

export type SessionPolicyCheck =
  | { readonly ok: true; readonly value: SessionPolicySettings }
  | { readonly ok: false; readonly field: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const inRange = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

const WORKSPACE_KEYS = ["idleMs", "maxMs", "renew", "recheckMs", "graceMs", "geo"];
const OVERRIDE_KEYS = ["source", "idleMs", "maxMs", "renew", "recheckMs", "graceMs"];

/** Checks a PUT body. Every workspace field is required; override fields are optional. */
export function validateSessionPolicy(body: unknown): SessionPolicyCheck {
  const L = SESSION_POLICY_LIMITS;
  if (!isObj(body)) return { ok: false, field: "body" };
  for (const k of Object.keys(body)) if (k !== "workspace" && k !== "overrides") return { ok: false, field: k };
  const w = body.workspace;
  if (!isObj(w)) return { ok: false, field: "workspace" };
  for (const k of Object.keys(w)) if (!WORKSPACE_KEYS.includes(k)) return { ok: false, field: `workspace.${k}` };
  if (!inRange(w.idleMs, L.idleMs.min, L.idleMs.max)) return { ok: false, field: "workspace.idleMs" };
  if (!inRange(w.maxMs, w.idleMs, L.maxMs.max)) return { ok: false, field: "workspace.maxMs" };
  if (typeof w.renew !== "boolean") return { ok: false, field: "workspace.renew" };
  if (!inRange(w.recheckMs, L.recheckMs.min, L.recheckMs.max)) return { ok: false, field: "workspace.recheckMs" };
  if (!inRange(w.graceMs, L.graceMs.min, L.graceMs.max)) return { ok: false, field: "workspace.graceMs" };
  if (!(SESSION_GEO_MODES as readonly unknown[]).includes(w.geo)) return { ok: false, field: "workspace.geo" };
  const workspace: SessionPolicyWorkspace = {
    idleMs: w.idleMs, maxMs: w.maxMs, renew: w.renew, recheckMs: w.recheckMs, graceMs: w.graceMs, geo: w.geo as SessionGeo,
  };
  const raw = body.overrides ?? [];
  if (!Array.isArray(raw) || raw.length > L.overrides) return { ok: false, field: "overrides" };
  const seen = new Set<string>();
  const overrides: SessionPolicyOverride[] = [];
  for (let i = 0; i < raw.length; i++) {
    const o = raw[i], at = `overrides[${i}]`;
    if (!isObj(o)) return { ok: false, field: at };
    for (const k of Object.keys(o)) if (!OVERRIDE_KEYS.includes(k)) return { ok: false, field: `${at}.${k}` };
    if (!isSessionOverrideSource(o.source) || seen.has(o.source)) return { ok: false, field: `${at}.source` };
    seen.add(o.source);
    const out: { -readonly [K in keyof SessionPolicyOverride]: SessionPolicyOverride[K] } = { source: o.source };
    if (o.idleMs !== undefined) {
      if (!inRange(o.idleMs, L.idleMs.min, L.idleMs.max)) return { ok: false, field: `${at}.idleMs` };
      out.idleMs = o.idleMs;
    }
    if (o.maxMs !== undefined) {
      if (!inRange(o.maxMs, 0, L.maxMs.max)) return { ok: false, field: `${at}.maxMs` };
      out.maxMs = o.maxMs;
    }
    // Checked on the effective values, so an override cannot drop max below the workspace idle (or the reverse).
    if ((out.maxMs ?? workspace.maxMs) < (out.idleMs ?? workspace.idleMs)) return { ok: false, field: `${at}.maxMs` };
    if (o.renew !== undefined) {
      if (typeof o.renew !== "boolean") return { ok: false, field: `${at}.renew` };
      out.renew = o.renew;
    }
    if (o.recheckMs !== undefined) {
      if (!inRange(o.recheckMs, L.recheckMs.min, L.recheckMs.max)) return { ok: false, field: `${at}.recheckMs` };
      out.recheckMs = o.recheckMs;
    }
    if (o.graceMs !== undefined) {
      if (!isPluginSessionSource(o.source) || !inRange(o.graceMs, L.graceMs.min, L.graceMs.max)) return { ok: false, field: `${at}.graceMs` };
      out.graceMs = o.graceMs;
    }
    overrides.push(out);
  }
  return { ok: true, value: { workspace, overrides } };
}

/** The policy a session of `source` runs under: override, else workspace row, else defaults, field by field. */
export function effectiveSessionPolicy(
  workspace: Partial<SessionPolicyWorkspace> | undefined,
  override: Partial<SessionPolicyOverride> | undefined,
  defaults: SessionPolicy = SESSION_POLICY_DEFAULTS,
): SessionPolicy {
  const d = defaults, w = workspace ?? {}, o = override ?? {};
  return {
    idleMs: o.idleMs ?? w.idleMs ?? d.idleMs,
    maxMs: o.maxMs ?? w.maxMs ?? d.maxMs,
    renew: o.renew ?? w.renew ?? d.renew,
    recheckMs: o.recheckMs ?? w.recheckMs ?? d.recheckMs,
    graceMs: o.graceMs ?? w.graceMs ?? d.graceMs,
    geo: w.geo ?? d.geo,
  };
}
