// #558 slice 2: the Local model card on Settings → AI providers. It lists the owner's model-server endpoints (vLLM, Ollama...), each with
// its models and a "tools OK / no tool calls" chip from the server's probe, and has Add, Check again, Edit (label and key) and Remove. The address and the
// key are typed here once and never shown back as a secret: the key is write-only. [automapal-orcie-fe-2]
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, SignedOutError, type Api, type LocalEndpoint } from "./api";
import { PROVIDER_ACCOUNT_LABEL_MAX, normalizeAccountLabel } from "./contract";
import { useT } from "./i18n";
import { formatDate } from "./i18n/dates";
import { useFocusAfter } from "./focusAfter";

type Note = (n: { ok: boolean; text: string } | undefined) => void;
/** A refusal as shown: its words, and whether it is the OpenAI-only one that gets the bridge guide link (#562). */
type LocalErr = { text: string; bridge: boolean };

/** #562: the OpenAI bridge guide on GitHub (docs/local-models/openai-bridge.md). */
export const OPENAI_BRIDGE_DOC = "https://github.com/automapal/orcie/blob/main/docs/local-models/openai-bridge.md";

/** The server's refusals for add and check, in words the owner can act on. */
export function localErrorKey(e: unknown): "local.err.badUrl" | "local.err.unreachable" | "local.err.notAnthropic" | "local.err.openaiOnly" | "settings.providers.accounts.labelTaken" | "local.err.generic" {
  if (e instanceof ApiError) {
    if (e.code === "local_bad_url") return "local.err.badUrl";
    if (e.code === "local_unreachable") return "local.err.unreachable";
    if (e.code === "local_not_anthropic_api") return "local.err.notAnthropic";
    if (e.code === "local_openai_only") return "local.err.openaiOnly";
    if (e.code === "label_taken") return "settings.providers.accounts.labelTaken";
  }
  return "local.err.generic";
}

function LocalErrorText({ err, testId }: { err: LocalErr; testId: string }) {
  const tr = useT();
  return (
    <p className="error" role="alert" data-testid={testId}>{err.text}
      {err.bridge ? <>{" "}<a href={OPENAI_BRIDGE_DOC} target="_blank" rel="noopener noreferrer" data-testid={`${testId}-bridge`}>{tr("local.bridgeLink")}</a></> : null}</p>
  );
}

