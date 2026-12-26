// D138b / D140: Settings → AI providers, DeepSeek. The owner pastes their own DeepSeek key into a masked field (SecretInput) and it
// goes to the server once, by fetch: PUT /api/providers/deepseek { token }. It is cleared from the field on send, whatever the
// answer, and on Cancel, Escape and leaving; never in React state, browser storage, the address or the page's text. The server
// refuses the route over the plain-http home network (403 needs_encrypted_connection): the box says so and names the command.
// Author: automapal-orcie-frontend-2.
import { useCallback, useId, useRef, useState } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import { useT } from "./i18n";
import { SecretInput, clearSecret } from "./SecretInput";
import { onEscape, useBusy } from "./Providers";
import { useFocusAfter } from "./focusAfter";

export function DeepSeekKey({ api, onSignedIn, onSignedOut, label, startOpen = false }: { api: Api; onSignedIn: () => void; onSignedOut: () => void; /** #474: makes a new account with this label; the form opens at once. */ label?: string; startOpen?: boolean }) {
  const tr = useT();
  const [open, setOpen] = useState(startOpen);
  const field = useRef<HTMLInputElement>(null);
  const [filled, setFilled] = useState(false);
  const { busy, start: startBusy, end: endBusy, isBusy } = useBusy();
  const focusAfter = useFocusAfter();
  const [error, setError] = useState<string | undefined>(undefined);
  const errorId = useId(); // Next-1: the field is described by the error line
  // #437 [automapal-orcie-fe-4]: the opener is described by its hint and the field by the steps line. Only a refused key marks
  // the field invalid; any other error (a label, the plain-http home network, the server) still describes the field and Save,
  // since focus goes back to the field, but the key itself is not what is wrong.
  const uid = useId();
  const hintId = `${uid}-hint`, stepsId = `${uid}-steps`;
  const [keyBad, setKeyBad] = useState(false);
  const wipe = useCallback(() => { clearSecret(field); setFilled(false); }, []);
  // #304 [automapal-orcie-fe-2]: closing gives focus back to the button that opened the card.
  const close = useCallback(() => { if (isBusy()) return; wipe(); setOpen(false); setError(undefined); setKeyBad(false); focusAfter({ testid: "deepseek-key-open" }); }, [wipe, isBusy, focusAfter]);

  async function send() {
    if (!startBusy()) return;
    const pasted = field.current?.value ?? "";
    wipe(); // cleared on send, whatever the answer
    setError(undefined); setKeyBad(false);
    try { await (label === undefined ? api.saveProviderKey("deepseek", pasted) : api.saveProviderKey("deepseek", pasted, label)); setOpen(false); onSignedIn(); }
    catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      const code = e instanceof ApiError ? e.code : undefined;
      setKeyBad(code === "token_invalid");
      setError(code === "label_taken" ? tr("settings.providers.accounts.labelTaken")
        : code === "bad_label" ? tr("settings.providers.accounts.badLabel", { max: 60 })
        : code === "token_invalid" ? tr("settings.providers.deepseek.invalid")
        : code === "needs_encrypted_connection" ? tr("settings.providers.deepseek.needsHttps")
        : tr("settings.providers.deepseek.failed"));
      // The emptied field turns Save off: focus goes back to the field, next to the error.
      focusAfter({ testid: "deepseek-key" });
    } finally { endBusy(); }
  }

  if (!open) {
    return (
      <div className="provider-signin deepseek-signin">
        <div className="row"><button type="button" className="primary" data-testid="deepseek-key-open" aria-describedby={hintId} onClick={() => { setOpen(true); setError(undefined); }}>{tr("settings.providers.deepseek.open")}</button></div>
        <p className="admin-sub" id={hintId} data-testid="provider-hint-deepseek">{tr("settings.providers.deepseek.hint")}</p>
      </div>
    );
  }
  return (
    // [automapal-orcie-fe-2] a11y pass: Escape from Save or Cancel closes the card too (the field handles its own Escape and marks it handled).
    <div className="provider-signin deepseek-signin" data-testid="deepseek-key-card" onKeyDown={onEscape(close)}>
      <p className="admin-sub" id={stepsId}>{tr("settings.providers.deepseek.steps")}</p>
      <SecretInput testId="deepseek-key" label={tr("settings.providers.deepseek.label")} inputRef={field} onFilled={setFilled} onEscape={close} disabled={busy} invalid={keyBad} errorId={errorId}
        describedFirst={error !== undefined && !keyBad ? errorId : undefined} describedBy={stepsId} autoFocus />
      <div className="row">
        <button type="button" className="primary" data-testid="deepseek-key-save" disabled={!filled && !busy} aria-disabled={busy} aria-describedby={error !== undefined ? errorId : undefined} onClick={() => void send()}>{busy ? tr("settings.providers.deepseek.saving") : tr("settings.providers.deepseek.save")}</button>
        <button type="button" data-testid="deepseek-key-cancel" aria-disabled={busy} onClick={close}>{tr("settings.providers.deepseek.cancel")}</button>
      </div>
      {error ? <p className="error" role="alert" id={errorId} data-testid="deepseek-key-error">{error}</p> : null}
      <p className="sr-only" role="status" data-testid="deepseek-key-status">{busy ? tr("settings.providers.deepseek.saving") : ""}</p>
      <p className="admin-sub">{tr("settings.providers.deepseek.privacy")}</p>
    </div>
  );
}
