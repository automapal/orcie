// #474: the accounts of one AI provider, inside its card: label, status, Rename, Sign out (with a confirm). Shown when the
// provider has two or more accounts. Author: automapal-orcie-fe-3.
import { useCallback, useEffect, useState } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import { PROVIDER_ACCOUNT_LABEL_MAX, normalizeAccountLabel, type ProviderAccount } from "./contract";
import { useT } from "./i18n";

export function ProviderAccounts({ api, providerId, refreshKey, onChanged, onSignedOut }: { api: Api; providerId: string; refreshKey?: unknown; onChanged: () => void; onSignedOut: () => void }) {
  const tr = useT();
  const [accounts, setAccounts] = useState<readonly ProviderAccount[]>([]);
  const [renaming, setRenaming] = useState<string | undefined>(undefined);
  const [draft, setDraft] = useState("");
  const [confirming, setConfirming] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const load = useCallback(async () => {
    try { setAccounts(await api.providerAccounts(providerId)); } catch (e) { if (e instanceof SignedOutError) onSignedOut(); }
  }, [api, providerId, onSignedOut]);
  useEffect(() => { void load(); }, [load, refreshKey]);

  async function run(fn: () => Promise<void>, after: () => void) {
    setBusy(true); setError(undefined);
    try { await fn(); after(); await load(); onChanged(); }
    catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      const code = e instanceof ApiError ? e.code : undefined;
      setError(code === "label_taken" ? tr("settings.accounts.labelTaken") : code === "bad_label" ? tr("settings.accounts.badLabel") : tr("settings.accounts.failed"));
    } finally { setBusy(false); }
  }
  const label = normalizeAccountLabel(draft);

  if (accounts.length < 2) return null;
  return (
    <div className="provider-accounts" data-testid={`provider-accounts-${providerId}`}>
      <ul>
        {accounts.map((a) => (
          <li key={a.id} data-testid={`provider-account-${providerId}-${a.id}`}>
            {renaming === a.id ? (
              <form className="row" onSubmit={(ev) => { ev.preventDefault(); if (label) void run(() => api.renameProviderAccount(providerId, a.id, label), () => setRenaming(undefined)); }}>
                <label>
                  <span className="sr-only">{tr("settings.accounts.labelField")}</span>
                  <input value={draft} maxLength={PROVIDER_ACCOUNT_LABEL_MAX} autoFocus data-testid={`provider-account-label-${a.id}`} onChange={(ev) => setDraft(ev.target.value)} onKeyDown={(ev) => { if (ev.key === "Escape") setRenaming(undefined); }} />
                </label>
                <button type="submit" className="primary" disabled={busy || !label} data-testid={`provider-account-save-${a.id}`}>{tr("settings.accounts.save")}</button>
                <button type="button" disabled={busy} onClick={() => setRenaming(undefined)}>{tr("settings.providers.cancel")}</button>
              </form>
            ) : (
              <div className="row">
                <strong className="provider-account-label">{a.label}</strong>
                <span className={a.signedIn ? "provider-state on" : "provider-state todo"}>{a.signedIn ? tr("settings.providers.state.signedIn") : tr("settings.providers.state.notSignedIn")}</span>
                <button type="button" disabled={busy} data-testid={`provider-account-rename-${a.id}`} onClick={() => { setRenaming(a.id); setDraft(a.label); setError(undefined); }}>{tr("settings.accounts.rename")}</button>
                {a.signedIn && confirming !== a.id ? <button type="button" disabled={busy} data-testid={`provider-account-signout-${a.id}`} onClick={() => setConfirming(a.id)}>{tr("settings.providers.signOut")}</button> : null}
              </div>
            )}
            {confirming === a.id ? (
              <div className="provider-confirm" role="alertdialog" aria-label={tr("settings.accounts.signOutAsk", { name: a.label })} data-testid={`provider-account-ask-${a.id}`}>
                <p><strong>{tr("settings.accounts.signOutAsk", { name: a.label })}</strong> {tr("settings.accounts.signOutWarn")}</p>
                <div className="row">
                  <button type="button" className="danger" autoFocus disabled={busy} data-testid={`provider-account-confirm-${a.id}`} onClick={() => void run(() => api.signOutProviderAccount(providerId, a.id), () => setConfirming(undefined))}>{tr("settings.providers.signOut")}</button>
                  <button type="button" disabled={busy} onClick={() => setConfirming(undefined)}>{tr("settings.providers.cancel")}</button>
                </div>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      {error ? <p className="error" role="alert" data-testid={`provider-accounts-error-${providerId}`}>{error}</p> : null}
    </div>
  );
}
