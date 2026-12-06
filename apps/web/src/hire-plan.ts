// HR's proposed plan (propose_plan, GAPS "HR onboarding window"): read from the owner-only hire_plan event or
// GET /api/conversations/:id/hire-plan. Treated as untrusted text: only known fields, plain strings within the limits.
import { HIRE_PLAN_LIMITS, HIRE_PLAN_SIZES, isValidId, type HirePlan, type HirePlanView } from "./contract";

type Text = Exclude<keyof HirePlan, "size">;
const TEXT = Object.keys(HIRE_PLAN_LIMITS) as Text[];

export function normalizeHirePlan(v: unknown): HirePlanView | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const o = v as Record<string, unknown>;
  if (typeof o.conversationId !== "string" || !isValidId(o.conversationId)) return undefined;
  if (typeof o.agentId !== "string" || !isValidId(o.agentId)) return undefined;
  if (typeof o.at !== "string" || Number.isNaN(Date.parse(o.at))) return undefined;
  if (typeof o.plan !== "object" || o.plan === null) return undefined;
  const p = o.plan as Record<string, unknown>;
  const plan: { -readonly [K in keyof HirePlan]?: HirePlan[K] } = {};
  for (const k of TEXT) {
    const s = p[k];
    if (typeof s === "string" && s.trim() !== "" && s.length <= HIRE_PLAN_LIMITS[k]) plan[k] = s;
  }
  if (typeof p.size === "string" && (HIRE_PLAN_SIZES as readonly string[]).includes(p.size)) plan.size = p.size as HirePlan["size"];
  return { conversationId: o.conversationId, agentId: o.agentId, at: o.at, plan, tainted: o.tainted !== false };
}
