export const STATES = ["queued", "running", "done", "failed", "blocked"] as const;
export type TaskState = (typeof STATES)[number];
export const SOURCES = ["schedule", "ci", "pr", "reminder", "user", "agent"] as const;
export type TaskSource = (typeof SOURCES)[number];
export const MAX_ATTEMPTS = 3;
export const LIMITS = { title: 200, text: 8000, result: 4000, evidence: 4000, perAgentOpen: 200 } as const;

export type NewTask = { title: string; text: string; due: string | null };
const isoOrNull = (v: unknown): string | null | undefined => { if (v === undefined || v === null) return null; if (typeof v !== "string") return undefined; const t = Date.parse(v); return Number.isFinite(t) ? new Date(t).toISOString() : undefined; };

export function parseNewTask(b: unknown): NewTask | null {
  if (!b || typeof b !== "object" || Array.isArray(b)) return null;
  const o = b as Record<string, unknown>; if (Object.keys(o).some((k) => k !== "title" && k !== "text" && k !== "due")) return null;
  if (typeof o.title !== "string" || !o.title.trim() || o.title.length > LIMITS.title) return null;
  if (o.text !== undefined && (typeof o.text !== "string" || o.text.length > LIMITS.text)) return null;
  const due = isoOrNull(o.due); if (due === undefined) return null;
  return { title: o.title.trim(), text: typeof o.text === "string" ? o.text : "", due };
}

export function parseFinish(b: unknown): { result: string; evidence: string } | null {
  if (b === undefined || b === null) return { result: "", evidence: "" };
  if (typeof b !== "object" || Array.isArray(b)) return null;
  const o = b as Record<string, unknown>; if (Object.keys(o).some((k) => k !== "result" && k !== "evidence")) return null;
  if ((o.result !== undefined && (typeof o.result !== "string" || o.result.length > LIMITS.result)) || (o.evidence !== undefined && (typeof o.evidence !== "string" || o.evidence.length > LIMITS.evidence))) return null;
  return { result: String(o.result ?? ""), evidence: String(o.evidence ?? "") };
}

export const stateAfterFail = (attempts: number): TaskState => (attempts >= MAX_ATTEMPTS ? "blocked" : "queued");
