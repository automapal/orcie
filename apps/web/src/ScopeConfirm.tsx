// D153 slice 2 [automapal-orcie-fe-2]: the confirm a 409 `scope_confirm` asks for. It names the agents a scoped owner would
// gain and, for an edit or an agent move, who gains them; Confirm resends the same request with `confirmScope` = those ids.
import { useId } from "react";
import { ApiError, type ScopeConfirmView } from "./api";
import { useT } from "./i18n";

/** The checked `scope_confirm` body an error carries, if it is one. */
export function scopeConfirmOfError(err: unknown): ScopeConfirmView | undefined {
  // [automapal-orcie-fe-3] QA-1 of 1321: a 409 whose ids were all dropped as invalid has nothing to confirm (Confirm would
  // send [] and be asked again), so it is shown as an error instead of a card about "0 agents".
  const v = err instanceof ApiError && err.code === "scope_confirm" ? err.extra?.scopeConfirm : undefined;
  return v && v.agents.length > 0 ? v : undefined;
}
/** What Confirm sends back: exactly the ids the owner was shown. */
export const scopeIds = (v: ScopeConfirmView): string[] => v.agents.map((a) => a.id);

export function ScopeConfirm({ view, nameOf, busy, onConfirm, onCancel }: {
  view: ScopeConfirmView; nameOf?: ((personId: string) => string | undefined) | undefined; busy: boolean; onConfirm: () => void; onCancel: () => void;
}) {
  const tr = useT();
  const id = useId();
  const count = view.agents.length;
  const who = view.gains.map((g) => nameOf?.(g.personId) ?? tr("scope.confirm.aPerson"));
  const lead = who.length > 0 ? tr(count === 1 ? "scope.confirm.namedOne" : "scope.confirm.namedMany", { count, names: who.join(tr("org.listSep")) })
    : tr(count === 1 ? "scope.confirm.inviteOne" : "scope.confirm.inviteMany", { count });
  return (
    // [automapal-orcie-fe-3] QA-1 of 1321: a group named by its question, like InlineConfirm; Escape is its Cancel (taken but
    // doing nothing while busy, so the org form doesn't close under it), and "Working on it" is said while the resend is out.
    <div className="confirm-card" data-testid="scope-confirm" role="group" aria-labelledby={id}
      onKeyDown={(e) => { if (e.key !== "Escape" || e.defaultPrevented) return; e.preventDefault(); e.stopPropagation(); if (!busy) onCancel(); }}>
      <div className="confirm-text" role="alert" id={id} data-testid="scope-confirm-text">
        <p>{lead} {tr("scope.confirm.why")}</p>
        <ul className="org-confirm-list" data-testid="scope-confirm-agents">{view.agents.map((a) => <li key={a.id}>{a.name}</li>)}</ul>
      </div>
      <div className="modal-actions">
        <button type="button" data-testid="scope-confirm-no" aria-disabled={busy} onClick={() => { if (!busy) onCancel(); }}>{tr("common.cancel")}</button>
        <button type="button" className="primary" data-testid="scope-confirm-yes" aria-disabled={busy} onClick={() => { if (!busy) onConfirm(); }}>{tr("scope.confirm.yes")}</button>
      </div>
      <span className="sr-only" role="status" data-testid="scope-confirm-status">{busy ? tr("common.confirm.busy") : ""}</span>
    </div>
  );
}