export function LocalModelCard({ api, rev, onSignedOut, onChanged, note }: { api: Api; rev: number; onSignedOut: () => void; onChanged: () => void; note: Note }) {
  const tr = useT();
  const [list, setList] = useState<readonly LocalEndpoint[] | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | undefined>(undefined); // an endpoint id, or "add"
  // [automapal-orcie-fe-3] Lead #373: what the busy row is doing, so only a check reads "Checking…" and the card's status says it.
  const [doing, setDoing] = useState<"check" | "remove" | undefined>(undefined);
  const [confirming, setConfirming] = useState<string | undefined>(undefined);
  const [rowError, setRowError] = useState<{ id: string; err: LocalErr } | undefined>(undefined);
  const [adding, setAdding] = useState(false);
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const [key, setKey] = useState("");
  const [addError, setAddError] = useState<LocalErr | undefined>(undefined);
  // #558: the endpoint being edited. An empty new key keeps the stored one; `dropKey` removes it. [automapal-orcie-fe]
  const [editing, setEditing] = useState<string | undefined>(undefined);
  const [editLabel, setEditLabel] = useState("");
  const [editKey, setEditKey] = useState("");
  const [dropKey, setDropKey] = useState(false);
  const [editError, setEditError] = useState<LocalErr | undefined>(undefined);
  const seq = useRef(0);
  // #558 a11y [automapal-orcie-fe]: Edit, Cancel, Save and Remove hide the control that had focus; send focus to the row's matching button
  // (or to Add once the row is gone) instead of letting it fall to the page.
  const focusAfter = useFocusAfter();
  const back = (testid: string) => focusAfter({ testid });
  // [automapal-orcie-fe-2]: a refused field takes focus at once, even from Save (focusAfter leaves focus on a control that is still there).
  const card = useRef<HTMLElement>(null);
  const toField = (testid: string) => card.current?.querySelector<HTMLElement>(`[data-testid="${testid}"]`)?.focus();
  const plain = (text: string): LocalErr => ({ text, bridge: false });
  const refusal = (e: unknown): LocalErr => { const k = localErrorKey(e); return { text: tr(k), bridge: k === "local.err.openaiOnly" }; };

  const load = useCallback(async () => {
    const mine = ++seq.current;
    try { const l = await api.localEndpoints(); if (mine === seq.current) { setList(l); setFailed(false); } }
    catch (e) { if (mine !== seq.current) return; if (e instanceof SignedOutError) onSignedOut(); else setFailed(true); }
  }, [api, onSignedOut]);
  useEffect(() => { void load(); }, [load, rev]);

  // [automapal-orcie-fe-2] a11y pass: Save and Cancel stay focusable while busy (aria-disabled), so each action checks `busy` itself; a refusal
  // sends focus to the field it is about, and closing the form (Save, Cancel, Escape) goes back to Add.
  async function add() {
    if (busy !== undefined) return;
    const name = normalizeAccountLabel(label);
    if (name === undefined) { setAddError(plain(tr("settings.providers.accounts.badLabel", { max: PROVIDER_ACCOUNT_LABEL_MAX }))); toField("local-add-label"); return; }
    if (list?.some((e) => e.label === name)) { setAddError(plain(tr("settings.providers.accounts.labelTaken"))); toField("local-add-label"); return; }
    if (url.trim() === "") { setAddError(plain(tr("local.err.badUrl"))); toField("local-add-url"); return; }
    setBusy("add"); setAddError(undefined); note(undefined);
    try {
      await api.addLocalEndpoint({ label: name, baseUrl: url.trim(), ...(key !== "" ? { key } : {}) });
      back("local-add"); setAdding(false); setLabel(""); setUrl(""); setKey("");
      note({ ok: true, text: tr("local.noteAdded", { label: name }) }); await load(); onChanged();
    } catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      const err = refusal(e); setAddError(err);
      toField(localErrorKey(e) === "settings.providers.accounts.labelTaken" ? "local-add-label" : "local-add-url");
    }
    finally { setBusy(undefined); }
  }
  async function check(e: LocalEndpoint) {
    if (busy !== undefined) return;
    setBusy(e.id); setDoing("check"); setRowError(undefined); note(undefined);
    try { await api.checkLocalEndpoint(e.id); note({ ok: true, text: tr("local.noteChecked", { label: e.label }) }); await load(); onChanged(); }
    catch (err) { if (err instanceof SignedOutError) onSignedOut(); else setRowError({ id: e.id, err: refusal(err) }); }
    finally { setBusy(undefined); setDoing(undefined); }
  }
  async function remove(e: LocalEndpoint) {
    if (busy !== undefined) return;
    // [automapal-orcie-fe-3] Lead #373: the ask stays open while the server removes, its Remove aria-disabled with focus on it, so focus
    // doesn't fall to the page during the request; it closes on the answer.
    setBusy(e.id); setDoing("remove"); note(undefined);
    try { await api.signOutProviderAccount("local", e.id); setConfirming(undefined); note({ ok: true, text: tr("local.noteRemoved", { label: e.label }) }); back("local-add"); await load(); onChanged(); }
    catch (err) { setConfirming(undefined); if (err instanceof SignedOutError) onSignedOut(); else { setRowError({ id: e.id, err: plain(tr("settings.providers.accounts.failed")) }); back(`local-remove-${e.id}`); } }
    finally { setBusy(undefined); setDoing(undefined); }
  }
  function startEdit(e: LocalEndpoint) {
    note(undefined); setConfirming(undefined); setRowError(undefined); setEditError(undefined);
    setEditing(e.id); setEditLabel(e.label); setEditKey(""); setDropKey(false);
  }
  const cancelEdit = (id: string) => { if (busy !== id) stopEdit(id); };
  const stopEdit = (id: string) => { back(`local-edit-${id}`); setEditing(undefined); setEditError(undefined); setEditKey(""); setDropKey(false); };
  async function saveEdit(e: LocalEndpoint) {
    if (busy !== undefined) return;
    const name = normalizeAccountLabel(editLabel);
    if (name === undefined) { setEditError(plain(tr("settings.providers.accounts.badLabel", { max: PROVIDER_ACCOUNT_LABEL_MAX }))); toField(`local-edit-label-${e.id}`); return; }
    if (list?.some((x) => x.id !== e.id && x.label.toLowerCase() === name.toLowerCase())) { setEditError(plain(tr("settings.providers.accounts.labelTaken"))); toField(`local-edit-label-${e.id}`); return; }
    const body: { label?: string; key?: string } = {};
    if (name !== e.label) body.label = name;
    if (editKey !== "") body.key = editKey; else if (dropKey) body.key = "";
    if (body.label === undefined && body.key === undefined) { stopEdit(e.id); return; }
    setBusy(e.id); setEditError(undefined); note(undefined);
    try {
      await api.editLocalEndpoint(e.id, body);
      stopEdit(e.id); note({ ok: true, text: tr("local.noteEdited", { label: name }) }); await load(); onChanged();
    } catch (err) { if (err instanceof SignedOutError) onSignedOut(); else { setEditError(refusal(err)); back(`local-edit-save-${e.id}`); } }
    finally { setBusy(undefined); }
  }
  const stop = () => { if (busy === "add") return; back("local-add"); setAdding(false); setAddError(undefined); setLabel(""); setUrl(""); setKey(""); };
  const closeAsk = (id: string) => { if (busy === id) return; back(`local-remove-${id}`); setConfirming(undefined); };
  const working = busy !== undefined && doing !== undefined ? list?.find((x) => x.id === busy) : undefined;
  const checked = (e: LocalEndpoint) => { const ms = Date.parse(e.lastCheck); return Number.isFinite(ms) ? tr("local.checkedAt", { when: formatDate(ms, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) }) : tr("local.neverChecked"); };

  return (
    <section ref={card} className="provider-accounts local-card" aria-label={tr("local.title")} data-testid="local-card">
      <h3>{tr("local.title")}</h3>
      <p className="admin-sub">{tr("local.intro")}</p>
      {failed ? <p className="error" role="alert">{tr("settings.providers.accounts.readFailed")}</p> : null}
      <p className={list === undefined && !failed ? "admin-sub" : "sr-only"} role="status" data-testid="local-loading">{list === undefined && !failed ? tr("common.loading") : ""}</p>
      {/* [automapal-orcie-fe-3] Lead #373: Check again's name is its aria-label, so "Checking…" on it is never read; this says it. */}
      <p className="sr-only" role="status" data-testid="local-status">{working ? tr(doing === "check" ? "local.checkingAria" : "local.removingAria", { label: working.label }) : ""}</p>
      {list !== undefined && list.length === 0 && !adding ? <p className="admin-sub" data-testid="local-empty">{tr("local.empty")}</p> : null}
      {list === undefined ? null : (
        <ul className="account-list">
          {list.map((e) => {
            const bad = e.models.filter((m) => e.toolsOk[m] === false).length;
            return (
              <li key={e.id} className="account-row local-endpoint" data-testid={`local-endpoint-${e.id}`}>
                <div className="account-main">
                  <strong className="account-label">{e.label}</strong>
                  <span className="account-meta local-url" data-testid={`local-url-${e.id}`}>{e.baseUrl}{e.hasKey ? ` · ${tr("local.hasKey")}` : ""}</span>
                  <span className="account-meta">{checked(e)} · {tr("local.modelCount", { n: e.models.length })}</span>
                </div>
                <div className="account-actions">
                  {/* #858: aria-disabled, not disabled, on the button being checked, so keyboard focus stays on it while the server probes. */}
                  <button type="button" disabled={busy !== undefined && busy !== e.id} aria-disabled={busy === e.id || undefined} data-testid={`local-check-${e.id}`} aria-label={tr("local.checkAria", { label: e.label })}
                    onClick={() => { if (busy === undefined) void check(e); }}>
                    {busy === e.id && doing === "check" ? tr("local.checking") : tr("local.check")}</button>
                  {editing !== e.id ? <button type="button" disabled={busy !== undefined} data-testid={`local-edit-${e.id}`} aria-label={tr("local.editAria", { label: e.label })} onClick={() => startEdit(e)}>{tr("local.edit")}</button> : null}
                  {confirming !== e.id ? <button type="button" disabled={busy !== undefined} data-testid={`local-remove-${e.id}`} aria-label={tr("local.removeAria", { label: e.label })} onClick={() => { note(undefined); setConfirming(e.id); }}>{tr("local.remove")}</button> : null}
                </div>
                {rowError?.id === e.id ? <LocalErrorText err={rowError.err} testId={`local-error-${e.id}`} /> : null}
                {editing === e.id ? (
                  <form className="account-add local-edit-form" aria-label={tr("local.editAria", { label: e.label })} aria-describedby={`local-edit-fixed-${e.id}`} data-testid={`local-edit-form-${e.id}`}
                    onSubmit={(ev) => { ev.preventDefault(); void saveEdit(e); }} onKeyDown={(ev) => { if (ev.key === "Escape") { ev.preventDefault(); cancelEdit(e.id); } }}>
                    <label>{tr("settings.providers.accounts.nameLabel")}
                      <input value={editLabel} autoFocus maxLength={PROVIDER_ACCOUNT_LABEL_MAX * 2} data-testid={`local-edit-label-${e.id}`}
                        onChange={(ev) => { setEditLabel(ev.target.value); setEditError(undefined); }} /></label>
                    <label>{tr(e.hasKey ? "local.editKeyLabel" : "local.keyLabel")}
                      <input value={editKey} type="password" autoComplete="off" disabled={dropKey} data-testid={`local-edit-key-${e.id}`}
                        onChange={(ev) => { setEditKey(ev.target.value); setEditError(undefined); }} /></label>
                    {e.hasKey ? (
                      <label className="check-row"><input type="checkbox" checked={dropKey} data-testid={`local-edit-dropkey-${e.id}`}
                        onChange={(ev) => { setDropKey(ev.target.checked); if (ev.target.checked) setEditKey(""); setEditError(undefined); }} /> {tr("local.editDropKey")}</label>
                    ) : null}
                    <p className="admin-sub" id={`local-edit-fixed-${e.id}`}>{tr("local.editUrlFixed")}</p>
                    {editError ? <LocalErrorText err={editError} testId={`local-edit-error-${e.id}`} /> : null}
                    <p className={busy === e.id ? "admin-sub" : "sr-only"} role="status" data-testid={`local-edit-probing-${e.id}`}>{busy === e.id ? tr(editKey !== "" || dropKey ? "local.probing" : "local.saving") : ""}</p>
                    <div className="row">
                      <button type="submit" className="primary" disabled={busy !== undefined && busy !== e.id} aria-disabled={busy === e.id || undefined} data-testid={`local-edit-save-${e.id}`}>{tr("local.editSave")}</button>
                      <button type="button" aria-disabled={busy === e.id || undefined} data-testid={`local-edit-cancel-${e.id}`} onClick={() => cancelEdit(e.id)}>{tr("settings.providers.cancel")}</button>
                    </div>
                  </form>
                ) : null}
                {confirming === e.id ? (
                  <div className="provider-confirm" role="alertdialog" aria-label={tr("local.removeAsk", { label: e.label })} data-testid={`local-remove-ask-${e.id}`}
                    onKeyDown={(ev) => { if (ev.key === "Escape") { ev.preventDefault(); closeAsk(e.id); } }}>
                    <p><strong>{tr("local.removeAsk", { label: e.label })}</strong> {tr("local.removeWarn")}</p>
                    <div className="row">
                      <button type="button" className="danger" autoFocus disabled={busy !== undefined && busy !== e.id} aria-disabled={busy === e.id || undefined} data-testid={`local-remove-confirm-${e.id}`} onClick={() => void remove(e)}>{busy === e.id ? tr("local.removing") : tr("local.remove")}</button>
                      <button type="button" aria-disabled={busy === e.id || undefined} data-testid={`local-remove-cancel-${e.id}`} onClick={() => closeAsk(e.id)}>{tr("settings.providers.cancel")}</button>
                    </div>
                  </div>
                ) : null}
                {e.models.length > 0 ? (
                  <ul className="local-models" data-testid={`local-models-${e.id}`}>
                    {e.models.map((m) => (
                      <li key={m}><code>{m}</code>{" "}
                        {/* [automapal-orcie-fe-2] #558 7b: toolsOk[m] === undefined (the probe has not judged it) reads "not verified", never "tools OK". */}
                        {(() => {
                          const [cls, key] = e.toolsOk[m] === false ? ["warn", "local.toolsNo"] as const : e.toolsOk[m] === undefined ? ["unverified", "local.toolsUnverified"] as const : ["ok", "local.toolsOk"] as const;
                          return <span className={`local-chip ${cls}`} data-testid={`local-chip-${e.id}-${m}`}>{tr(key)}</span>;
                        })()}</li>
                    ))}
                  </ul>
                ) : <p className="admin-sub">{tr("local.noModels")}</p>}
                {bad > 0 ? <p className="admin-sub" data-testid={`local-badnote-${e.id}`}>{tr("local.toolsNote")}</p> : null}
              </li>
            );
          })}
        </ul>
      )}
      {!adding ? <div className="row"><button type="button" data-testid="local-add" onClick={() => { note(undefined); setAdding(true); }}>{tr("local.add")}</button></div> : (
        <form className="account-add" aria-label={tr("local.add")} onSubmit={(ev) => { ev.preventDefault(); void add(); }} data-testid="local-add-form"
          onKeyDown={(ev) => { if (ev.key === "Escape") { ev.preventDefault(); stop(); } }}>
          <label>{tr("settings.providers.accounts.nameLabel")}
            <input value={label} autoFocus maxLength={PROVIDER_ACCOUNT_LABEL_MAX * 2} data-testid="local-add-label" placeholder={tr("local.labelPlaceholder")}
              onChange={(ev) => { setLabel(ev.target.value); setAddError(undefined); }} /></label>
          <label>{tr("local.urlLabel")}
            <input value={url} type="url" inputMode="url" autoComplete="off" spellCheck={false} data-testid="local-add-url" placeholder={tr("local.urlPlaceholder")}
              onChange={(ev) => { setUrl(ev.target.value); setAddError(undefined); }} /></label>
          <p className="admin-sub">{tr("local.urlHint")}</p>
          <label>{tr("local.keyLabel")}
            <input value={key} type="password" autoComplete="off" data-testid="local-add-key" onChange={(ev) => setKey(ev.target.value)} /></label>
          {addError ? <LocalErrorText err={addError} testId="local-add-error" /> : null}
          <p className={busy === "add" ? "admin-sub" : "sr-only"} role="status" data-testid="local-add-probing">{busy === "add" ? tr("local.probing") : ""}</p>
          <div className="row">
            <button type="submit" className="primary" disabled={busy !== undefined && busy !== "add"} aria-disabled={busy === "add" || undefined} data-testid="local-add-save">{tr("local.addSave")}</button>
            <button type="button" aria-disabled={busy === "add" || undefined} data-testid="local-add-cancel" onClick={stop}>{tr("settings.providers.cancel")}</button>
          </div>
        </form>
      )}
    </section>
  );
}
