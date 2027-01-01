import type { AuditEvent, AuditLog } from "../ports.js";

/** #1007: the most repeat keys remembered at once; older ones start a new row if they come back. */
const REPEATS_KEPT = 200;

/**
 * #1007: an audit sink that folds rows with the same repeat key into the first one, with a count ("… (+3 more)"), so a
 * provider's 429s during one cooldown are one row instead of one per call. Rows without a key, or on a log that cannot
 * rewrite a row, are recorded as they come.
 * Q111 #1007 2a [automapal-orcie-fe-3]: the fold is per agent: the same key from another agent (one account cooldown is
 * shared by every agent) starts that agent's own row, so each agent's 429s show under its own name with its own count.
 */
export function collapsingAudit(log: AuditLog): (e: AuditEvent, repeatKey?: string) => void {
  const seen = new Map<string, { id: number; first: string; count: number }>();
  return (e, repeatKey) => {
    const key = repeatKey !== undefined ? `${e.agentId ?? ""}\u0000${repeatKey}` : undefined;
    const r = key !== undefined ? seen.get(key) : undefined;
    if (r && log.bump) {
      r.count += 1;
      const tail = ` (+${r.count - 1} more)`;
      log.bump(r.id, `${r.first.slice(0, 300 - tail.length)}${tail}`);
      return;
    }
    const id = log.record(e, new Date());
    if (key === undefined || typeof id !== "number") return;
    seen.set(key, { id, first: e.detail, count: 1 });
    if (seen.size > REPEATS_KEPT) seen.delete(seen.keys().next().value!);
  };
}
