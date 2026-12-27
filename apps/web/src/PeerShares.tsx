// C3 (D82; docs/design/c3-shared-agents.md), the owner's half: which of my agents a paired peer may DM, each share's budget, and
// an agent's one total for all peers' turns. Shown only when GET /api/session has features.sharedAgents; the callers check it, and
// nothing here is mounted otherwise. Every refusal text is written here; the server's words are never shown.
// Author: automapal-orcie-fe-2.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { onEscape } from "./busy";
import { ApiError, SignedOutError, type Api } from "./api";
import { SHARED_AGENT_LIMITS, type OwnSharedAgent } from "./contract";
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

function ShareRow({ a, peerName, busy, why, onShare, onUnshare, onBudget }: {
  a: OwnSharedAgent; peerName: string; busy: boolean;
  /** #388: the error's id and the control it is about (the one pressed), for aria-describedby. */
  why?: { id: string; testid: string } | undefined;
  onShare: (pct: number) => void; onUnshare: () => void; onBudget: (pct: number) => void;
}) {
  const tr = useT();
  const [draft, setDraft] = useState(String(a.budgetPct));
  // The draft follows a newly saved budget, set during render: an effect also ran once after mount, late under load, and wiped a
  // number typed before it ran (the c3-share budget flake). [automapal-orcie-be-2]
  const [savedPct, setSavedPct] = useState(a.budgetPct);
  if (savedPct !== a.budgetPct) { setSavedPct(a.budgetPct); setDraft(String(a.budgetPct)); }
  const pct = pctOf(draft, 100);
  const changed = pct !== undefined && pct !== a.budgetPct;
  const whyOn = (testid: string) => (why?.testid === testid ? why.id : undefined);
  const bad = pct === undefined ? `share-budget-bad-${a.agentId}` : undefined;
  // #388 [automapal-orcie-fe-3]: every row's labels read the same ("Share with Studio", "Budget", "Save"), so each control's name
  // also carries the agent's; while saving, the box is read-only and Save aria-disabled (not disabled), so neither loses focus.
  return (
    <li className="share-row" data-testid="share-row" data-id={a.agentId}>
      <div className="share-who">
        <b data-testid="share-name">{a.name}</b>
        {a.role ? <span className="muted"> · {a.role}</span> : null}
      </div>
      <label className="share-toggle">
        {/* #858: aria-disabled while saving, so the box keeps keyboard focus; disabled only while the budget can't be sent. */}
        <input type="checkbox" data-testid="share-toggle" checked={a.shared} disabled={!a.shared && pct === undefined} aria-disabled={busy}
          aria-label={tr("peerShare.shareAgent", { peer: peerName, name: a.name })} aria-describedby={whyOn("share-toggle")}
          onChange={(e) => { if (busy) return; if (e.target.checked) { if (pct !== undefined) onShare(pct); } else onUnshare(); }} />
        {tr("peerShare.share", { peer: peerName })}
      </label>
      <label className="share-budget">{tr("peerShare.budget")}
        <input type="text" inputMode="numeric" data-testid="share-budget" value={draft} maxLength={3} size={4} readOnly={busy} aria-disabled={busy}
          aria-label={tr("peerShare.budgetFor", { name: a.name })} aria-invalid={pct === undefined}
          aria-describedby={[bad, whyOn("share-budget")].filter(Boolean).join(" ") || undefined} onChange={(e) => { if (!busy) setDraft(e.target.value); }} />
        %
      </label>
      {a.shared && changed ? <button type="button" data-testid="share-budget-save" aria-disabled={busy}
        aria-label={tr("peerShare.saveFor", { name: a.name })} aria-describedby={whyOn("share-budget")} onClick={() => { if (!busy) onBudget(pct); }}>{tr("peerShare.save")}</button> : null}
      {pct === undefined ? <span className="error" id={`share-budget-bad-${a.agentId}`} data-testid="share-budget-bad">{tr("peerShare.err.pct", { max: "100" })}</span> : null}
    </li>
  );
}

