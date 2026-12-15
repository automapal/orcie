import { useCallback, useEffect, useRef, useState } from "react";
import { UpdateNotice } from "./UpdateNotice";
import { ApiError, SignedOutError, versionText, type Api, type AppVersion } from "./api";
import { PairingSection } from "./Pairing";
import { connectErrorText } from "./contract";
import { breakAtDots, CloudSection } from "./CloudSection";
import { ProvidersSection } from "./Providers";
import { AgentsSudoSection } from "./AgentsSudoSection";
import { VmSection } from "./VmSection";
import { SafetySection } from "./SafetySection";
import { SharedNameSection } from "./SharedNameSection";
import { DoctorSection } from "./Doctor";
import { UsageSection } from "./UsageSection";
import { cloudLine, maskAccount, signedInLine, type AccountView } from "./account";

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
export function SettingsPage({ account = {}, api, invites = false, invitesChanges = 0, vm = false, version, onSignedOut, onBack, linkPending, linkFailed = false, onProvidersChanged, claudeOpen = false, onClaudeOpened, onOpenPasswords, coOwner = false }: { account?: AccountView; api: Api; invites?: boolean; invitesChanges?: number; vm?: boolean; version?: AppVersion | null | undefined; onSignedOut: () => void; onBack?: (() => void) | undefined; linkPending: boolean; linkFailed?: boolean; onProvidersChanged?: (() => void) | undefined; claudeOpen?: boolean; onClaudeOpened?: (() => void) | undefined; onOpenPasswords?: (() => void) | undefined; /** D115: a co-owner doesn't see the first owner's Google link, passwords or cloud, and can't switch relaxed mode. */ coOwner?: boolean }) {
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
      setLinked(people.find((p) => p.id === "owner")?.googleLinked === true); // D115: the first owner's own record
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
    api.completeGoogleLink().then(() => { setNote({ ok: true, text: "Your Google account is linked. You can now sign in with it." }); void load(); })
      // D110: a member's or a blocked Google account says why, in the page's own words for the code.
      .catch((e: unknown) => { if (e instanceof ApiError && (e.code === "google_account_is_member" || e.code === "google_account_disabled")) setNote({ ok: false, text: connectErrorText(e.code) }); else fail(e); });
  }, [linkPending, api, load, fail]);

  // The cloud section sits further down (owner, 0.0.96: the Connect button wasn't found); bring it into view and to the name field.
  function toCloud() {
    const el = document.getElementById("cloud-section");
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "start" });
    el.querySelector<HTMLInputElement>("input")?.focus({ preventScroll: true });
  }

  function toProviders() {
    const el = document.querySelector<HTMLElement>("[data-testid=providers-section]");
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
    el?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
  }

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
      {account.me ? <>
        <h2>Account</h2>
        <div className="account-lines" data-testid="settings-account">
          {/* D99 (lead): the Google account is masked everywhere in Settings, never in full next to a masked copy, since this page
              can be opened through the public address. */}
          {account.owner ? <p data-testid="settings-owner">Owner: <strong>{maskAccount(account.owner.email)}</strong></p> : null}
          <p data-testid="settings-signed-in">{signedInLine({ ...account.me, email: maskAccount(account.me.email) })}</p>
          {account.cloud ? <p data-testid="settings-cloud">{breakAtDots(cloudLine(account.cloud) ?? "")}</p> : null}
        </div>
      </> : null}
      <DoctorSection api={api} onSignedOut={onSignedOut} onOpenProviders={toProviders} />
      {/* D115 (owner): a co-owner has every owner setting except the first owner's own Google sign-in, which only they link. */}
      {coOwner ? null : <>
      <h2>Your Google account</h2>
      {google === undefined ? <p>Loading…</p> : linked
        ? <p>Linked. Signing in with it still asks for your two-factor code. <button type="button" className="link" data-testid="google-unlink" disabled={busy} onClick={() => void unlink()}>Unlink</button></p>
        : google
          ? <p>Link your Google account to sign in as the owner from other devices. <a className="google-signin" data-testid="google-link" href="/api/auth/google/link">Link my Google account</a></p>
          : <p className="admin-sub" data-testid="google-status">Signing in with Google isn't set up on this Orcie yet: it comes with connecting this Orcie to the Automapal cloud. For now, get a sign-in link on the computer running Orcie: run <code>orcie signin</code> in Terminal (installed with Homebrew), or <code>./orcie signin</code> in the Orcie folder.<br /><button type="button" className="to-cloud" data-testid="google-to-cloud" onClick={toCloud}>Go to Automapal cloud</button></p>}
      </>}
      <ProvidersSection api={api} onSignedOut={onSignedOut} onChanged={onProvidersChanged} claudeOpen={claudeOpen} onClaudeOpened={onClaudeOpened} />
      <AgentsSudoSection api={api} onSignedOut={onSignedOut} vault={onOpenPasswords !== undefined} />
      {onOpenPasswords ? <>
        <h2>Passwords</h2>
        <p className="admin-sub">Logins your agents may use for you, and which agent gets each one. <button type="button" className="link" data-testid="settings-passwords" onClick={onOpenPasswords}>Open passwords</button></p>
      </> : null}
      <SafetySection api={api} onSignedOut={onSignedOut} />
      <SharedNameSection api={api} onSignedOut={onSignedOut} />
      {vm ? <VmSection api={api} onSignedOut={onSignedOut} /> : null}
      <CloudSection api={api} onSignedOut={onSignedOut} account={account.cloud?.account} />
      <PairingSection api={api} invites={invites} invitesChanges={invitesChanges} onSignedOut={onSignedOut} />
      {/* D120: last, so its late load never moves the sections the Doctor jumps to. */}
      <UsageSection api={api} onSignedOut={onSignedOut} />
      <h2>About</h2>
      <p data-testid="settings-version">{version ? `${versionText(version)}.` : version === null ? "Version unknown." : null}</p>
      <UpdateNotice api={api} onSignedOut={onSignedOut} testId="settings-update" />
    </section>
  );
}
