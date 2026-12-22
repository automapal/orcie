// #576 autonomous mode: the owner's view and editor for an agent's named markdown runbooks. Every word comes from the catalogs.
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import { RUNBOOK_LIMITS, isRunbookName, runbookBytes, type RunbookSummary } from "./contract";
import { formatDate } from "./i18n/dates";
import { t as tKey, useT } from "./i18n";
import { forbiddenText } from "./notEncrypted";

const when = (iso: string) => formatDate(iso, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** Refusals of the runbook routes, in the page's own words (never the server's text). */
export function runbookErrorText(e: unknown, action: "load" | "save" | "delete" = "save"): string {
  if (e instanceof ApiError) {
    if (e.code === "bad_runbook") return tKey("runbooks.err.name");
    if (e.code === "runbook_too_big" || e.status === 413) return tKey("runbooks.err.tooBig", { max: RUNBOOK_LIMITS.bytes });
    if (e.code === "runbook_limit" || (e.status === 409 && action === "save")) return tKey("runbooks.err.limit", { max: RUNBOOK_LIMITS.perAgent });
    if (e.code === "runbook_missing" || e.status === 404) return tKey("runbooks.err.missing");
    if (e.status === 403 || e.status === 401) return forbiddenText(e);
    if (e.status === 400) return tKey("runbooks.err.bad");
  }
  return tKey(action === "load" ? "runbooks.err.load" : action === "delete" ? "runbooks.err.delete" : "runbooks.err.save");
}

interface Draft { readonly name: string; readonly text: string; readonly existing: boolean }

