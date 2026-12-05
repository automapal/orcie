// Why a failed tool call failed (#76). The server sends one of the contract's fixed end codes, never tool output; the page
// keeps a code only on a failed call and only when it is one of them, and shows its own words for it (ActivityFeed
// failedWords). Anything else is dropped.
import { isActivityEndReason, type ActivityEndReason } from "./contract";

export function endReason(ok: unknown, reason: unknown): { reason: ActivityEndReason } | Record<string, never> {
  return ok === false && isActivityEndReason(reason) ? { reason } : {};
}
