import { ago } from "./relativeTime";
import { t } from "./i18n";

/** report_status: the one-line status an agent last reported. The agent writes it, so the page shows it as plain text only. */
export interface AgentReport { readonly text: string; readonly at: string }

/** The longest status the page shows, in code points with the "…" (REPORT_LIMITS.textMax, D124); the server cuts first. */
export const REPORT_MAX = 200;
// Control characters, line and paragraph separators and bidi marks: never shown, the line is dropped instead.
// eslint-disable-next-line no-control-regex
const BAD = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

/** An agent's report as the page may show it, or undefined: a non-empty one-line text and a real time. */
export function agentReport(a: object | undefined): AgentReport | undefined {
  const r = (a as { report?: unknown } | undefined)?.report;
  if (!r || typeof r !== "object") return undefined;
  const { text, at } = r as { text?: unknown; at?: unknown };
  if (typeof text !== "string" || typeof at !== "string" || Number.isNaN(new Date(at).getTime())) return undefined;
  const t = text.trim();
  if (!t || BAD.test(t)) return undefined;
  const cps = [...t];
  return { text: cps.length > REPORT_MAX ? `${cps.slice(0, REPORT_MAX - 1).join("").trimEnd()}…` : t, at }; // as the contract's cleanReportText cuts
}

/** "Reported 5 min ago", for a title or a line under the text. */
export function reportedWhen(r: AgentReport, now: number = Date.now()): string {
  return t("profile.reported", { when: ago(r.at, now) });
}
