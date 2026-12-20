// Daily limits (spec 06.2): pure helpers. The day is UTC; usage is keyed by day, so a new day starts from zero.
import { AGENT_LIMIT_BOUNDS, AGENT_LIMIT_DEFAULTS } from "@orcie/contract";

export const utcDay = (now: Date) => now.toISOString().slice(0, 10);
export const nextReset = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();
export const effectiveLimits = (l: { dailyTokens: number | null; dailyActions: number | null }) =>
  ({ tokens: l.dailyTokens ?? AGENT_LIMIT_DEFAULTS.dailyTokens, actions: l.dailyActions ?? AGENT_LIMIT_DEFAULTS.dailyActions });
/** Which limit is reached, actions first (the reliable one). */
export function overLimit(used: { tokens: number; actions: number }, lim: { tokens: number; actions: number }): "tokens" | "actions" | undefined {
  if (used.actions >= lim.actions) return "actions";
  if (used.tokens >= lim.tokens) return "tokens";
  return undefined;
}
/** Estimate when the runtime reports no usage: 4 characters per token, counted in the inputTokens bucket (#374). */
export const estimateTokens = (chars: number) => Math.ceil(Math.max(0, chars) / 4);

export type CheckedLimits = { ok: true; value: { dailyTokens?: number | null; dailyActions?: number | null } } | { ok: false; error: string };
/** PUT /api/agents/:id/limits: closed body, at least one field, whole numbers in bounds or null. */
export function checkLimitsBody(raw: unknown): CheckedLimits {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, error: "send {dailyTokens?, dailyActions?}" };
  const o = raw as Record<string, unknown>;
  const keys = Object.keys(o);
  for (const k of keys) if (k !== "dailyTokens" && k !== "dailyActions") return { ok: false, error: `unknown field: ${k}` };
  if (keys.length === 0) return { ok: false, error: "send at least one of dailyTokens, dailyActions" };
  const b = AGENT_LIMIT_BOUNDS;
  const out: { dailyTokens?: number | null; dailyActions?: number | null } = {};
  const one = (k: "dailyTokens" | "dailyActions", min: number, max: number): string | undefined => {
    if (!(k in o)) return undefined;
    const v = o[k];
    if (v === null) { out[k] = null; return undefined; }
    if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) return `${k} must be a whole number from ${min} to ${max}, or null for the default`;
    out[k] = v; return undefined;
  };
  const e = one("dailyTokens", b.tokensMin, b.tokensMax) ?? one("dailyActions", b.actionsMin, b.actionsMax);
  return e ? { ok: false, error: e } : { ok: true, value: out };
}
