// #576 autonomous mode: the owner's view and editor for an agent's named markdown runbooks. Every word comes from the catalogs.
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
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

/** `saved`: the text as last loaded or saved, so Escape knows whether closing would throw typed work away. */
interface Draft { readonly name: string; readonly text: string; readonly existing: boolean; readonly saved: string }

export function RunbooksPanel({ api, agentId, name, onSignedOut, readOnly = false }: {
  api: Api; agentId: string; name: string; onSignedOut: () => void;
  /** #1324 [automapal-orcie-fe-2]: a member who manages this agent (D125) reads runbooks; writing them stays the owner's, so
   *  there is no New, Save or Delete and the text cannot be typed in. */
  readOnly?: boolean;
}) {
  const tr = useT();
  const [list, setList] = useState<RunbookSummary[] | null | undefined>(null); // null loading; undefined failed
  const [draft, setDraft] = useState<Draft | undefined>(undefined);
  const [opening, setOpening] = useState(false);
  const [busy, setBusy] = useState(false);
  // Lead #385 [automapal-orcie-fe-3]: busy buttons are aria-disabled, not disabled (a disabled button drops focus to the page
  // while Save or Delete runs, and a refusal then had nowhere to say why); this ref stops a second press before the re-render.
  const busyRef = useRef(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const nameInput = useRef<HTMLInputElement>(null);
  // [automapal-orcie-fe] Where focus goes after an action unmounts or disables the button it was on (else it falls to <body>).
  const focusNext = useRef<{ to: "text" | "ask" | "delete" | "note" | "error" | "row"; name?: string } | undefined>(undefined);
  const root = useRef<HTMLElement>(null), textArea = useRef<HTMLTextAreaElement>(null), askCancel = useRef<HTMLButtonElement>(null);
  const deleteBtn = useRef<HTMLButtonElement>(null), cancelBtn = useRef<HTMLButtonElement>(null), noteEl = useRef<HTMLParagraphElement>(null), errorEl = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const f = focusNext.current;
    if (!f) return;
    const row = () => [...(root.current?.querySelectorAll<HTMLButtonElement>('[data-testid="runbook-open"]') ?? [])].find((b) => b.textContent === f.name)
      ?? root.current?.querySelector<HTMLButtonElement>('[data-testid="runbook-new"]');
    const el = f.to === "text" ? textArea.current : f.to === "ask" ? askCancel.current : f.to === "delete" ? deleteBtn.current
      : f.to === "note" ? noteEl.current : f.to === "error" ? errorEl.current : row();
    if (el) { focusNext.current = undefined; el.focus(); }
  });
  const signedOut = useRef(onSignedOut); signedOut.current = onSignedOut;
  // [automapal-orcie-frontend] Only the latest list read, and the latest open of a runbook, may land: opening B while A is still
  // loading, or Cancel / New while one loads, never shows A's text (or brings the closed editor back).
  const listSeq = useRef(0), openSeq = useRef(0);
  const id = useId();
  const ids = { title: `${id}-title`, editor: `${id}-editor`, ask: `${id}-ask`, name: `${id}-name`, nameHint: `${id}-name-hint`, text: `${id}-text`, bytes: `${id}-bytes`, tooBig: `${id}-too-big`, why: `${id}-why`, error: `${id}-error` };

  const loadList = useCallback(async () => {
    const mine = ++listSeq.current;
    setError(undefined);
    try { const l = await api.runbooks(agentId); if (mine === listSeq.current) setList(l); }
    catch (e) {
      if (e instanceof SignedOutError) { signedOut.current(); return; }
      if (mine === listSeq.current) setList(undefined);
    }
  }, [api, agentId]);
  useEffect(() => { void loadList(); }, [loadList]);
  useEffect(() => { if (draft && !draft.existing) nameInput.current?.focus(); }, [draft?.existing]); // eslint-disable-line react-hooks/exhaustive-deps

  function startNew() {
    openSeq.current++;
    setDraft({ name: "", text: "", existing: false, saved: "" }); setConfirmDelete(false); setError(undefined); setNotice(undefined); setOpening(false);
  }
  async function openRunbook(runbookName: string) {
    const mine = ++openSeq.current;
    setDraft({ name: runbookName, text: "", existing: true, saved: "" }); setConfirmDelete(false); setError(undefined); setNotice(undefined); setOpening(true);
    try {
      const r = await api.runbook(agentId, runbookName);
      if (mine !== openSeq.current) return;
      focusNext.current = { to: "text" };
      setDraft({ name: r.name, text: r.text, existing: true, saved: r.text });
    } catch (e) {
      if (e instanceof SignedOutError) { signedOut.current(); return; }
      if (mine !== openSeq.current) return;
      focusNext.current = { to: "error" };
      setDraft(undefined); setError(runbookErrorText(e, "load"));
    } finally { if (mine === openSeq.current) setOpening(false); }
  }
  function closeEditor() { if (busyRef.current) return; openSeq.current++; setOpening(false); focusNext.current = { to: "row", ...(draft?.existing ? { name: draft.name } : {}) }; setDraft(undefined); setConfirmDelete(false); setError(undefined); }
  function askDelete(on: boolean) { if (busyRef.current) return; focusNext.current = { to: on ? "ask" : "delete" }; setConfirmDelete(on); }
  // #324 [automapal-orcie-fe-2]: Escape in the editor is Cancel (focus back on the runbook's row, or New) when nothing typed would be
  // lost; with unsaved words it only moves focus to Cancel, so a stray Escape never throws them away. The delete ask takes its own.
  function onEditorKey(e: KeyboardEvent) {
    if (e.key !== "Escape" || e.defaultPrevented || busy || !draft) return;
    e.preventDefault();
    const dirty = draft.text !== draft.saved || (!draft.existing && draft.name !== "");
    if (dirty && !opening) { cancelBtn.current?.focus(); return; }
    closeEditor();
  }
  async function save() {
    if (!draft || busyRef.current || opening) return;
    const runbookName = draft.name.trim();
    if (!isRunbookName(runbookName)) { setError(tr("runbooks.err.name")); return; }
    if (runbookBytes(draft.text) > RUNBOOK_LIMITS.bytes) { setError(tr("runbooks.err.tooBig", { max: RUNBOOK_LIMITS.bytes })); return; }
    if (!draft.existing && list && !list.some((r) => r.name === runbookName) && list.length >= RUNBOOK_LIMITS.perAgent) { setError(tr("runbooks.err.limit", { max: RUNBOOK_LIMITS.perAgent })); return; }
    busyRef.current = true; setBusy(true); setError(undefined); setNotice(undefined);
    try {
      const saved = await api.saveRunbook(agentId, runbookName, draft.text);
      setDraft({ name: saved.name, text: saved.text, existing: true, saved: saved.text });
      focusNext.current = { to: "note" };
      setNotice(tr("runbooks.saved"));
      setList((cur) => [...(cur ?? []).filter((r) => r.name !== saved.name), { name: saved.name, bytes: saved.bytes, updatedAt: saved.updatedAt }].sort((a, b) => a.name.localeCompare(b.name)));
    } catch (e) {
      if (e instanceof SignedOutError) { signedOut.current(); return; }
      focusNext.current = { to: "error" };
      setError(runbookErrorText(e, "save"));
    } finally { busyRef.current = false; setBusy(false); }
  }
  async function remove() {
    if (!draft || !draft.existing || busyRef.current) return;
    busyRef.current = true; setBusy(true); setError(undefined); setNotice(undefined);
    try {
      const runbookName = draft.name;
      await api.deleteRunbook(agentId, runbookName);
      setList((cur) => (cur ?? []).filter((r) => r.name !== runbookName));
      focusNext.current = { to: "note" };
      setDraft(undefined); setConfirmDelete(false); setNotice(tr("runbooks.deleted"));
    } catch (e) {
      if (e instanceof SignedOutError) { signedOut.current(); return; }
      focusNext.current = { to: "error" };
      setError(runbookErrorText(e, "delete"));
    } finally { busyRef.current = false; setBusy(false); }
  }

  const bytes = draft ? runbookBytes(draft.text) : 0;
  const tooBig = bytes > RUNBOOK_LIMITS.bytes;
  const badName = draft ? (draft.existing || isRunbookName(draft.name.trim())) : false;
  // Why Save is off, said next to it (as the profile form's Save does); the field itself is marked and described too.
  const why = !draft || busy ? undefined : !badName ? (draft.name.trim() ? tr("runbooks.err.name") : tr("runbooks.why.name")) : tooBig ? tr("runbooks.err.tooBig", { max: RUNBOOK_LIMITS.bytes }) : undefined;
  return (
    <section ref={root} className="self-edit-panel" data-testid="runbooks-panel" aria-labelledby={ids.title}>
      <h2 className="form-section" id={ids.title}>{tr("runbooks.title")}</h2>
      <p className="hint">{readOnly ? tr("runbooks.managerLead", { name }) : tr("runbooks.lead", { name, max: RUNBOOK_LIMITS.perAgent, kb: RUNBOOK_LIMITS.bytes / 1024 })}</p>
      {notice ? <p className="notice" role="status" data-testid="runbooks-note" ref={noteEl} tabIndex={-1}>{notice}</p> : null}
      {error ? <p className="error" role="alert" id={ids.error} data-testid="runbooks-error" ref={errorEl} tabIndex={-1}>{error}</p> : null}
      {list === null ? <p className="hint" data-testid="runbooks-loading">{tr("runbooks.loading")}</p>
        : list === undefined ? <p className="error" role="alert" data-testid="runbooks-load-error">{tr("runbooks.err.load")}</p>
        : list.length === 0 && !draft ? <p className="hint" data-testid="runbooks-empty">{tr("runbooks.empty", { name })}</p>
        : (
          <ul className="self-edit-list" aria-label={tr("runbooks.listLabel", { name })} data-testid="runbooks-list">
            {list.map((r, i) => (
              <li key={r.name} className="self-edit-row runbook-row" data-testid="runbook-row" data-name={r.name}>
                <span className="runbook-row-main">
                  {/* #455 [automapal-orcie-fe-4]: the size and the update time describe the open button, so tabbing through the list says them. */}
                  <button type="button" className="link" data-testid="runbook-open" aria-describedby={`${id}-row-${i}`} onClick={() => void openRunbook(r.name)}>{r.name}</button>
                  <span className="hint" id={`${id}-row-${i}`}>{tr("runbooks.bytes", { bytes: r.bytes })} · {tr("runbooks.updated", { when: when(r.updatedAt) })}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      {list !== undefined && !readOnly ? (
        <div className="row">
          <button type="button" data-testid="runbook-new" onClick={startNew}>{tr("runbooks.new")}</button>
        </div>
      ) : null}
      {draft ? (
        <section className="self-edit-editor" data-testid="runbook-editor" aria-labelledby={ids.editor} aria-busy={opening || busy || undefined} onKeyDown={onEditorKey}>
          <h3 id={ids.editor}>{draft.existing ? draft.name : tr("runbooks.newTitle")}</h3>
          {opening ? <p className="hint" data-testid="runbook-loading">{tr("runbooks.loading")}</p> : (
            <>
              {!draft.existing ? (
                // #324: the hint is the field's description, not part of its name.
                <div className="profile-field">
                  <span className="label-row"><label htmlFor={ids.name}>{tr("runbooks.name")}</label></span>
                  <input ref={nameInput} id={ids.name} data-testid="runbook-name" value={draft.name} maxLength={RUNBOOK_LIMITS.nameMax} placeholder={tr("runbooks.namePh")}
                    autoComplete="off" spellCheck={false} aria-required="true" aria-invalid={!badName || undefined}
                    aria-describedby={ids.nameHint} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
                  <span className="hint" id={ids.nameHint} data-testid="runbook-name-hint">{tr("runbooks.nameHint")}</span>
                </div>
              ) : null}
              {/* The count is the field's description, not part of its name (else the name changes with every key). */}
              <div className="profile-field">
                <span className="label-row"><label htmlFor={ids.text}>{tr("runbooks.text")}</label> <span className="counter" id={ids.bytes} data-testid="runbook-bytes" data-over={tooBig ? "true" : "false"}>{tr("runbooks.bytesCount", { bytes, max: RUNBOOK_LIMITS.bytes })}</span></span>
                <textarea ref={textArea} id={ids.text} data-testid="runbook-text" rows={10} value={draft.text} placeholder={readOnly ? undefined : tr("runbooks.textPh")} spellCheck={false} aria-invalid={tooBig || undefined} readOnly={readOnly}
                  aria-describedby={tooBig ? `${ids.bytes} ${ids.tooBig}` : ids.bytes} onChange={(e) => setDraft({ ...draft, text: e.target.value })} />
                {tooBig ? <span className="error" id={ids.tooBig} data-testid="runbook-too-big">{tr("runbooks.err.tooBig", { max: RUNBOOK_LIMITS.bytes })}</span> : null}
              </div>
              <div className="actions self-edit-actions">
                {/* Lead #385 [automapal-orcie-fe-3]: a refusal (as well as why Save is off) describes Save, so moving back to it says why. */}
                {readOnly ? null : <button type="button" data-testid="runbook-save" disabled={tooBig || !badName} aria-disabled={busy}
                  aria-describedby={[why ? ids.why : "", error && !confirmDelete ? ids.error : ""].filter(Boolean).join(" ") || undefined} onClick={() => void save()}>{busy ? tr("runbooks.saving") : tr("runbooks.save")}</button>}
                <button type="button" ref={cancelBtn} data-testid="runbook-cancel" aria-disabled={busy} onClick={closeEditor}>{tr(readOnly ? "runbooks.close" : "common.cancel")}</button>
                {draft.existing && !confirmDelete && !readOnly ? <button type="button" ref={deleteBtn} className="danger" data-testid="runbook-delete" aria-disabled={busy} onClick={() => askDelete(true)}>{tr("runbooks.delete")}</button> : null}
              </div>
              {why && !readOnly ? <p className="hint" id={ids.why} data-testid="runbook-save-why">{why}</p> : null}
              {draft.existing && confirmDelete ? (
                <div className="provider-confirm" role="alertdialog" aria-labelledby={ids.ask} data-testid="runbook-delete-ask"
                  onKeyDown={(e) => { if (e.key === "Escape" && !busy) { e.preventDefault(); e.stopPropagation(); askDelete(false); } }}>
                  <p id={ids.ask}>{tr("runbooks.deleteAsk", { name: draft.name })}</p>
                  <div className="row">
                    <button type="button" ref={askCancel} data-testid="runbook-delete-cancel" aria-disabled={busy} onClick={() => askDelete(false)}>{tr("common.cancel")}</button>
                    <button type="button" className="danger" data-testid="runbook-delete-confirm" aria-disabled={busy} aria-describedby={error ? ids.error : undefined} onClick={() => void remove()}>{busy ? tr("runbooks.deleting") : tr("runbooks.deleteConfirm")}</button>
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
