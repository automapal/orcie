import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import { PairingSection } from "./Pairing";
import { ProvidersSection } from "./Providers";
import { pageIsStale, shortCommit, WEB_COMMIT, type RunningVersion } from "./version";

function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 403) return "You are not allowed to do that.";
    if (e.status === 404 || e.status === 409) return "Linking didn't finish. Start again from this page.";
  }
  return "That didn't work. Try again.";
}

/**
 * Owner only (spec 04 section 1, D40): link the owner's Google account. Sign-in with Google goes through the Automapal
 * cloud, so there is nothing to configure here; the button shows only when this instance offers Google sign-in.
 */
export function SettingsPage({ api, onSignedOut, onBack, linkPending, linkFailed = false, running }: { api: Api; onSignedOut: () => void; onBack?: (() => void) | undefined; linkPending: boolean; linkFailed?: boolean; running?: RunningVersion | undefined }) {
  const [google, setGoogle] = useState<boolean | undefined>(undefined);
  const [linked, setLinked] = useState<boolean | undefined>(undefined);
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const finishing = useRef(false);

  const fail = useCallback((e: unknown) => { if (e instanceof SignedOutError) onSignedOut(); else setNote({ ok: false, text: errorText(e) }); }, [onSignedOut]);
  const load = useCallback(async () => {
    try {
      const [m, people] = await Promise.all([api.authMethods(), api.people()]);
      setGoogle(m.google);
      setLinked(people.find((p) => p.role === "owner")?.googleLinked === true);
    } catch (e) { fail(e); }
  }, [api, fail]);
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

  async function unlink() {
    setBusy(true); setNote(undefined);
    try { await api.unlinkGoogle(); setNote({ ok: true, text: "Your Google account is no longer linked." }); await load(); }
    catch (err) { fail(err); }
    finally { setBusy(false); }
  }

  return (
    <section className="admin" data-testid="settings-page" aria-label="Settings">
      <h1>{onBack ? <button type="button" className="back" data-testid="back" onClick={onBack} aria-label="Back to conversations">‹</button> : null}Settings</h1>
      <p className="admin-sub page-lead">Your account, the AI providers your agents think with, and other Orcies this one works with.</p>
      {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} data-testid="settings-note">{note.text}</p> : null}
      <h2>Your Google account</h2>
      {google === undefined ? <p>Loading…</p> : linked
        ? <p>Linked. Signing in with it still asks for your two-factor code. <button type="button" className="link" data-testid="google-unlink" disabled={busy} onClick={() => void unlink()}>Unlink</button></p>
        : google
          ? <p>Link your Google account to sign in as the owner from other devices. <a className="google-signin" data-testid="google-link" href="/api/auth/google/link">Link my Google account</a></p>
          : <p className="admin-sub" data-testid="google-status">Signing in with Google isn't set up on this Orcie yet: it comes with connecting this Orcie to the Automapal cloud. For now, get a sign-in link by running <code>./orcie signin</code> in the Orcie folder on the computer running Orcie.</p>}
      <ProvidersSection api={api} onSignedOut={onSignedOut} />
      <PairingSection api={api} onSignedOut={onSignedOut} />
      <AboutSection running={running} />
    </section>
  );
}

/** Which Orcie runs and which build this page is, to quote when reporting a problem or checking an update took. */
function AboutSection({ running }: { running: RunningVersion | undefined }) {
  const [copied, setCopied] = useState(false);
  const stale = pageIsStale(running, WEB_COMMIT);
  const lines = [
    `Orcie: ${running ? (running.release ? running.version : "development build") : "unknown"}`,
    `Server commit: ${running?.commit || "unknown"}`,
    `This page: ${WEB_COMMIT || "unknown"}`,
  ];
  const copy = () => { void navigator.clipboard?.writeText(lines.join("\n")).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }).catch(() => undefined); };
  return (
    <section data-testid="about-section" aria-labelledby="about-h">
      <h2 id="about-h">About this Orcie</h2>
      <p className="admin-sub page-lead">Which version is running. Quote it when you report a problem.</p>
      <dl className="about-list">
        <dt>Version</dt>
        <dd data-testid="about-version">{running ? (running.release ? running.version : "Development build (from a source checkout)") : "Unknown"}</dd>
        <dt>Server commit</dt>
        <dd><code data-testid="about-commit" title={running?.commit || undefined}>{running?.commit ? shortCommit(running.commit) : "Unknown"}</code></dd>
        <dt>This page</dt>
        <dd><code data-testid="about-page" title={WEB_COMMIT || undefined}>{WEB_COMMIT ? shortCommit(WEB_COMMIT) : "Unknown"}</code>
          {stale ? <> <span className="about-stale" data-testid="about-stale">older than the server</span> <button type="button" className="link" data-testid="about-reload" onClick={() => window.location.reload()}>Reload</button></>
            : running?.commit && WEB_COMMIT ? <span className="admin-sub"> (matches the server)</span> : null}</dd>
      </dl>
      <button type="button" className="so-copy" data-testid="about-copy" onClick={copy}>{copied ? "Copied" : "Copy version details"}</button>
    </section>
  );
}
