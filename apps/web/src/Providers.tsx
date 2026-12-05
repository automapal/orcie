// Settings → AI providers (plan row P, P1): sign in to a provider with an API key, or sign out.
// The key is typed into a password field, sent once in the PUT body, and the field is cleared whatever the answer.
// It is never kept in state after the send, never in browser storage, and no answer carries it back.
// ChatGPT sign-in stays hidden until the owner answers request #7; Claude signs in with `orcie setup`.
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ApiError, SignedOutError, type Api, type ProviderInfo } from "./api";
import { OPENAI_API_KEY_PATTERN } from "./contract";

const NAMES: Record<string, string> = { claude: "Claude", openai: "OpenAI" };
/** Providers signed in with a pasted API key. ChatGPT sign-in stays off until request #7. */
const KEY_PROVIDERS = new Set(["openai"]);
const nameOf = (p: ProviderInfo) => NAMES[p.id] ?? p.label;

export function providerKeyErrorText(e: unknown, name: string): string {
  if (e instanceof ApiError) {
    if (e.code === "bad_key") return `${name} didn't accept this key. Check it and try again.`;
    if (e.code === "provider_unreachable") return `Couldn't reach ${name}. Nothing was saved. Try again.`;
    if (e.code === "sign_in_not_here") return `${name} signs in on the computer running Orcie, with orcie setup.`;
    if (e.code === "provider_unknown" || e.status === 404) return `This Orcie doesn't offer ${name} yet.`;
    if (e.code === "2fa_required") return `Saving or removing the ${name} key needs two-step sign-in. Turn it on in Settings, then try again.`;
    if (e.status === 403) return "You are not allowed to do that.";
  }
  return "That didn't work. Try again.";
}

function KeyForm({ api, provider, onSaved, onError }: { api: Api; provider: ProviderInfo; onSaved: () => void; onError: (e: unknown) => void }) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const name = nameOf(provider);
  const trimmed = key.trim();
  const malformed = provider.id === "openai" && trimmed !== "" && !OPENAI_API_KEY_PATTERN.test(trimmed);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || trimmed === "") return;
    if (malformed) { setError(`That doesn't look like an ${name} API key. It starts with sk-.`); return; }
    setBusy(true); setError(undefined);
    const sent = trimmed;
    setKey(""); // cleared at once, whatever the answer
    try { await api.saveProviderKey(provider.id, sent); onSaved(); }
    catch (err) { if (err instanceof SignedOutError) onError(err); else setError(providerKeyErrorText(err, name)); }
    finally { setBusy(false); }
  }
  return (
    <form className="provider-key" data-testid={`provider-key-form-${provider.id}`} onSubmit={(e) => void submit(e)} autoComplete="off">
      <label>{name} API key
        <input type="password" data-testid={`provider-key-${provider.id}`} value={key} autoComplete="off" spellCheck={false} placeholder="sk-…"
          aria-invalid={malformed} disabled={busy} onChange={(e) => { setKey(e.target.value); setError(undefined); }} />
      </label>
      <button type="submit" className="primary" data-testid={`provider-key-save-${provider.id}`} disabled={busy || trimmed === ""}>{busy ? "Checking…" : provider.signedIn ? "Replace key" : "Save key"}</button>
      {error ? <p className="error" role="alert" data-testid={`provider-key-error-${provider.id}`}>{error}</p> : null}
      <p className="admin-sub">Orcie checks the key with {name} once, then keeps it on the computer running Orcie. Agents never see it, and this page can't show it again.</p>
    </form>
  );
}

export function ProvidersSection({ api, onSignedOut }: { api: Api; onSignedOut: () => void }) {
  const [providers, setProviders] = useState<readonly ProviderInfo[] | undefined>(undefined);
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const fail = useCallback((e: unknown) => { if (e instanceof SignedOutError) onSignedOut(); else setNote({ ok: false, text: "The providers could not be read. Try again." }); }, [onSignedOut]);
  const load = useCallback(async () => { try { setProviders(await api.providers()); } catch (e) { fail(e); } }, [api, fail]);
  useEffect(() => { void load(); }, [load]);

  async function signOut(p: ProviderInfo) {
    setBusy(true); setNote(undefined);
    try { await api.signOutProvider(p.id); setNote({ ok: true, text: `Signed out of ${nameOf(p)}. Its agents can't answer until you sign in again.` }); await load(); }
    catch (e) { if (e instanceof SignedOutError) onSignedOut(); else setNote({ ok: false, text: providerKeyErrorText(e, nameOf(p)) }); }
    finally { setBusy(false); }
  }

  return (
    <div className="providers-section" data-testid="providers-section">
      <h2>AI providers</h2>
      {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} data-testid="providers-note">{note.text}</p> : null}
      {providers === undefined ? <p>Loading…</p> : (
        <ul className="provider-list">
          {providers.map((p) => (
            <li key={p.id} className="provider-row" data-testid={`provider-${p.id}`}>
              <p className="provider-head">
                <strong>{nameOf(p)}</strong>{" "}
                <span className={p.signedIn ? "provider-state on" : "provider-state todo"} data-testid={`provider-state-${p.id}`}>
                  {p.signedIn ? (p.kind === "api_key" ? "Signed in with an API key" : "Signed in") : "Signed out"}
                </span>
                {p.signedIn && KEY_PROVIDERS.has(p.id) ? <> <button type="button" className="link" data-testid={`provider-signout-${p.id}`} disabled={busy} onClick={() => void signOut(p)}>Sign out</button></> : null}
              </p>
              {p.id === "claude" && !p.signedIn ? <p className="admin-sub">Sign in to Claude on the computer running Orcie with <code>orcie setup</code>.</p> : null}
              {KEY_PROVIDERS.has(p.id) ? <KeyForm api={api} provider={p} onSaved={() => { setNote({ ok: true, text: `Signed in to ${nameOf(p)}.` }); void load(); }} onError={fail} /> : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
