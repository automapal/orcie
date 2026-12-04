import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import type { GoogleSettings } from "./contract";

function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 400) return "Google didn't accept that, or the client id or secret has the wrong form.";
    if (e.status === 403) return "You are not allowed to do that.";
    if (e.status === 404 || e.status === 409) return "Linking didn't finish. Start again from this page.";
  }
  if (e instanceof Error && /invalid client/.test(e.message)) return "Check the client id and secret: letters, digits, dots, dashes and underscores only.";
  return "That didn't work. Try again.";
}

/** Owner only (spec 04 section 1): the Google sign-in client, and linking the owner's Google account. */
export function SettingsPage({ api, onSignedOut, linkPending, linkFailed = false }: { api: Api; onSignedOut: () => void; linkPending: boolean; linkFailed?: boolean }) {
  const [google, setGoogle] = useState<GoogleSettings | undefined>(undefined);
  const [linked, setLinked] = useState<boolean | undefined>(undefined);
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const finishing = useRef(false);

  const fail = useCallback((e: unknown) => { if (e instanceof SignedOutError) onSignedOut(); else setNote({ ok: false, text: errorText(e) }); }, [onSignedOut]);
  const load = useCallback(async () => {
    try {
      const [g, people] = await Promise.all([api.googleSettings(), api.people()]);
      setGoogle(g);
      if (g.clientId && !clientId) setClientId(g.clientId);
      setLinked(people.find((p) => p.role === "owner")?.googleLinked === true);
    } catch (e) { fail(e); }
  }, [api, fail]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!linkFailed) return;
    window.history.replaceState(window.history.state, "", "/settings");
    setNote({ ok: false, text: "Linking your Google account didn't work. Try again." });
  }, [linkFailed]);

  // Back from Google: finish the link in this tab, which holds the session that started it.
  useEffect(() => {
    if (!linkPending || finishing.current) return;
    finishing.current = true;
    window.history.replaceState(window.history.state, "", "/settings");
    api.completeGoogleLink().then(() => { setNote({ ok: true, text: "Your Google account is linked. You can now sign in with it." }); void load(); }).catch(fail);
  }, [linkPending, api, load, fail]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setNote(undefined);
    try { await api.saveGoogleSettings(clientId.trim(), secret.trim()); setSecret(""); setNote({ ok: true, text: "Saved. People can now sign in with Google." }); await load(); }
    catch (err) { fail(err); }
    finally { setBusy(false); }
  }
  async function unlink() {
    setBusy(true); setNote(undefined);
    try { await api.unlinkGoogle(); setNote({ ok: true, text: "Your Google account is no longer linked." }); await load(); }
    catch (err) { fail(err); }
    finally { setBusy(false); }
  }

  return (
    <section className="admin" data-testid="settings-page" aria-label="Settings">
      <h1>Settings</h1>
      {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} data-testid="settings-note">{note.text}</p> : null}
      <h2>Sign in with Google</h2>
      {google === undefined ? <p>Loading…</p> : (
        <>
          <p className="admin-sub" data-testid="google-status">{google.configured ? "Set up: people can sign in with Google." : "Not set up yet. People can only sign in with a link from this computer."}</p>
          <p className="admin-sub">Create an OAuth client in the Google Cloud console (type "Web application") and add this as an authorized redirect URI:</p>
          <code className="admin-code" data-testid="google-redirect-uri">{google.redirectUri}</code>
          <form className="create-form admin-form" onSubmit={(e) => void save(e)}>
            <label>Client id
              <input data-testid="google-client-id" value={clientId} onChange={(e) => setClientId(e.target.value)} autoComplete="off" spellCheck={false} />
            </label>
            <label>Client secret
              <input data-testid="google-client-secret" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="new-password"
                placeholder={google.configured ? "Saved. Enter a new one to replace it." : ""} />
            </label>
            <p className="hint">The secret is stored on this computer and is never shown again.</p>
            <div className="actions"><button type="submit" data-testid="google-save" disabled={busy || !clientId.trim() || !secret.trim()}>Save</button></div>
          </form>
          <h2>Your Google account</h2>
          {linked
            ? <p>Linked. Signing in with it still asks for your two-factor code. <button type="button" className="link" data-testid="google-unlink" disabled={busy} onClick={() => void unlink()}>Unlink</button></p>
            : google.configured
              ? <p>Link your Google account to sign in as the owner from anywhere. <a className="google-signin" data-testid="google-link" href="/api/auth/google/link">Link my Google account</a></p>
              : <p className="admin-sub">Set up sign-in with Google first.</p>}
        </>
      )}
    </section>
  );
}
