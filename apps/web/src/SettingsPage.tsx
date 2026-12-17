import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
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
import { ExportImportSection } from "./ExportImportSection";
import { cloudLine, maskAccount, signedInLine, type AccountView } from "./account";
import { SETTINGS_SECTIONS, type SettingsSection } from "./routes";
import { forbiddenText } from "./notEncrypted";
import { LanSection } from "./LanSection";
import { TailscaleSection } from "./TailscaleSection";
import { LanguagePicker } from "./i18n/LanguagePicker";

/** D122: the sub-nav, in order. `hint` is the line under each on the phone list. */
export const SECTION_TEXT: Readonly<Record<SettingsSection, { label: string; hint: string }>> = {
  account: { label: "Account & sign-in", hint: "Who is signed in, and your Google account" },
  providers: { label: "AI providers", hint: "Claude, ChatGPT and the others your agents think with" },
  agents: { label: "Agents", hint: "Which agents have sudo in their container" },
  safety: { label: "Safety", hint: "Relaxed mode, and agents that run without a container" },
  connections: { label: "Connections", hint: "Automapal cloud, other Orcies and the shared-room name" },
  usage: { label: "Usage", hint: "Tokens and cost, by agent and by person" },
  export: { label: "Export and import", hint: "Move agents to another Orcie, or keep a copy" },
  system: { label: "System", hint: "Health checks, the Docker VM, version and updates" },
};

function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 403) return forbiddenText(e);
    if (e.status === 404 || e.status === 409) return "Linking didn't finish. Start again from this page.";
  }
  return "That didn't work. Try again.";
}

/**
 * Owner only (spec 04 section 1, D40): link the owner's Google account. Sign-in with Google goes through the Automapal
 * cloud, so there is nothing to configure here; the button shows only when this instance offers Google sign-in.
 */
