export const KINDS = ["decision", "approval", "input"] as const; 
export type Kind = (typeof KINDS)[number];
export const URGENCY = ["low", "normal", "high"] as const;
export type Urgency = (typeof URGENCY)[number];
export const LIMITS = { title: 120, body: 4000, action: 500, optionLabel: 40, answerText: 2000, openPerAgent: 10, asksPerHour: 20, statusPerMinute: 1, statusKept: 20, snoozeMin: 5, snoozeMax: 10080, tagTitle: 60 } as const;
export const TTL_MS = { approval: 24 * 3600e3, other: 30 * 864e5, fyi: 7 * 864e5 } as const;
export const APPROVAL_OPTIONS = [{ id: "approve", label: "Approve" }, { id: "deny", label: "Deny" }] as const;

export type Option = { id: string; label: string };
export type Ask = { kind: Kind; title: string; body: string; options: Option[]; urgency: Urgency; action: string | null; ref: string | null };

const CTRL = new RegExp("[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u2028\\u2029]"); 
const plain = (s: string) => !CTRL.test(s);
const text = (v: unknown, max: number, multiline = false): v is string => typeof v === "string" && v.length <= max && plain(multiline ? v.replace(/[\t\n\r]/g, " ") : v);

export function parseAsk(b: unknown): Ask | string {
  if (!b || typeof b !== "object" || Array.isArray(b)) return "body must be an object";
  const o = b as Record<string, unknown>, bad = Object.keys(o).find((k) => !["kind", "title", "body", "options", "urgency", "action", "ref"].includes(k)); if (bad) return `unknown field "${bad}" (the server sets agent, source, state, taint and times)`;
  if (!KINDS.includes(o.kind as Kind)) return `kind must be one of ${KINDS.join(", ")}`;
  if (!text(o.title, LIMITS.title) || !o.title.trim()) return `title: 1 to ${LIMITS.title} characters of plain text`;
  if (o.body !== undefined && !text(o.body, LIMITS.body, true)) return `body: up to ${LIMITS.body} characters of plain text`;
  const urgency = o.urgency === undefined ? "normal" : o.urgency; if (!URGENCY.includes(urgency as Urgency)) return `urgency must be one of ${URGENCY.join(", ")}`;
  if (o.ref !== undefined && (!text(o.ref, 80) || !/^(task|conv):[^\s]+$/.test(o.ref))) return 'ref: "task:<id>" or "conv:<id>"';
  let options: Option[] = [], action: string | null = null;
  if (o.kind === "approval") {
    if (o.options !== undefined) return "an approval takes no options (the server offers approve / deny)";
    if (!text(o.action, LIMITS.action, true) || !o.action.trim()) return `action: the exact action to approve, 1 to ${LIMITS.action} characters`;
    action = o.action; options = APPROVAL_OPTIONS.map((x) => ({ ...x }));
  } else {
    if (o.action !== undefined) return "action is only for approvals";
    if (o.options !== undefined) {
      if (!Array.isArray(o.options) || o.options.length < 2 || o.options.length > 6) return "options: 2 to 6 short labels";
      const labels = o.options as unknown[]; if (labels.some((l) => !text(l, LIMITS.optionLabel) || !(l as string).trim())) return `each option is a label of 1 to ${LIMITS.optionLabel} characters`;
      if (new Set(labels.map((l) => (l as string).trim().toLowerCase())).size !== labels.length) return "options must be different";
      options = labels.map((l, i) => ({ id: `o${i + 1}`, label: (l as string).trim() }));
    }
    if (o.kind === "decision" && !options.length) return "a decision needs 2 to 6 options";
  }
  return { kind: o.kind as Kind, title: (o.title as string).trim(), body: typeof o.body === "string" ? o.body : "", options, urgency: urgency as Urgency, action, ref: typeof o.ref === "string" ? o.ref : null };
}

export function parseStatus(b: unknown): { title: string; body: string } | string {
  if (!b || typeof b !== "object" || Array.isArray(b)) return "body must be an object";
  const o = b as Record<string, unknown>; if (Object.keys(o).some((k) => k !== "title" && k !== "body")) return "send only {title, body?}";
  if (!text(o.title, LIMITS.title) || !o.title.trim()) return `title: 1 to ${LIMITS.title} characters of plain text`; if (o.body !== undefined && !text(o.body, LIMITS.body, true)) return `body: up to ${LIMITS.body} characters of plain text`;
  return { title: o.title.trim(), body: typeof o.body === "string" ? o.body : "" };
}

export type Answer = { choice: string | null; text: string | null };
export function parseAnswer(b: unknown, req: { kind: string; options: Option[] }): Answer | string {
  if (!b || typeof b !== "object" || Array.isArray(b)) return "body must be an object";
  const o = b as Record<string, unknown>, keys = Object.keys(o); if (keys.length !== 1 || (keys[0] !== "choice" && keys[0] !== "text")) return "send exactly one of {choice} or {text}";
  if (keys[0] === "choice") { if (typeof o.choice !== "string" || !req.options.some((x) => x.id === o.choice)) return "choice must be one of the request's option ids"; return { choice: o.choice, text: null }; }
  if (req.kind === "approval") return "an approval is answered with a choice (approve or deny)";
  if (typeof o.text !== "string" || !o.text.trim() || o.text.length > LIMITS.answerText) return `text: 1 to ${LIMITS.answerText} characters`;
  return { choice: null, text: o.text.trim() };
}

export const parseSnooze = (b: unknown): number | null => { if (!b || typeof b !== "object" || Array.isArray(b)) return null; const o = b as Record<string, unknown>; if (Object.keys(o).length !== 1 || !("minutes" in o)) return null; const m = o.minutes; return typeof m === "number" && Number.isInteger(m) && m >= LIMITS.snoozeMin && m <= LIMITS.snoozeMax ? m : null; };
export const urgencyRank = (u: string) => (u === "high" ? 0 : u === "normal" ? 1 : 2);
const LINEBREAKS = new RegExp("[\\r\\n\\u2028\\u2029\\u0085\\u000b\\u000c]+", "g");
export const tagTitle = (t: string) => t.replace(LINEBREAKS, " ").replace(/[\[\]"\u201c\u201d'`]/g, "").replace(/\s+/g, " ").trim().slice(0, LIMITS.tagTitle);
import { createHash } from "node:crypto";
export const GRANT_TTL_MS = 24 * 3600e3; 
export const actionHash = (action: string) => createHash("sha256").update(action, "utf8").digest("hex"); 
export const taskAction = (t: { id: number; title: string; body: string }) => `Start task #${t.id}: ${t.title}\n${t.body}`;
export const showAction = (a: string) => (a.length > LIMITS.action ? `${a.slice(0, LIMITS.action - 1)}\u2026` : a);
export type ApprovalRow = { kind: string; state: string; choice: string | null; granted_at?: string | null; used_at?: string | null };
export const approvalState = (r: ApprovalRow, nowMs = Date.now()): "pending" | "approved" | "denied" | "used" | "expired" | null => r.kind !== "approval" ? null : r.state === "answered" ? (r.choice !== "approve" ? "denied" : r.used_at ? "used" : r.granted_at && nowMs - Date.parse(r.granted_at) > GRANT_TTL_MS ? "expired" : "approved") : r.state === "expired" ? "expired" : r.state === "dismissed" ? "denied" : "pending";