/** Settings → Connections, one active peer: share my agents with it. */
export function PeerSharesPanel({ api, peer, onClose, onSignedOut }: { api: Api; peer: { id: string; name: string }; onClose: () => void; onSignedOut: () => void }) {
  const tr = useT();
  const [agents, setAgents] = useState<readonly OwnSharedAgent[] | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState<string | undefined>(undefined);
  // #388 [automapal-orcie-fe-3]: the control a refusal is about (row + testid), and what the last change did, for the live region.
  const [from, setFrom] = useState<{ row: string; testid: string } | undefined>(undefined);
  const [done, setDone] = useState("");
  const errorId = `${useId()}-share-error`;

  const fail = useCallback((e: unknown) => { if (e instanceof SignedOutError) onSignedOut(); else setError(shareErrorText(e)); }, [onSignedOut]);
  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => api.ownSharedAgents(peer.id)).then((v) => { if (live) setAgents(v.agents); }, (e) => { if (live) { setAgents([]); fail(e); } });
    return () => { live = false; };
  }, [api, peer.id, fail]);

  const put = (row: OwnSharedAgent, next: OwnSharedAgent) => setAgents((list) => (list ?? []).map((x) => (x.agentId === row.agentId ? next : x)));
  // #198 [automapal-orcie-fe-4]: the row's controls are disabled while busy, so focus fell to the page; it goes back to the control used
  // (the budget box after Save, whose button then hides).
  const focusAfter = useFocusAfter();
  const running = useRef(false); // #858: a second press before the busy re-render is ignored
  async function run(row: OwnSharedAgent, f: () => Promise<OwnSharedAgent>, said: (next: OwnSharedAgent) => string, back = "share-toggle") {
    if (running.current) return;
    running.current = true;
    focusAfter({ testid: back, row: row.agentId, rowTestid: "share-row", rowAttr: "id" });
    setBusy(row.agentId); setError(undefined); setFrom(undefined); setDone("");
    try { const next = await f(); put(row, next); setDone(said(next)); } catch (e) { setFrom({ row: row.agentId, testid: back }); fail(e); } finally { running.current = false; setBusy(undefined); }
  }
  const share = (row: OwnSharedAgent, pct: number, back?: string) => run(row, async () => (await api.shareAgent(peer.id, row.agentId, pct)) ?? { ...row, shared: true, budgetPct: pct },
    (n) => tr(back ? "peerShare.budgetSaved" : "peerShare.shared", { name: row.name, peer: peer.name, pct: String(n.budgetPct) }), back);
  const unshare = (row: OwnSharedAgent) => run(row, async () => { await api.unshareAgent(peer.id, row.agentId); return { ...row, shared: false }; },
    () => tr("peerShare.unshared", { name: row.name, peer: peer.name }));
  // #388: Escape closes the panel as Close does (Pairing puts focus back on the row's button), but not while a change runs.
  const escape = onEscape(() => { if (!running.current) onClose(); });

  return (
    <div className="pair-panel share-panel" data-testid="share-panel" role="group" aria-label={tr("peerShare.aria", { peer: peer.name })}
      aria-describedby={error && !from ? errorId : undefined} onKeyDown={escape}>
      <h3>{tr("peerShare.title", { peer: peer.name })}</h3>
      <p className="admin-sub">{tr("peerShare.lead", { peer: peer.name, pct: String(SHARED_AGENT_LIMITS.peerBudgetPctDefault) })}</p>
      <p className="sr-only" role="status" data-testid="share-status">{done}</p>
      {error ? <p className="error" role="alert" id={errorId} data-testid="share-error">{error}</p> : null}
      {agents === undefined ? <p className="muted" data-testid="share-loading">{tr("peerShare.loading")}</p>
        : agents.length === 0 ? <p className="muted" data-testid="share-empty">{tr("peerShare.empty")}</p>
        : (
          <ul className="share-list" data-testid="share-list" aria-label={tr("peerShare.list")}>
            {agents.map((a) => <ShareRow key={a.agentId} a={a} peerName={peer.name} busy={busy === a.agentId}
              why={error && from?.row === a.agentId ? { id: errorId, testid: from.testid } : undefined}
              onShare={(pct) => void share(a, pct)} onUnshare={() => void unshare(a)} onBudget={(pct) => void share(a, pct, "share-budget")} />)}
          </ul>
        )}
      <div className="modal-actions"><button type="button" data-testid="share-close" onClick={onClose}>{tr("settings.pairing.close")}</button></div>
    </div>
  );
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