export function SettingsPage({ account = {}, api, invites = false, invitesChanges = 0, vm = false, version, onSignedOut, onBack, linkPending, linkFailed = false, onProvidersChanged, claudeOpen = false, onClaudeOpened, onOpenPasswords, coOwner = false, section, onSection, twoFactor, onSetUpTwoFactor, exports = false, lan = false, tailscale = false }: { account?: AccountView; api: Api; invites?: boolean; invitesChanges?: number; vm?: boolean; version?: AppVersion | null | undefined; onSignedOut: () => void; onBack?: (() => void) | undefined; linkPending: boolean; linkFailed?: boolean; onProvidersChanged?: (() => void) | undefined; claudeOpen?: boolean; onClaudeOpened?: (() => void) | undefined; onOpenPasswords?: (() => void) | undefined; /** D115: a co-owner doesn't see the first owner's Google link, passwords or cloud, and can't switch relaxed mode. */ coOwner?: boolean;
  /** D122: the section in the address (/settings/<id>); none: the list on a phone, Account on a wider screen. */
  section?: SettingsSection | undefined; onSection?: ((s: SettingsSection | undefined) => void) | undefined;
  /** D131: whether this session has two-step (export and import need it); undefined when not known. */
  twoFactor?: boolean | undefined; onSetUpTwoFactor?: (() => void) | undefined;
  /** D131: the server serves export and import (`features.exports`); off, the section isn't listed or shown. */
  exports?: boolean;
  /** D136: the server serves GET /api/lan (`features.lan`); off, the home-network line isn't shown. */
  lan?: boolean;
  /** D107: the server serves GET /api/tailscale (`features.tailscale`); off, the Tailscale line isn't shown. */
  tailscale?: boolean }) {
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
  // D122: a jump goes to the section first, then brings the element into view once that section has rendered.
  function jump(to: SettingsSection, find: () => HTMLElement | null, focus: (el: HTMLElement) => void) {
    onSection?.(to);
    let tries = 0;
    const go = () => {
      const el = find();
      if (el) { el.scrollIntoView({ behavior: "smooth", block: "start" }); focus(el); }
      else if (++tries < 20) requestAnimationFrame(go);
    };
    requestAnimationFrame(go);
  }
  const toCloud = () => jump("connections", () => document.getElementById("cloud-section"), (el) => el.querySelector<HTMLInputElement>("input")?.focus({ preventScroll: true }));
  const toProviders = () => jump("providers", () => document.querySelector<HTMLElement>("[data-testid=providers-section]"), (el) => el.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true }));

  async function unlink() {
    setBusy(true); setNote(undefined);
    try { await api.unlinkGoogle(); setNote({ ok: true, text: "Your Google account is no longer linked." }); await load(); }
    catch (err) { fail(err); }
    finally { setBusy(false); }
  }

  // The Claude card opening (banner, Home step, back from two-step set-up) shows AI providers; a Google link return shows Account.
  // An older /settings?open=claude address: move to the AI providers section, so the card stays in view once it has opened.
  useEffect(() => { if (claudeOpen && section === undefined) onSection?.("providers"); }, [claudeOpen, section, onSection]);
  const listed = SETTINGS_SECTIONS.filter((id) => id !== "export" || exports);
  const shown: SettingsSection = section !== undefined && listed.includes(section) ? section : claudeOpen ? "providers" : "account";
  const listOnPhone = section === undefined && !claudeOpen;
  const sections: Readonly<Record<SettingsSection, () => ReactNode>> = {
    account: () => <>
      {/* D140: the language here is also kept as this person's setting, for their other browsers. */}
      <p className="settings-language"><LanguagePicker testId="settings-language" onChange={(l) => { void api.saveLocale(l).catch(() => undefined); }} /></p>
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
      {/* D115 (owner): a co-owner has every owner setting except the first owner's own Google sign-in, which only they link. */}
      {coOwner ? null : <>
      <h2>Your Google account</h2>
      {google === undefined ? <p>Loading…</p> : linked
        ? <p>Linked. Signing in with it still asks for your two-factor code. <button type="button" className="link" data-testid="google-unlink" disabled={busy} onClick={() => void unlink()}>Unlink</button></p>
        : google
          ? <p>Link your Google account to sign in as the owner from other devices. <a className="google-signin" data-testid="google-link" href="/api/auth/google/link">Link my Google account</a></p>
          : <p className="admin-sub" data-testid="google-status">Signing in with Google isn't set up on this Orcie yet: it comes with connecting this Orcie to the Automapal cloud. For now, get a sign-in link on the computer running Orcie: run <code>orcie signin</code> in Terminal (installed with Homebrew), or <code>./orcie signin</code> in the Orcie folder.<br /><button type="button" className="to-cloud" data-testid="google-to-cloud" onClick={toCloud}>Go to Automapal cloud</button></p>}
      </>}
    </>,
    providers: () => <ProvidersSection api={api} onSignedOut={onSignedOut} onChanged={onProvidersChanged} claudeOpen={claudeOpen} onClaudeOpened={onClaudeOpened} />,
    agents: () => <AgentsSudoSection api={api} onSignedOut={onSignedOut} vault={onOpenPasswords !== undefined} />,
    safety: () => <SafetySection api={api} onSignedOut={onSignedOut} />,
    connections: () => <>
      <CloudSection api={api} onSignedOut={onSignedOut} account={account.cloud?.account} />
      <PairingSection api={api} invites={invites} invitesChanges={invitesChanges} onSignedOut={onSignedOut} />
      <SharedNameSection api={api} onSignedOut={onSignedOut} />
      {lan ? <LanSection api={api} onSignedOut={onSignedOut} /> : null}
      {tailscale ? <TailscaleSection api={api} onSignedOut={onSignedOut} /> : null}
    </>,
    usage: () => <UsageSection api={api} onSignedOut={onSignedOut} />,
    export: () => <ExportImportSection api={api} onSignedOut={onSignedOut} twoFactor={twoFactor} onSetUpTwoFactor={onSetUpTwoFactor} />,
    system: () => <>
      <DoctorSection api={api} onSignedOut={onSignedOut} onOpenProviders={toProviders} />
      {vm ? <VmSection api={api} onSignedOut={onSignedOut} /> : null}
      <h2>About</h2>
      <p data-testid="settings-version">{version ? `${versionText(version)}.` : version === null ? "Version unknown." : null}</p>
      <UpdateNotice api={api} onSignedOut={onSignedOut} testId="settings-update" />
    </>,
  };
  // On a phone the list is one screen and each section another, so Back from a section goes to the list.
  const back = section !== undefined && onSection ? () => onSection(undefined) : onBack;

  return (
    <section className={listOnPhone ? "admin settings-page settings-list-only" : "admin settings-page"} data-testid="settings-page" aria-label="Settings">
      <h1>{back ? <button type="button" className="back" data-testid="back" onClick={back} aria-label={section !== undefined && onSection ? "Back to Settings" : "Back to conversations"}>‹</button> : null}
        <span className="settings-title">Settings</span>
        {section !== undefined && listed.includes(section) ? <span className="settings-title-section" data-testid="settings-title-section">{SECTION_TEXT[section].label}</span> : null}</h1>
      {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} data-testid="settings-note">{note.text}</p> : null}
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections" data-testid="settings-nav">
          <ul>
            {listed.map((id) => (
              <li key={id}>
                <button type="button" className="settings-nav-item" data-testid={`settings-nav-${id}`} aria-current={shown === id ? "page" : undefined} onClick={() => onSection?.(id)}>
                  <span className="settings-nav-label">{SECTION_TEXT[id].label}</span>
                  <span className="settings-nav-hint">{SECTION_TEXT[id].hint}</span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <div className="settings-content" data-testid={`settings-section-${shown}`} key={shown}>
          {sections[shown]()}
        </div>
      </div>
    </section>
  );
}
