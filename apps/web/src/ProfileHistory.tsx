// #576 autonomous mode: an agent's applied prompt/runbook versions with revert, and the held self-edit proposals the owner
// approves or rejects. History text is plain text, never markup; every word comes from the catalogs.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import type { HeldProposal, ProfileVersion, SelfEditField } from "./contract";
import { formatDate } from "./i18n/dates";
import { t as tKey, useT } from "./i18n";
import { forbiddenText } from "./notEncrypted";
import { closeOnEscape } from "./detailsEscape";

const when = (iso: string) => formatDate(iso, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
type Target = { readonly field?: SelfEditField; readonly runbook?: string };

function targetLabel(tr: ReturnType<typeof useT>, target: Target): string {
  if (target.field === "instructions") return tr("profile.field.instructions.label");
  if (target.field === "skills") return tr("profile.field.skills.label");
  return tr("profile.history.runbook", { name: target.runbook ?? "" });
}

/** A failed revert, in the page's own words. */
export function revertErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "bad_version" || e.status === 404) return tKey("profile.history.err.badVersion");
    if (e.code === "bad_revert" || e.status === 400) return tKey("profile.history.err.badRevert");
    if (e.status === 403 || e.status === 401) return forbiddenText(e);
  }
  return tKey("profile.history.err.revert");
}

/** A failed approve/reject, in the page's own words. */
export function proposalErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "proposal_stale") return tKey("proposals.err.stale");
    if (e.code === "proposal_decided") return tKey("proposals.err.decided");
    if (e.code === "proposal_missing" || e.status === 404) return tKey("proposals.err.missing");
    if (e.status === 403 || e.status === 401) return forbiddenText(e);
  }
  return tKey("proposals.err.generic");
}

/** The server refused a manager's reject because the member cannot post (D125 `cannot_send`): the page turns read-only. */
export function isCannotSend(e: unknown): boolean {
  return e instanceof ApiError && e.status === 403 && e.code === "cannot_send";
}

