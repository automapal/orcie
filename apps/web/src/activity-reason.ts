// Why a failed tool call failed (#76). The server sends one of the contract's fixed end codes, never tool output; the page
// keeps a code only on a failed call and only when it is one of them, and shows its own words for it (ActivityFeed
// failedWords). Anything else is dropped.
import { isActivityEndReason, type ActivityEndReason } from "./contract";

export function endReason(ok: unknown, reason: unknown): { reason: ActivityEndReason } | Record<string, never> {
  return ok === false && isActivityEndReason(reason) ? { reason } : {};
}

/**
 * D150: a tool's own end status — a non-zero exit code, or the signal that killed it — kept only when well-formed. The server
 * sends it as numbers and short signal names, never as text; the page words it (ActivityFeed outcomeWords).
 */
export function callOutcome(exitCode: unknown, signal: unknown): { exitCode?: number; signal?: string } {
  const code = typeof exitCode === "number" && Number.isSafeInteger(exitCode) && exitCode !== 0 ? exitCode : undefined;
  const sig = typeof signal === "string" && /^[A-Za-z0-9+_-]{1,32}$/.test(signal) ? signal : undefined;
  return { ...(code !== undefined ? { exitCode: code } : {}), ...(sig !== undefined ? { signal: sig } : {}) };
}

/** D150: the first line of a failed call's own result text (dsh's errorSummary), kept only on a failed call and when it is a
 *  non-empty string, at most 200 characters. */
export function errorSummaryText(errorSummary: unknown): { errorSummary: string } | Record<string, never> {
  if (typeof errorSummary !== "string") return {};
  const t = errorSummary.replace(/\s+/g, " ").trim().slice(0, 200);
  return t === "" ? {} : { errorSummary: t };
}
