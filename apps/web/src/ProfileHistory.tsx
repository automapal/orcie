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

export function ProfileHistory({ api, agentId, proposalChanges = 0, onSignedOut, onApplied }: {
  api: Api; agentId: string; onSignedOut: () => void;
  /** Bumps on every `proposal` stream event for this agent; the held list refetches without a reload. */
  proposalChanges?: number;
  /** A revert or approval changed the profile text (field set) or only history; the owner page reloads and clears stale copies. */
  onApplied?: ((version: ProfileVersion) => void | Promise<void>) | undefined;
}) {
  const tr = useT();
  // #224 [automapal-orcie-frontend]: heading ids from useId, so two panels on one page never share them.
  const heldTitle = useId(), versionsTitle = useId();
  const [versions, setVersions] = useState<ProfileVersion[] | null | undefined>(null); // null loading; undefined failed
  const [held, setHeld] = useState<HeldProposal[] | null | undefined>(null);
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const signedOut = useRef(onSignedOut); signedOut.current = onSignedOut;
  const applied = useRef(onApplied); applied.current = onApplied;
  // [automapal-orcie-fe] An approve, reject or revert disables every button (and approve/reject remove the row), so focus would
  // fall to <body>; once it settles, focus moves to the notice or the error that says what happened.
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
    if (busy !== undefined) return;
    setBusy(`revert-${v}`); setError(undefined); setNotice(undefined);
    try {
      const version = await api.revertProfile(agentId, v);
      setNotice(tr("profile.history.reverted", { v })); focusNext.current = "note";
      await Promise.all([loadHistory(), loadProposals()]);
      try { await applied.current?.(version); } catch { /* the revert itself succeeded; a refresh failure shows on the page */ }
    } catch (e) {
      if (e instanceof SignedOutError) { signedOut.current(); return; }
      setError(revertErrorText(e)); focusNext.current = "error";
    } finally { setBusy(undefined); }
  }
  async function decide(p: HeldProposal, action: "approve" | "reject") {
    if (busy !== undefined) return;
    setBusy(`${action}-${p.id}`); setError(undefined); setNotice(undefined);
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
      setError(proposalErrorText(e)); focusNext.current = "error";
    } finally { setBusy(undefined); }
  }

  return (
    <section className="self-edit-panel" data-testid="profile-history" aria-label={tr("profile.history.title")}>
      <h2 className="form-section">{tr("profile.history.title")}</h2>
      <p className="hint">{tr("profile.history.lead")}</p>
      {notice ? <p className="notice" role="status" data-testid="profile-history-note" ref={noteEl} tabIndex={-1}>{notice}</p> : null}
      {error ? <p className="error" role="alert" data-testid="profile-history-action-error" ref={errorEl} tabIndex={-1}>{error}</p> : null}

      <section className="self-edit-sub" data-testid="held-proposals" aria-labelledby={heldTitle}>
        <h3 id={heldTitle}>{tr("proposals.title")}</h3>
        <p className="hint">{tr("proposals.lead")}</p>
        {held === null ? <p className="hint" role="status" data-testid="held-proposals-loading">{tr("proposals.loading")}</p>
          : held === undefined ? <p className="error" role="alert" data-testid="held-proposals-error">{tr("proposals.failed")}</p>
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
                  <details className="self-edit-details" onKeyDown={closeOnEscape}>
                    <summary>{tr("profile.history.details")}</summary>
                    <div className="self-edit-diff">
                      <div><span>{tr("profile.history.before")}</span><pre data-testid="held-proposal-from">{p.from === null ? tr("profile.history.none") : p.from}</pre></div>
                      <div><span>{tr("profile.history.after")}</span><pre data-testid="held-proposal-to">{p.to === null ? tr("profile.history.none") : p.to}</pre></div>
                    </div>
                  </details>
                  <div className="row self-edit-actions">
                    <button type="button" data-testid="held-proposal-approve" data-id={p.id} aria-describedby={`${heldTitle}-${i}`} disabled={busy !== undefined} onClick={() => void decide(p, "approve")}>
                      {busy === `approve-${p.id}` ? tr("proposals.approving") : tr("proposals.approve")}
                    </button>
                    <button type="button" className="danger" data-testid="held-proposal-reject" data-id={p.id} aria-describedby={`${heldTitle}-${i}`} disabled={busy !== undefined} onClick={() => void decide(p, "reject")}>
                      {busy === `reject-${p.id}` ? tr("proposals.rejecting") : tr("proposals.reject")}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
      </section>

      <section className="self-edit-sub" data-testid="profile-versions" aria-labelledby={versionsTitle}>
        <h3 id={versionsTitle}>{tr("profile.history.versions")}</h3>
        {versions === null ? <p className="hint" role="status" data-testid="profile-history-loading">{tr("profile.history.loading")}</p>
          : versions === undefined ? <p className="error" role="alert" data-testid="profile-history-error">{tr("profile.history.failed")}</p>
          : versions.length === 0 ? <p className="hint" data-testid="profile-history-empty">{tr("profile.history.empty")}</p>
          : (
            <ul className="self-edit-list" data-testid="profile-version-list">
              {versions.map((v) => (
                <li key={v.v} className="self-edit-row" data-testid="profile-version" data-v={v.v} data-by={v.by}>
                  <div className="self-edit-head">
                    <b>{tr("profile.history.version", { v: v.v })}</b>
                    <span>{targetLabel(tr, v)}</span>
                    <span className="hint">{tr("profile.history.by", { by: tr(v.by === "agent" ? "profile.history.by.agent" : "profile.history.by.owner") })}</span>
                    <time dateTime={v.at}>{when(v.at)}</time>
                    {v.revertOf !== undefined ? <span className="hint">{tr("profile.history.revertOf", { v: v.revertOf })}</span> : null}
                  </div>
                  <details className="self-edit-details" onKeyDown={closeOnEscape}>
                    <summary>{tr("profile.history.details")}</summary>
                    <div className="self-edit-diff">
                      <div><span>{tr("profile.history.before")}</span><pre data-testid="profile-version-from">{v.from === null ? tr("profile.history.none") : v.from}</pre></div>
                      <div><span>{tr("profile.history.after")}</span><pre data-testid="profile-version-to">{v.to === null ? tr("profile.history.none") : v.to}</pre></div>
                    </div>
                  </details>
                  <div className="row self-edit-actions">
                    <button type="button" data-testid="profile-revert" data-v={v.v} disabled={busy !== undefined}
                      aria-label={tr("profile.history.revertAria", { v: v.v })} onClick={() => void revert(v.v)}>
                      {busy === `revert-${v.v}` ? tr("profile.history.reverting") : tr("profile.history.revert")}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
      </section>
    </section>
  );
}
