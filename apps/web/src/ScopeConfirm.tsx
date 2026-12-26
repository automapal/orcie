// D153 slice 2 [automapal-orcie-fe-2]: the confirm a 409 `scope_confirm` asks for. It names the agents a scoped owner would
// gain and, for an edit or an agent move, who gains them; Confirm resends the same request with `confirmScope` = those ids.
import { ApiError, type ScopeConfirmView } from "./api";
import { useT } from "./i18n";

/** The checked `scope_confirm` body an error carries, if it is one. */
export function scopeConfirmOfError(err: unknown): ScopeConfirmView | undefined {
  return err instanceof ApiError && err.code === "scope_confirm" && err.extra?.scopeConfirm ? err.extra.scopeConfirm : undefined;
}
/** What Confirm sends back: exactly the ids the owner was shown. */
export const scopeIds = (v: ScopeConfirmView): string[] => v.agents.map((a) => a.id);

export function ScopeConfirm({ view, nameOf, busy, onConfirm, onCancel }: {
  view: ScopeConfirmView; nameOf?: ((personId: string) => string | undefined) | undefined; busy: boolean; onConfirm: () => void; onCancel: () => void;
}) {
  const tr = useT();
  const count = view.agents.length;
  const who = view.gains.map((g) => nameOf?.(g.personId) ?? tr("scope.confirm.aPerson"));
  const lead = who.length > 0 ? tr(count === 1 ? "scope.confirm.namedOne" : "scope.confirm.namedMany", { count, names: who.join(tr("org.listSep")) })
    : tr(count === 1 ? "scope.confirm.inviteOne" : "scope.confirm.inviteMany", { count });
  return (
    <div className="confirm-card" data-testid="scope-confirm">
      <div className="confirm-text" role="alert" data-testid="scope-confirm-text">
        <p>{lead} {tr("scope.confirm.why")}</p>
        <ul className="org-confirm-list" data-testid="scope-confirm-agents">{view.agents.map((a) => <li key={a.id}>{a.name}</li>)}</ul>
      </div>
      <div className="modal-actions">
        <button type="button" data-testid="scope-confirm-no" aria-disabled={busy} onClick={() => { if (!busy) onCancel(); }}>{tr("common.cancel")}</button>
        <button type="button" className="primary" data-testid="scope-confirm-yes" aria-disabled={busy} onClick={() => { if (!busy) onConfirm(); }}>{tr("scope.confirm.yes")}</button>
      </div>
    </div>
  );
}
