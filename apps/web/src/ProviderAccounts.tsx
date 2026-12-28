// #474: the accounts of one provider, on its card: list, rename, sign one out, add another (with a name). Adding reuses the
// provider's own sign-in / key form, which sends the name as `label` and so makes a new account. Credentials never come here.
// Author: automapal-orcie-fe-3.
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, SignedOutError, type Api, type ProviderInfo } from "./api";
import { PROVIDER_ACCOUNT_LABEL_MAX, normalizeAccountLabel, type ProviderAccount } from "./contract";
import { t, useT } from "./i18n";
import { ChatGPTSignIn, ClaudeTokenSignIn, GeminiSignIn, onEscape, useBusy } from "./Providers";
import { useFocusAfter } from "./focusAfter";
import { DeepSeekKey } from "./DeepSeekKey";

type Note = (n: { ok: boolean; text: string } | undefined) => void;

const labelError = (e: unknown): string | undefined =>
  e instanceof ApiError && e.code === "label_taken" ? t("settings.providers.accounts.labelTaken")
  : e instanceof ApiError && e.code === "bad_label" ? t("settings.providers.accounts.badLabel", { max: PROVIDER_ACCOUNT_LABEL_MAX }) : undefined;

export function ProviderAccounts({ api, provider, name, rev, onSignedOut, onChanged, note }: {
  api: Api; provider: ProviderInfo; name: string; rev: number; onSignedOut: () => void; onChanged: () => void; note: Note;
}) {
  const tr = useT();
  const id = provider.id;
  const [accounts, setAccounts] = useState<readonly ProviderAccount[] | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const { busy, start: startBusy, end: endBusy, isBusy } = useBusy();
  const focusAfter = useFocusAfter();
  const [renaming, setRenaming] = useState<string | undefined>(undefined);
  const [draft, setDraft] = useState("");
  const [rowError, setRowError] = useState<string | undefined>(undefined);
  const [confirming, setConfirming] = useState<string | undefined>(undefined);
  const [adding, setAdding] = useState<"name" | "flow" | undefined>(undefined);
  const [newLabel, setNewLabel] = useState("");
  const [addError, setAddError] = useState<string | undefined>(undefined);
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    try { const list = await api.providerAccounts(id); if (mine === seq.current) { setAccounts(list); setFailed(false); } }
    catch (e) { if (mine !== seq.current) return; if (e instanceof SignedOutError) onSignedOut(); else setFailed(true); }
  }, [api, id, onSignedOut]);
  useEffect(() => { void load(); }, [load, rev]);

  const renameField = useRef<HTMLInputElement>(null);
  async function rename(a: ProviderAccount) {
    const label = normalizeAccountLabel(draft);
    // #304 [automapal-orcie-fe-2]: a refused name puts focus back in the field next to the error (Save stays shown, so
    // focusAfter would leave focus on it).
    if (label === undefined) { setRowError(tr("settings.providers.accounts.badLabel", { max: PROVIDER_ACCOUNT_LABEL_MAX })); renameField.current?.focus(); return; }
    if (label === a.label) { endRename(a); return; }
    if (!startBusy()) return;
    setRowError(undefined);
    try { await api.renameProviderAccount(id, a.id, label); setRenaming(undefined); focusAfter({ testid: `account-rename-${a.id}` }); note({ ok: true, text: tr("settings.providers.accounts.noteRenamed", { label }) }); await load(); }
    catch (e) { if (e instanceof SignedOutError) onSignedOut(); else { setRowError(labelError(e) ?? tr("settings.providers.accounts.failed")); renameField.current?.focus(); } }
    finally { endBusy(); }
  }
  // #304 [automapal-orcie-fe-2]: every card that closes gives focus back to the button that opened it; Sign out keeps its
  // card open (buttons off) until the answer, then focus goes to the section's note.
  const endRename = (a: ProviderAccount) => { if (isBusy()) return; setRenaming(undefined); setRowError(undefined); focusAfter({ testid: `account-rename-${a.id}` }); };
  const askSignOut = (a: ProviderAccount) => { if (isBusy()) return; note(undefined); setConfirming(a.id); focusAfter({ testid: `account-signout-cancel-${a.id}` }); };
  const keepSignedIn = (a: ProviderAccount) => { if (isBusy()) return; setConfirming(undefined); focusAfter({ testid: `account-signout-${a.id}` }); };
  async function signOut(a: ProviderAccount) {
    if (!startBusy()) return;
    note(undefined);
    try { await api.signOutProviderAccount(id, a.id); note({ ok: true, text: tr("settings.providers.accounts.noteSignedOut", { label: a.label, name }) }); await load(); onChanged(); }
    catch (e) { if (e instanceof SignedOutError) onSignedOut(); else note({ ok: false, text: tr("settings.providers.accounts.failed") }); }
    finally { endBusy(); setConfirming(undefined); focusAfter({ testid: "providers-note" }); }
  }
  const addField = useRef<HTMLInputElement>(null);
  function next() {
    const label = normalizeAccountLabel(newLabel);
    if (label === undefined) { setAddError(tr("settings.providers.accounts.badLabel", { max: PROVIDER_ACCOUNT_LABEL_MAX })); addField.current?.focus(); return; }
    if (accounts?.some((a) => a.label === label)) { setAddError(tr("settings.providers.accounts.labelTaken")); addField.current?.focus(); return; }
    setNewLabel(label); setAddError(undefined); setAdding("flow");
    // Claude and DeepSeek open their field (autoFocus); the other two start at their first button.
    if (id === "gemini") focusAfter({ testid: "gemini-signin-start" });
    else if (id === "openai") focusAfter({ testid: `provider-signin-${id}` });
  }
  const added = () => { const label = newLabel; setAdding(undefined); setNewLabel(""); focusAfter({ testid: "providers-note" }); note({ ok: true, text: tr("settings.providers.accounts.noteAdded", { label, name }) }); void load(); onChanged(); };
  const stop = () => { setAdding(undefined); setNewLabel(""); setAddError(undefined); focusAfter({ testid: `account-add-${id}` }); };

  return (
    <section className="provider-accounts" aria-label={tr("settings.providers.accounts.title", { name })} data-testid={`provider-accounts-${id}`}>
      <h3>{tr("settings.providers.accounts.title", { name })}</h3>
      {failed ? <p className="error" role="alert">{tr("settings.providers.accounts.readFailed")}</p> : null}
      {accounts === undefined ? null : (
        <ul className="account-list">
          {accounts.map((a) => (
            <li key={a.id} className="account-row" data-testid={`account-${id}-${a.id}`}>
              {renaming === a.id ? (
                <form className="account-rename" onSubmit={(ev) => { ev.preventDefault(); void rename(a); }} onKeyDown={onEscape(() => endRename(a))}>
                  {/* #394 [automapal-orcie-fe-3]: the refusal describes the box it is about, so it is read again on return. */}
                  <label>{tr("settings.providers.accounts.nameLabel")}
                    <input ref={renameField} value={draft} maxLength={PROVIDER_ACCOUNT_LABEL_MAX * 2} autoFocus aria-invalid={rowError !== undefined} aria-describedby={rowError ? `account-rename-error-${id}-${a.id}` : undefined} data-testid={`account-rename-input-${a.id}`}
                      onChange={(ev) => setDraft(ev.target.value)} /></label>
                  <button type="submit" className="primary" aria-disabled={busy} data-testid={`account-rename-save-${a.id}`}>{tr("settings.providers.accounts.save")}</button>
                  <button type="button" aria-disabled={busy} data-testid={`account-rename-cancel-${a.id}`} onClick={() => endRename(a)}>{tr("settings.providers.cancel")}</button>
                  {rowError ? <p className="error" role="alert" id={`account-rename-error-${id}-${a.id}`} data-testid={`account-rename-error-${a.id}`}>{rowError}</p> : null}
                </form>
              ) : (
                <>
                  <div className="account-main">
                    <strong className="account-label">{a.label}</strong>
                    <span className="account-meta">{tr(a.kind === "key" ? "settings.providers.accounts.kindKey" : "settings.providers.accounts.kindOauth")} · <span className={a.signedIn ? "provider-state on" : "provider-state todo"}>{tr(a.signedIn ? "settings.providers.state.signedIn" : "settings.providers.state.notSignedIn")}</span></span>
                  </div>
                  <div className="account-actions">
                    <button type="button" aria-disabled={busy} data-testid={`account-rename-${a.id}`} aria-label={tr("settings.providers.accounts.renameAria", { label: a.label })}
                      onClick={() => { if (isBusy()) return; setRenaming(a.id); setDraft(a.label); setRowError(undefined); setConfirming(undefined); }}>{tr("settings.providers.accounts.rename")}</button>
                    {a.signedIn && confirming !== a.id ? <button type="button" aria-disabled={busy} data-testid={`account-signout-${a.id}`} aria-label={tr("settings.providers.accounts.signOutAria", { label: a.label })} onClick={() => askSignOut(a)}>{tr("settings.providers.signOut")}</button> : null}
                  </div>
                  {confirming === a.id ? (
                    <div className="provider-confirm" role="alertdialog" aria-labelledby={`account-signout-ask-text-${a.id}`} aria-describedby={`account-signout-text-${a.id}`} data-testid={`account-signout-ask-${a.id}`} onKeyDown={onEscape(() => keepSignedIn(a))}>
                      <p><strong id={`account-signout-ask-text-${a.id}`}>{tr("settings.providers.accounts.signOutAsk", { label: a.label })}</strong> <span id={`account-signout-text-${a.id}`}>{tr("settings.providers.accounts.signOutWarn")}</span></p>
                      <div className="row">
                        <button type="button" className="danger" aria-disabled={busy} data-testid={`account-signout-confirm-${a.id}`} onClick={() => void signOut(a)}>{tr("settings.providers.signOut")}</button>
                        <button type="button" aria-disabled={busy} data-testid={`account-signout-cancel-${a.id}`} onClick={() => keepSignedIn(a)}>{tr("settings.providers.cancel")}</button>
                      </div>
                    </div>
                  ) : null}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {adding === undefined ? <div className="row"><button type="button" aria-disabled={busy} data-testid={`account-add-${id}`} onClick={() => { if (!isBusy()) setAdding("name"); }}>{tr("settings.providers.accounts.add")}</button></div> : null}
      {adding === "name" ? (
        <form className="account-add" onSubmit={(ev) => { ev.preventDefault(); next(); }} onKeyDown={onEscape(stop)} data-testid={`account-add-form-${id}`}>
          {/* #394 [automapal-orcie-fe-3]: the refusal joins the hint in the box's description, and focus stays in the box. */}
          <label>{tr("settings.providers.accounts.newLabel")}
            <input ref={addField} value={newLabel} autoFocus maxLength={PROVIDER_ACCOUNT_LABEL_MAX * 2} aria-invalid={addError !== undefined} aria-describedby={addError ? `account-add-hint-${id} account-add-error-${id}` : `account-add-hint-${id}`} data-testid={`account-add-input-${id}`}
              onChange={(ev) => { setNewLabel(ev.target.value); setAddError(undefined); }} /></label>
          <p className="admin-sub" id={`account-add-hint-${id}`}>{tr("settings.providers.accounts.addHint")}</p>
          {addError ? <p className="error" role="alert" id={`account-add-error-${id}`} data-testid={`account-add-error-${id}`}>{addError}</p> : null}
          <div className="row">
            <button type="submit" className="primary" data-testid={`account-add-next-${id}`}>{tr("settings.providers.accounts.next")}</button>
            <button type="button" data-testid={`account-add-form-cancel-${id}`} onClick={stop}>{tr("settings.providers.cancel")}</button>
          </div>
        </form>
      ) : null}
      {adding === "flow" ? (
        <div className="account-add" data-testid={`account-add-flow-${id}`}>
          <p className="admin-sub">{tr("settings.providers.accounts.adding", { label: newLabel })}</p>
          {id === "claude" ? <ClaudeTokenSignIn api={api} label={newLabel} startOpen onSignedIn={added} onSignedOut={onSignedOut} /> : null}
          {id === "gemini" ? <GeminiSignIn api={api} label={newLabel} onSignedIn={added} onSignedOut={onSignedOut} /> : null}
          {id === "deepseek" ? <DeepSeekKey api={api} label={newLabel} startOpen onSignedIn={added} onSignedOut={onSignedOut} /> : null}
          {id === "openai" ? <ChatGPTSignIn api={api} provider={provider} label={newLabel} onSignedIn={added} onSignedOut={onSignedOut} /> : null}
          <div className="row"><button type="button" data-testid={`account-add-cancel-${id}`} onClick={stop}>{tr("settings.providers.accounts.cancelAdd")}</button></div>
        </div>
      ) : null}
    </section>
  );
}
