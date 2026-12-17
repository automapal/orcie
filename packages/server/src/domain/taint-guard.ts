// D102 relaxed mode (owner, 2026-12-09) at every taint refusal: a tainted turn is refused only while relaxed mode is off for it.
// One helper, so no check can forget `relaxed` again (owner bug, 0.1.117: relaxed was on and an agent was still refused,
// because only the GATED check read it). `tainted` itself is unchanged, so what the turn posts is still labelled.
// Author: automapal-backend-dev.
import type { AuditLog, Clock, ToolContext } from "../ports.js";

/** True when the taint rule refuses this turn: it handles untrusted input and relaxed mode is off. */
export function guarded(ctx: Pick<ToolContext, "tainted" | "relaxed">): boolean {
  return ctx.tainted && ctx.relaxed !== true;
}

/** A taint refusal, audited as the gate audits its own (`tool.refused`, `<tool>: tainted ...`). */
export function auditTaint(audit: AuditLog | undefined, clock: Clock, ctx: Pick<ToolContext, "agentId" | "conversationId">, tool: string, why = "tainted"): void {
  audit?.record({ kind: "tool.refused", agentId: ctx.agentId, conversationId: ctx.conversationId, detail: `${tool.slice(0, 40)}: ${why}` }, clock.now());
}
