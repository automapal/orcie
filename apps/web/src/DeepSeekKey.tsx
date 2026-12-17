// D138b / D140: Settings → AI providers, DeepSeek. The owner pastes their own DeepSeek key into a masked field (SecretInput) and it
// goes to the server once, by fetch: PUT /api/providers/deepseek { token }. It is cleared from the field on send, whatever the
// answer, and on Cancel, Escape and leaving; never in React state, browser storage, the address or the page's text. The server
// refuses the route over the plain-http home network (403 needs_encrypted_connection): the box says so and names the command.
// Author: automapal-orcie-frontend-2.
import { useCallback, useRef, useState } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import { useT } from "./i18n";
import { SecretInput, clearSecret } from "./SecretInput";

export function DeepSeekKey({ api, onSignedIn, onSignedOut }: { api: Api; onSignedIn: () => void; onSignedOut: () => void }) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const [filled, setFilled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const wipe = useCallback(() => { clearSecret(field); setFilled(false); }, []);
  const close = useCallback(() => { wipe(); setOpen(false); setError(undefined); }, [wipe]);

  async function send() {
    const pasted = field.current?.value ?? "";
    wipe(); // cleared on send, whatever the answer
    setError(undefined);
    setBusy(true);
    try { await api.saveProviderKey("deepseek", pasted); setOpen(false); onSignedIn(); }
    catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      const code = e instanceof ApiError ? e.code : undefined;
      setError(code === "token_invalid" ? tr("settings.providers.deepseek.invalid")
        : code === "needs_encrypted_connection" ? tr("settings.providers.deepseek.needsHttps")
        : tr("settings.providers.deepseek.failed"));
    } finally { setBusy(false); }
  }

  if (!open) {
    return (
      <div className="provider-signin deepseek-signin">
        <div className="row"><button type="button" className="primary" data-testid="deepseek-key-open" onClick={() => { setOpen(true); setError(undefined); }}>{tr("settings.providers.deepseek.open")}</button></div>
        <p className="admin-sub" data-testid="provider-hint-deepseek">{tr("settings.providers.deepseek.hint")}</p>
      </div>
    );
  }
  return (
    <div className="provider-signin deepseek-signin" data-testid="deepseek-key-card">
      <p className="admin-sub">{tr("settings.providers.deepseek.steps")}</p>
      <SecretInput testId="deepseek-key" label={tr("settings.providers.deepseek.label")} inputRef={field} onFilled={setFilled} onEscape={close} disabled={busy} invalid={error !== undefined} autoFocus />
      <div className="row">
        <button type="button" className="primary" data-testid="deepseek-key-save" disabled={busy || !filled} onClick={() => void send()}>{busy ? tr("settings.providers.deepseek.saving") : tr("settings.providers.deepseek.save")}</button>
        <button type="button" data-testid="deepseek-key-cancel" disabled={busy} onClick={close}>{tr("settings.providers.deepseek.cancel")}</button>
      </div>
      {error ? <p className="error" role="alert" data-testid="deepseek-key-error">{error}</p> : null}
      <p className="admin-sub">{tr("settings.providers.deepseek.privacy")}</p>
    </div>
  );
}
