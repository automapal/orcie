// C3 (D82; docs/design/c3-shared-agents.md), the owner's half: an agent's one total for all peers' turns. Q200 (D3667) took out
// the per-peer share rows [automapal-orcie-fe-3]. Shown only when GET /api/session has features.sharedAgents; the callers check it, and
// nothing here is mounted otherwise. Every refusal text is written here; the server's words are never shown.
// Author: automapal-orcie-fe-2.
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import { SHARED_AGENT_LIMITS } from "./contract";
import { forbiddenText, tryAgainText } from "./notEncrypted";
import { t, useT } from "./i18n";
import { useFocusAfter } from "./focusAfter";

/** The words for a refused share or budget write. `max` is the top of the percent range that field takes. */
export function shareErrorText(e: unknown, max = 100): string {
  if (e instanceof ApiError) {
    if (e.code === "peer_not_active") return t("peerShare.err.notActive");
    if (e.code === "2fa_required") return t("peerShare.err.twoStep");
    if (e.status === 400) return t("peerShare.err.pct", { max: String(max) });
    if (e.status === 404) return t("peerShare.err.gone");
    if (e.status === 403) return forbiddenText(e);
  }
  return tryAgainText(e);
}

/** "" or a whole number in 1..max; anything else is undefined (not sendable). */
function pctOf(s: string, max: number): number | undefined {
  const v = s.trim();
  if (!/^[0-9]{1,3}$/.test(v)) return undefined;
  const n = Number(v);
  return n >= 1 && n <= max ? n : undefined;
}

/** The agent's profile: one total for all peers' turns together, in percent of its daily budget (1..99). */
export function PeerBudgetField({ api, agentId, onSignedOut }: { api: Api; agentId: string; onSignedOut?: () => void }) {
  const tr = useT();
  const max = SHARED_AGENT_LIMITS.peerBudgetTotalPctMax;
  const [saved, setSaved] = useState<number | undefined>(undefined);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);
  const [note, setNote] = useState(false);
  const [busy, setBusy] = useState(false);
  const running = useRef(false); // #388: a second Save (or Enter) before the busy re-render is ignored
  const errorId = `peer-budget-error-${agentId}`;
  const box = useRef<HTMLDivElement>(null);
  const focusAfter = useFocusAfter(box);
  const fail = useCallback((e: unknown) => { if (e instanceof SignedOutError) onSignedOut?.(); else setError(shareErrorText(e, max)); }, [onSignedOut, max]);
  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => api.peerBudget(agentId)).then((v) => {
      if (!live) return;
      const n = v?.totalPct ?? SHARED_AGENT_LIMITS.peerBudgetTotalPctDefault;
      setSaved(n); setDraft(String(n));
    }, (e) => { if (live) fail(e); });
    return () => { live = false; };
  }, [api, agentId, fail]);
  const pct = pctOf(draft, max);
  // A div, not a form: it sits inside the profile form and saves on its own (PUT /api/agents/:id/peer-budget).
  async function save() {
    if (pct === undefined || pct === saved || running.current) return;
    running.current = true;
    focusAfter({ testid: "peer-budget-input" }); // #198: the box and Save are disabled while saving; focus comes back to the box
    setBusy(true); setError(undefined); setNote(false);
    try { const v = await api.setPeerBudget(agentId, pct); const n = v?.totalPct ?? pct; setSaved(n); setDraft(String(n)); setNote(true); }
    catch (err) { fail(err); }
    finally { running.current = false; setBusy(false); }
  }
  if (saved === undefined && !error) return null;
  return (
    <div className="peer-budget" data-testid="peer-budget" ref={box}>
      <label htmlFor={`peer-budget-${agentId}`}>{tr("peerBudget.label")}</label>
      <div className="peer-budget-row">
        <input id={`peer-budget-${agentId}`} type="text" inputMode="numeric" data-testid="peer-budget-input" value={draft} maxLength={2} size={3} disabled={saved === undefined}
          readOnly={busy} aria-disabled={busy || undefined} aria-invalid={pct === undefined}
          aria-describedby={[pct === undefined && saved !== undefined ? `peer-budget-bad-${agentId}` : "", error ? errorId : ""].filter(Boolean).join(" ") || undefined}
          onChange={(e) => { if (busy) return; setDraft(e.target.value); setNote(false); }}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void save(); } }} />
        <span aria-hidden="true">%</span>
        {/* #388 [automapal-orcie-fe-3]: aria-disabled while saving (it keeps focus); disabled only when there's nothing to save. */}
        <button type="button" data-testid="peer-budget-save" onClick={() => void save()} aria-disabled={busy} disabled={!busy && (pct === undefined || pct === saved)}>{tr("peerShare.save")}</button>
      </div>
      <p className="hint">{tr("peerBudget.hint")}</p>
      {pct === undefined && saved !== undefined ? <p className="error" id={`peer-budget-bad-${agentId}`} data-testid="peer-budget-bad">{tr("peerShare.err.pct", { max: String(max) })}</p> : null}
      {/* #388: the live region stays in the page, so "Saved." is read when it is filled in, not only when it appears. */}
      <div role="status">{note ? <p className="admin-ok" data-testid="peer-budget-saved">{tr("peerBudget.saved")}</p> : null}</div>
      {error ? <p className="error" role="alert" id={errorId} data-testid="peer-budget-error">{error}</p> : null}
    </div>
  );
}