export function RunbooksPanel({ api, agentId, name, onSignedOut }: { api: Api; agentId: string; name: string; onSignedOut: () => void }) {
  const tr = useT();
  const [list, setList] = useState<RunbookSummary[] | null | undefined>(null); // null loading; undefined failed
  const [draft, setDraft] = useState<Draft | undefined>(undefined);
  const [opening, setOpening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const nameInput = useRef<HTMLInputElement>(null);
  const signedOut = useRef(onSignedOut); signedOut.current = onSignedOut;

  const loadList = useCallback(async () => {
    setError(undefined);
    try { setList(await api.runbooks(agentId)); }
    catch (e) {
      if (e instanceof SignedOutError) { signedOut.current(); return; }
      setList(undefined);
    }
  }, [api, agentId]);
  useEffect(() => { void loadList(); }, [loadList]);
  useEffect(() => { if (draft && !draft.existing) nameInput.current?.focus(); }, [draft?.existing]); // eslint-disable-line react-hooks/exhaustive-deps

  function startNew() {
    setDraft({ name: "", text: "", existing: false }); setConfirmDelete(false); setError(undefined); setNotice(undefined); setOpening(false);
  }
  async function openRunbook(runbookName: string) {
    setDraft({ name: runbookName, text: "", existing: true }); setConfirmDelete(false); setError(undefined); setNotice(undefined); setOpening(true);
    try {
      const r = await api.runbook(agentId, runbookName);
      setDraft({ name: r.name, text: r.text, existing: true });
    } catch (e) {
      if (e instanceof SignedOutError) { signedOut.current(); return; }
      setDraft(undefined); setError(runbookErrorText(e, "load"));
    } finally { setOpening(false); }
  }
  function closeEditor() { setDraft(undefined); setConfirmDelete(false); setError(undefined); }
  async function save() {
    if (!draft || busy || opening) return;
    const runbookName = draft.name.trim();
    if (!isRunbookName(runbookName)) { setError(tr("runbooks.err.name")); return; }
    if (runbookBytes(draft.text) > RUNBOOK_LIMITS.bytes) { setError(tr("runbooks.err.tooBig", { max: RUNBOOK_LIMITS.bytes })); return; }
    if (!draft.existing && list && !list.some((r) => r.name === runbookName) && list.length >= RUNBOOK_LIMITS.perAgent) { setError(tr("runbooks.err.limit", { max: RUNBOOK_LIMITS.perAgent })); return; }
    setBusy(true); setError(undefined); setNotice(undefined);
    try {
      const saved = await api.saveRunbook(agentId, runbookName, draft.text);
      setDraft({ name: saved.name, text: saved.text, existing: true });
      setNotice(tr("runbooks.saved"));
      setList((cur) => [...(cur ?? []).filter((r) => r.name !== saved.name), { name: saved.name, bytes: saved.bytes, updatedAt: saved.updatedAt }].sort((a, b) => a.name.localeCompare(b.name)));
    } catch (e) {
      if (e instanceof SignedOutError) { signedOut.current(); return; }
      setError(runbookErrorText(e, "save"));
    } finally { setBusy(false); }
  }
  async function remove() {
    if (!draft || !draft.existing || busy) return;
    setBusy(true); setError(undefined); setNotice(undefined);
    try {
      const runbookName = draft.name;
      await api.deleteRunbook(agentId, runbookName);
      setList((cur) => (cur ?? []).filter((r) => r.name !== runbookName));
      setDraft(undefined); setConfirmDelete(false); setNotice(tr("runbooks.deleted"));
    } catch (e) {
      if (e instanceof SignedOutError) { signedOut.current(); return; }
      setError(runbookErrorText(e, "delete"));
    } finally { setBusy(false); }
  }

  const bytes = draft ? runbookBytes(draft.text) : 0;
  const tooBig = bytes > RUNBOOK_LIMITS.bytes;
  const badName = draft ? (draft.existing || isRunbookName(draft.name.trim())) : false;
  return (
    <section className="self-edit-panel" data-testid="runbooks-panel" aria-label={tr("runbooks.listLabel", { name })}>
      <h2 className="form-section">{tr("runbooks.title")}</h2>
      <p className="hint">{tr("runbooks.lead", { name, max: RUNBOOK_LIMITS.perAgent, kb: RUNBOOK_LIMITS.bytes / 1024 })}</p>
      {notice ? <p className="notice" role="status" data-testid="runbooks-note">{notice}</p> : null}
      {error ? <p className="error" role="alert" data-testid="runbooks-error">{error}</p> : null}
      {list === null ? <p className="hint" data-testid="runbooks-loading">{tr("runbooks.loading")}</p>
        : list === undefined ? <p className="error" role="alert" data-testid="runbooks-load-error">{tr("runbooks.err.load")}</p>
        : list.length === 0 && !draft ? <p className="hint" data-testid="runbooks-empty">{tr("runbooks.empty", { name })}</p>
        : (
          <ul className="self-edit-list" aria-label={tr("runbooks.listLabel", { name })} data-testid="runbooks-list">
            {list.map((r) => (
              <li key={r.name} className="self-edit-row runbook-row" data-testid="runbook-row" data-name={r.name}>
                <span className="runbook-row-main">
                  <button type="button" className="link" data-testid="runbook-open" onClick={() => void openRunbook(r.name)}>{r.name}</button>
                  <span className="hint">{tr("runbooks.bytes", { bytes: r.bytes })} · {tr("runbooks.updated", { when: when(r.updatedAt) })}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      {list !== undefined ? (
        <div className="row">
          <button type="button" data-testid="runbook-new" onClick={startNew}>{tr("runbooks.new")}</button>
        </div>
      ) : null}
      {draft ? (
        <section className="self-edit-editor" data-testid="runbook-editor" aria-label={draft.existing ? tr("runbooks.editLabel", { name: draft.name }) : tr("runbooks.newTitle")}>
          <h3>{draft.existing ? draft.name : tr("runbooks.newTitle")}</h3>
          {opening ? <p className="hint" data-testid="runbook-loading">{tr("runbooks.loading")}</p> : (
            <>
              {!draft.existing ? (
                <label className="profile-field">
                  <span className="label-row">{tr("runbooks.name")}</span>
                  <input ref={nameInput} data-testid="runbook-name" value={draft.name} maxLength={RUNBOOK_LIMITS.nameMax} placeholder={tr("runbooks.namePh")}
                    autoComplete="off" spellCheck={false} aria-invalid={!badName || undefined} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
                  <span className="hint">{tr("runbooks.nameHint")}</span>
                </label>
              ) : null}
              <label className="profile-field">
                <span className="label-row">{tr("runbooks.text")} <span className="counter" data-testid="runbook-bytes" data-over={tooBig ? "true" : "false"}>{tr("runbooks.bytesCount", { bytes, max: RUNBOOK_LIMITS.bytes })}</span></span>
                <textarea data-testid="runbook-text" rows={10} value={draft.text} placeholder={tr("runbooks.textPh")} spellCheck={false} aria-invalid={tooBig || undefined}
                  onChange={(e) => setDraft({ ...draft, text: e.target.value })} />
              </label>
              <div className="actions self-edit-actions">
                <button type="button" data-testid="runbook-save" disabled={busy || tooBig || !badName} onClick={() => void save()}>{busy ? tr("runbooks.saving") : tr("runbooks.save")}</button>
                <button type="button" data-testid="runbook-cancel" disabled={busy} onClick={closeEditor}>{tr("common.cancel")}</button>
                {draft.existing && !confirmDelete ? <button type="button" className="danger" data-testid="runbook-delete" disabled={busy} onClick={() => setConfirmDelete(true)}>{tr("runbooks.delete")}</button> : null}
              </div>
              {draft.existing && confirmDelete ? (
                <div className="provider-confirm" role="alertdialog" aria-label={tr("runbooks.deleteAsk", { name: draft.name })} data-testid="runbook-delete-ask">
                  <p>{tr("runbooks.deleteAsk", { name: draft.name })}</p>
                  <div className="row">
                    <button type="button" data-testid="runbook-delete-cancel" disabled={busy} onClick={() => setConfirmDelete(false)}>{tr("common.cancel")}</button>
                    <button type="button" className="danger" data-testid="runbook-delete-confirm" disabled={busy} onClick={() => void remove()}>{busy ? tr("runbooks.deleting") : tr("runbooks.deleteConfirm")}</button>
                  </div>
                </div>
              ) : null}
            </>
          )}
        </section>
      ) : null}
    </section>
  );
}
