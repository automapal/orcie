import type { Autonomy } from "./autonomy.ts";

export const DEFAULT_BUDGET = { dailyTokens: 5_000_000, dailyActions: 1000 } as const;
export const MAX_BUDGET = { dailyTokens: 1_000_000_000, dailyActions: 1_000_000 } as const;

export type Budget = { dailyTokens: number | null; dailyActions: number | null }; 
export type Usage = { tokens: number; actions: number };
export type Reason = "paused" | "global-pause" | "budget-tokens" | "budget-actions";
export type Gate = { ok: true } | { ok: false; reason: Reason };

export const dayKey = (now: number) => new Date(now).toISOString().slice(0, 10); 
export const resetsAt = (now: number) => new Date(Date.parse(`${dayKey(now)}T00:00:00Z`) + 86_400_000).toISOString();
export const effective = (b: Budget) => ({ dailyTokens: b.dailyTokens ?? DEFAULT_BUDGET.dailyTokens, dailyActions: b.dailyActions ?? DEFAULT_BUDGET.dailyActions });

export function gate(i: { autonomy: Autonomy; paused: boolean; globalPaused: boolean; budget: Budget; usage: Usage }): Gate {
  if (i.autonomy === "off") return { ok: true };
  if (i.globalPaused) return { ok: false, reason: "global-pause" };
  if (i.paused) return { ok: false, reason: "paused" };
  const e = effective(i.budget);
  if (i.usage.tokens >= e.dailyTokens) return { ok: false, reason: "budget-tokens" };
  if (i.usage.actions >= e.dailyActions) return { ok: false, reason: "budget-actions" };
  return { ok: true };
}

export function tokensOf(usage: unknown, fallbackChars: number): number {
  const u = usage as Record<string, unknown> | null | undefined, n = (k: string) => (typeof u?.[k] === "number" && Number.isFinite(u[k] as number) && (u[k] as number) > 0 ? Math.floor(u[k] as number) : 0);
  const t = n("input_tokens") + n("output_tokens") + n("cache_creation_input_tokens");
  return t > 0 ? t : Math.ceil(Math.max(0, fallbackChars) / 4);
}

export const REASON_TEXT: Record<Reason, string> = {
  "paused": "is paused by the owner",
  "global-pause": "is stopped by the owner's global pause",
  "budget-tokens": "reached its daily token budget",
  "budget-actions": "reached its daily action budget",
};

export function parseBudgetBody(b: unknown): Partial<Budget> | null {
  if (!b || typeof b !== "object" || Array.isArray(b)) return null;
  const o = b as Record<string, unknown>, keys = Object.keys(o); if (!keys.length || keys.some((k) => k !== "dailyTokens" && k !== "dailyActions")) return null;
  const ok = (v: unknown, max: number) => v === null || (typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= max);
  if (("dailyTokens" in o && !ok(o.dailyTokens, MAX_BUDGET.dailyTokens)) || ("dailyActions" in o && !ok(o.dailyActions, MAX_BUDGET.dailyActions))) return null;
  return { ..."dailyTokens" in o ? { dailyTokens: o.dailyTokens as number | null } : {}, ..."dailyActions" in o ? { dailyActions: o.dailyActions as number | null } : {} };
}