export function ProfileHistory({ api, agentId, proposalChanges = 0, onSignedOut, onApplied, manager = false, readOnly = false }: {
  api: Api; agentId: string; onSignedOut: () => void;
  /** #1324 [automapal-orcie-fe-2]: a member who manages this agent (D125). They read history and proposals and may reject a
   *  held proposal; approve and revert stay the owner's, so those buttons are not shown. */
  manager?: boolean;
  /** The member cannot post (canSend false): nothing here is offered, the page says why. */
  readOnly?: boolean;
  /** Bumps on every `proposal` stream event for this agent; the held list refetches without a reload. */
  proposalChanges?: number;
  /** A revert or approval changed the profile text (field set) or only history; the owner page reloads and clears stale copies. */
  onApplied?: ((version: ProfileVersion) => void | Promise<void>) | undefined;
}) {
  const tr = useT();
  // #224 [automapal-orcie-frontend]: heading ids from useId, so two panels on one page never share them.
  const heldTitle = useId(), versionsTitle = useId(), panelId = useId();
  const [versions, setVersions] = useState<ProfileVersion[] | null | undefined>(null); // null loading; undefined failed
  const [held, setHeld] = useState<HeldProposal[] | null | undefined>(null);
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  // #258 [automapal-orcie-frontend]: the buttons stay focusable while one works (aria-disabled); this ref makes a second press a
  // no-op before React re-renders, and `errorFor` is the button the last refusal is about, so it is described by it.
  const busyNow = useRef(false);
  const [errorFor, setErrorFor] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  // A reject refused with 403 cannot_send turns the page read-only too, the same as a member who arrived without send rights.
  const [refusedSend, setRefusedSend] = useState(false);
  const viewOnly = manager && (readOnly || refusedSend);
  const signedOut = useRef(onSignedOut); signedOut.current = onSignedOut;
  const applied = useRef(onApplied); applied.current = onApplied;
  // [automapal-orcie-fe] An approve or reject removes its row (and a revert re-renders the list), so focus could fall to <body>;
  // once it settles, focus moves to the notice or the error that says what happened.
  const focusNext = useRef<"note" | "error" | undefined>(undefined);
  const noteEl = useRef<HTMLParagraphElement>(null), errorEl = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (focusNext.current === undefined || busy !== undefined) return;
    const el = focusNext.current === "note" ? noteEl.current : errorEl.current;
    if (el) { focusNext.current = undefined; el.focus(); }
  });

  const loadHistory = useCallback(async (showLoading = false) => {
    if (showLoading) setVersions(null);
    try { setVersions(await api.profileHistory(agentId)); }
    catch (e) { if (e instanceof SignedOutError) { signedOut.current(); return; } setVersions(undefined); }
  }, [api, agentId]);
  const loadProposals = useCallback(async (showLoading = false) => {
    if (showLoading) setHeld(null);
    try { setHeld(await api.proposals(agentId, "held")); }
    catch (e) { if (e instanceof SignedOutError) { signedOut.current(); return; } setHeld(undefined); }
  }, [api, agentId]);
  useEffect(() => { void loadHistory(true); void loadProposals(true); }, [loadHistory, loadProposals]);
  const firstChanges = useRef(proposalChanges);
  useEffect(() => { if (proposalChanges !== firstChanges.current) { firstChanges.current = proposalChanges; void loadProposals(); void loadHistory(); } }, [proposalChanges, loadProposals, loadHistory]);

  async function revert(v: number) {
    if (busyNow.current) return;
    busyNow.current = true;
    setBusy(`revert-${v}`); setError(undefined); setErrorFor(undefined); setNotice(undefined);
    try {
      const version = await api.revertProfile(agentId, v);
      setNotice(tr("profile.history.reverted", { v })); focusNext.current = "note";
      await Promise.all([loadHistory(), loadProposals()]);
      try { await applied.current?.(version); } catch { /* the revert itself succeeded; a refresh failure shows on the page */ }
    } catch (e) {
      if (e instanceof SignedOutError) { signedOut.current(); return; }
      setError(revertErrorText(e)); setErrorFor(`revert-${v}`); focusNext.current = "error";
    } finally { busyNow.current = false; setBusy(undefined); }
  }
  async function decide(p: HeldProposal, action: "approve" | "reject") {
    if (busyNow.current) return;
    busyNow.current = true;
    setBusy(`${action}-${p.id}`); setError(undefined); setErrorFor(undefined); setNotice(undefined);
    try {
      if (action === "approve") {
        const r = await api.approveProposal(agentId, p.id);
        setNotice(tr("proposals.approved")); focusNext.current = "note";
        await Promise.all([loadHistory(), loadProposals()]);
        try { await applied.current?.(r.version); } catch { /* the approval itself succeeded */ }
      } else {
        await api.rejectProposal(agentId, p.id);
        setNotice(tr("proposals.rejected")); focusNext.current = "note";
        await loadProposals();
      }
    } catch (e) {
      if (e instanceof SignedOutError) { signedOut.current(); return; }
      if (manager && isCannotSend(e)) { setRefusedSend(true); focusNext.current = "note"; return; }
      setError(proposalErrorText(e)); setErrorFor(`${action}-${p.id}`); focusNext.current = "error";
    } finally { busyNow.current = false; setBusy(undefined); }
  }

  const errorId = `${panelId}-error`;
  /** What describes a button: its row's head (if any) and the refusal that is about it. */
  const why = (key: string, head?: string) => [head ?? "", error && errorFor === key ? errorId : ""].filter(Boolean).join(" ") || undefined;
  const working = busy?.startsWith("approve-") ? tr("proposals.approving") : busy?.startsWith("reject-") ? tr("proposals.rejecting")
    : busy !== undefined ? tr("profile.history.reverting") : "";

  return (
    <section className="self-edit-panel" data-testid="profile-history" aria-labelledby={`${panelId}-title`}>
      <h2 className="form-section" id={`${panelId}-title`}>{tr("profile.history.title")}</h2>
      <p className="hint">{tr(manager ? "profile.history.managerLead" : "profile.history.lead")}</p>
      <p className="sr-only" role="status" data-testid="profile-history-status">{working}</p>
      {viewOnly ? <p className="notice" role="status" data-testid="profile-history-readonly" ref={noteEl} tabIndex={-1}>{tr("profile.history.readOnly")}</p> : null}
      {notice && !viewOnly ? <p className="notice" role="status" data-testid="profile-history-note" ref={noteEl} tabIndex={-1}>{notice}</p> : null}
      {error ? <p className="error" role="alert" id={errorId} data-testid="profile-history-action-error" ref={errorEl} tabIndex={-1}>{error}</p> : null}

      <section className="self-edit-sub" data-testid="held-proposals" aria-labelledby={heldTitle}>
        <h3 id={heldTitle}>{tr("proposals.title")}</h3>
        <p className="hint">{tr(manager ? "proposals.managerLead" : "proposals.lead")}</p>
        {held === null ? <p className="hint" role="status" data-testid="held-proposals-loading">{tr("proposals.loading")}</p>
          : held === undefined ? <p className="error" role="alert" data-testid="held-proposals-error"><span id={`${heldTitle}-failed`}>{tr("proposals.failed")}</span>{" "}
            <button type="button" className="link" data-testid="held-proposals-retry" aria-describedby={`${heldTitle}-failed`} onClick={() => void loadProposals(true)}>{tr("common.retry")}</button></p>
          : held.length === 0 ? <p className="hint" data-testid="held-proposals-empty">{tr("proposals.empty")}</p>
          : (
            <ul className="self-edit-list" data-testid="held-proposal-list">
              {held.map((p, i) => (
                <li key={p.id} className="self-edit-row" data-testid="held-proposal" data-id={p.id} data-reason={p.reason}>
                  {/* #224: every row's buttons read "Approve"/"Reject"; the row's head (what, why, when) tells them apart. */}
                  <div className="self-edit-head" id={`${heldTitle}-${i}`}>
                    <b>{targetLabel(tr, p)}</b>
                    <span className="tag" data-testid="held-proposal-reason">{tr(p.reason === "member_input" ? "proposals.reason.member_input" : "proposals.reason.tainted")}</span>
                    <time dateTime={p.createdAt}>{when(p.createdAt)}</time>
                  </div>
                  {/* #457 [automapal-orcie-fe-4]: every "View the change" reads the same; the row's head says which change it opens. */}
                  <details className="self-edit-details" onKeyDown={closeOnEscape}>
                    <summary data-testid="held-proposal-details" aria-describedby={`${heldTitle}-${i}`}>{tr("profile.history.details")}</summary>
                    <div className="self-edit-diff">
                      <div><span>{tr("profile.history.before")}</span><pre data-testid="held-proposal-from">{p.from === null ? tr("profile.history.none") : p.from}</pre></div>
                      <div><span>{tr("profile.history.after")}</span><pre data-testid="held-proposal-to">{p.to === null ? tr("profile.history.none") : p.to}</pre></div>
                    </div>
                  </details>
                  {viewOnly ? null : <div className="row self-edit-actions">
                    {manager ? null : <button type="button" data-testid="held-proposal-approve" data-id={p.id} aria-describedby={why(`approve-${p.id}`, `${heldTitle}-${i}`)} aria-disabled={busy !== undefined || undefined} onClick={() => void decide(p, "approve")}>
                      {busy === `approve-${p.id}` ? tr("proposals.approving") : tr("proposals.approve")}
                    </button>}
                    <button type="button" className="danger" data-testid="held-proposal-reject" data-id={p.id} aria-describedby={why(`reject-${p.id}`, `${heldTitle}-${i}`)} aria-disabled={busy !== undefined || undefined} onClick={() => void decide(p, "reject")}>
                      {busy === `reject-${p.id}` ? tr("proposals.rejecting") : tr("proposals.reject")}
                    </button>
                  </div>}
                </li>
              ))}
            </ul>
          )}
      </section>

      <section className="self-edit-sub" data-testid="profile-versions" aria-labelledby={versionsTitle}>
        <h3 id={versionsTitle}>{tr("profile.history.versions")}</h3>
        {versions === null ? <p className="hint" role="status" data-testid="profile-history-loading">{tr("profile.history.loading")}</p>
          : versions === undefined ? <p className="error" role="alert" data-testid="profile-history-error"><span id={`${versionsTitle}-failed`}>{tr("profile.history.failed")}</span>{" "}
            <button type="button" className="link" data-testid="profile-history-retry" aria-describedby={`${versionsTitle}-failed`} onClick={() => void loadHistory(true)}>{tr("common.retry")}</button></p>
          : versions.length === 0 ? <p className="hint" data-testid="profile-history-empty">{tr("profile.history.empty")}</p>
          : (
            <ul className="self-edit-list" data-testid="profile-version-list">
              {versions.map((v) => (
                <li key={v.v} className="self-edit-row" data-testid="profile-version" data-v={v.v} data-by={v.by}>
                  <div className="self-edit-head" id={`${versionsTitle}-v${v.v}`}>
                    <b>{tr("profile.history.version", { v: v.v })}</b>
                    <span>{targetLabel(tr, v)}</span>
                    <span className="hint">{tr("profile.history.by", { by: tr(v.by === "agent" ? "profile.history.by.agent" : "profile.history.by.owner") })}</span>
                    <time dateTime={v.at}>{when(v.at)}</time>
                    {v.revertOf !== undefined ? <span className="hint">{tr("profile.history.revertOf", { v: v.revertOf })}</span> : null}
                  </div>
                  <details className="self-edit-details" onKeyDown={closeOnEscape}>
                    <summary data-testid="profile-version-details" aria-describedby={`${versionsTitle}-v${v.v}`}>{tr("profile.history.details")}</summary>
                    <div className="self-edit-diff">
                      <div><span>{tr("profile.history.before")}</span><pre data-testid="profile-version-from">{v.from === null ? tr("profile.history.none") : v.from}</pre></div>
                      <div><span>{tr("profile.history.after")}</span><pre data-testid="profile-version-to">{v.to === null ? tr("profile.history.none") : v.to}</pre></div>
                    </div>
                  </details>
                  {manager ? null : <div className="row self-edit-actions">
                    <button type="button" data-testid="profile-revert" data-v={v.v} aria-disabled={busy !== undefined || undefined} aria-describedby={why(`revert-${v.v}`)}
                      aria-label={tr("profile.history.revertAria", { v: v.v })} onClick={() => void revert(v.v)}>
                      {busy === `revert-${v.v}` ? tr("profile.history.reverting") : tr("profile.history.revert")}
                    </button>
                  </div>}
                </li>
              ))}
            </ul>
          )}
      </section>
    </section>
  );
}
