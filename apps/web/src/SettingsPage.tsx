import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { focusLost, useFocusOnOpen } from "./focusOnOpen";
import { useFocusAfter } from "./focusAfter";
import { reducedMotion } from "./motion";
import { UpdateNotice } from "./UpdateNotice";
import { ApiError, SignedOutError, versionText, type Api, type AppVersion, type ProviderSetupStatus } from "./api";
import { PairingSection } from "./Pairing";
import { connectErrorLine } from "./connectError";
import { breakAtDots, CloudSection } from "./CloudSection";
import { ProvidersSection } from "./Providers";
import { AgentsSudoSection } from "./AgentsSudoSection";
import { ConnectorsSettingsSection, type OAuthReturn } from "./ConnectorsSettingsSection";
import { takePendingOAuth } from "./McpEndpointForm";
import { SkillsSettingsSection } from "./SkillsSettingsSection";
import { VmSection } from "./VmSection";
import { SafetySection } from "./SafetySection";
import { SigninSourcesSection } from "./SigninSourcesSection";
import { SessionPolicySection } from "./SessionPolicySection";
import { BrowserSettingsSection } from "./BrowserSettingsSection";
import { NotificationsSection } from "./NotificationsSection";
import { SharedNameSection } from "./SharedNameSection";
import { DoctorSection } from "./Doctor";
import { UsageSection } from "./UsageSection";
import { ExportImportSection } from "./ExportImportSection";
import { cloudLine, maskAccount, signedInLine, type AccountView } from "./account";
import { SETTINGS_SECTIONS, type SettingsSection } from "./routes";
import { forbiddenText, onLanListener, tryAgainText } from "./notEncrypted";
import { LanSection } from "./LanSection";
import { TailscaleSection } from "./TailscaleSection";
import { LanguagePicker } from "./i18n/LanguagePicker";
import { t, useT, type TKey } from "./i18n";
import { rich } from "./i18n/rich";
import { serverForm } from "./commands";
import type { PermissionKey } from "./contract";
import { permitted } from "./permGates";
import { DevicesSection } from "./DevicesSection";
import { ExternalDevicesSection } from "./ExternalDevicesSection";

/** D122: the sub-nav, in order. `hint` is the line under each on the phone list. */
// D140: each entry reads the catalog in the current language when read (getters).
export const SECTION_TEXT: Readonly<Record<SettingsSection, { label: string; hint: string }>> = Object.fromEntries(SETTINGS_SECTIONS.map((id) =>
  [id, { get label() { return t(`settings.section.${id}` as TKey); }, get hint() { return t(`settings.section.${id}.hint` as TKey); } }])) as Record<SettingsSection, { label: string; hint: string }>;

/** Commands, the same in every language. */
const SIGNIN_CMD = "orcie signin", SIGNIN_CMD_LOCAL = "./orcie signin";

/** #463: the Settings breakpoint (styles.css max-width: 640px) where the section list is one screen and each section another. */
function phoneSettings(): boolean {
  try { return window.matchMedia?.("(max-width: 640px)").matches === true; } catch { return false; }
}

function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 403) return forbiddenText(e);
    if (e.status === 404 || e.status === 409) return t("settings.err.linkUnfinished");
  }
  return tryAgainText(e);
}

/**
 * Owner only (spec 04 section 1, D40): link the owner's Google account. Sign-in with Google goes through the Automapal
 * cloud, so there is nothing to configure here; the button shows only when this instance offers Google sign-in.
 */
/**
 * #1633 (D1632 §5) [automapal-orcie-fe-3]: the sections a session sees. A member sees Notifications, a scoped owner Usage and
 * Notifications. #1660 slice 3 [automapal-orcie-fe-2]: everyone also sees Security (their own devices). Plugins and skills need `settings.plugins` and Usage `settings.billing`; no `perms` (an older server) hides none.
 */
export function listedSections({ member = false, scoped = false, exports = false, perms }: { member?: boolean; scoped?: boolean; exports?: boolean; perms?: readonly PermissionKey[] | undefined }): readonly SettingsSection[] {
  const base: readonly SettingsSection[] = member ? ["security", "notifications"] : scoped ? ["usage", "security", "notifications"] : SETTINGS_SECTIONS.filter((id) => id !== "export" || exports);
  return base.filter((id) => (id !== "connectors" && id !== "skills" || permitted(perms, "settings.plugins")) && (id !== "usage" || permitted(perms, "settings.billing")));
}

export function SettingsPage({ perms, scoped = false, member = false, account = {}, api, invites = false, invitesChanges = 0, vm = false, version, onSignedOut, onBack, linkPending, linkFailed = false, onProvidersChanged, claudeOpen = false, onClaudeOpened, onOpenPasswords, coOwner = false, section, onSection, twoFactor, onSetUpTwoFactor, exports = false, lan = false, tailscale = false, sharedAgents = false, remoteDms, providerSetup, setModels }: { /** #1633: the session's permission keys; undefined shows today's sections. */ perms?: readonly PermissionKey[] | undefined; /** D153: a scoped owner sees Usage and (#1444) Notifications only (the other sections read full-owner routes). */ scoped?: boolean;
  /** #1456 [automapal-orcie-fe-3]: a member sees Notifications only (GET/PUT /api/me/notifications are any approved person's; the rest are the owner's). */ member?: boolean; /** #454: each agent's set model by id (Usage flags a turn that ran on another). */ setModels?: ReadonlyMap<string, string> | undefined; account?: AccountView; api: Api; invites?: boolean; invitesChanges?: number; vm?: boolean; version?: AppVersion | null | undefined; onSignedOut: () => void; onBack?: (() => void) | undefined; linkPending: boolean; linkFailed?: boolean; onProvidersChanged?: (() => void) | undefined; claudeOpen?: boolean; onClaudeOpened?: (() => void) | undefined; onOpenPasswords?: (() => void) | undefined; /** D115: a co-owner doesn't see the first owner's Google link, passwords or cloud, and can't switch relaxed mode. */ coOwner?: boolean;
  /** D122: the section in the address (/settings/<id>); none: the list on a phone, Account on a wider screen. */
  section?: SettingsSection | undefined; onSection?: ((s: SettingsSection | undefined) => void) | undefined;
  /** D131: whether this session has two-step (export and import need it); undefined when not known. */
  twoFactor?: boolean | undefined; onSetUpTwoFactor?: (() => void) | undefined;
  /** D131: the server serves export and import (`features.exports`); off, the section isn't listed or shown. */
  exports?: boolean;
  /** D136: the server serves GET /api/lan (`features.lan`); off, the home-network line isn't shown. */
  lan?: boolean;
  /** C3 (D82): the server serves the shared-agent routes (`features.sharedAgents`); off, no peer has a share button. */
  sharedAgents?: boolean;
  /** C3: the stream's per-DM counters (`remotedm.updated`); an open remote DM refetches when its counter bumps. */
  remoteDms?: Readonly<Record<string, number>> | undefined;
  /** #385: live provider setup progress from the `provider-setup` stream event, by provider id. */
  providerSetup?: Readonly<Record<string, ProviderSetupStatus>> | undefined;
  /** D107: the server serves GET /api/tailscale (`features.tailscale`); off, the Tailscale line isn't shown. */
  tailscale?: boolean }) {
  const tr = useT();
  const [google, setGoogle] = useState<boolean | undefined>(undefined);
  const [linked, setLinked] = useState<boolean | undefined>(undefined);
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  // #191: what became of the last language change, said politely next to the picker (saved, or kept in this browser only).
  const [langNote, setLangNote] = useState<"saved" | "failed" | undefined>(undefined);
  const finishing = useRef(false);

  const fail = useCallback((e: unknown) => { if (e instanceof SignedOutError) onSignedOut(); else setNote({ ok: false, text: errorText(e) }); }, [onSignedOut]);
  const load = useCallback(async () => {
    try {
      const [m, people] = await Promise.all([api.authMethods(), api.people()]);
      setGoogle(m.google);
      setLinked(people.find((p) => p.id === "owner")?.googleLinked === true); // D115: the first owner's own record
    } catch (e) { fail(e); }
  }, [api, fail]);
  useEffect(() => { if (!scoped && !member) void load(); }, [load, scoped, member]);

  useEffect(() => {
    if (!linkFailed) return;
    window.history.replaceState(window.history.state, "", "/settings");
    setNote({ ok: false, text: t("settings.google.linkFailed") });
  }, [linkFailed]);

  // Back from Google: finish the link in this tab, which holds the session that started it.
  useEffect(() => {
    if (!linkPending || finishing.current) return;
    finishing.current = true;
    window.history.replaceState(window.history.state, "", "/settings");
    api.completeGoogleLink().then(() => { setNote({ ok: true, text: t("settings.google.linked") }); void load(); })
      // D110: a member's or a blocked Google account says why, in the page's own words for the code.
      .catch((e: unknown) => { if (e instanceof ApiError && (e.code === "google_account_is_member" || e.code === "google_account_disabled")) setNote({ ok: false, text: connectErrorLine(e.code) }); else fail(e); });
  }, [linkPending, api, load, fail]);

  // The cloud section sits further down (owner, 0.0.96: the Connect button wasn't found); bring it into view and to the name field.
  // D122: a jump goes to the section first, then brings the element into view once that section has rendered.
  function jump(to: SettingsSection, find: () => HTMLElement | null, focus: (el: HTMLElement) => void) {
    onSection?.(to);
    let tries = 0;
    const go = () => {
      const el = find();
      if (el) { el.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "start" }); focus(el); }
      else if (++tries < 20) requestAnimationFrame(go);
    };
    requestAnimationFrame(go);
  }
  const toCloud = () => jump("connections", () => document.getElementById("cloud-section"), (el) => el.querySelector<HTMLInputElement>("input")?.focus({ preventScroll: true }));
  const toProviders = () => jump("providers", () => document.querySelector<HTMLElement>("[data-testid=providers-section]"), (el) => el.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true }));

  // [automapal-orcie-fe-2] #297: Unlink stays focusable while it saves (aria-disabled, #858), and once it is gone focus moves to
  // the Link button that takes its place (or the cloud button when Google sign-in isn't set up), never to the page.
  const unlinking = useRef(false);
  const focusAfter = useFocusAfter();
  async function unlink() {
    if (unlinking.current) return;
    unlinking.current = true; setBusy(true); setNote(undefined);
    try { await api.unlinkGoogle(); setNote({ ok: true, text: t("settings.google.unlinked") }); focusAfter({ testid: google ? "google-link" : "google-to-cloud" }); await load(); }
    catch (err) { fail(err); }
    finally { unlinking.current = false; setBusy(false); }
  }

  // The Claude card opening (banner, Home step, back from two-step set-up) shows AI providers; a Google link return shows Account.
  // An older /settings?open=claude address: move to the AI providers section, so the card stays in view once it has opened.
  useEffect(() => { if (claudeOpen && section === undefined) onSection?.("providers"); }, [claudeOpen, section, onSection]);
  // #1364 slice 6 [automapal-orcie-fe-3]: back from an MCP server's sign-in (/settings?mcp_oauth=back or =error). The word comes
  // off the address (so Back or a reload doesn't finish it twice) with the sign-in this tab started, and Connectors finishes it.
  const [oauthLanded] = useState<OAuthReturn | undefined>(() => {
    const how = new URLSearchParams(window.location.search).get("mcp_oauth");
    if (how !== "back" && how !== "error") return undefined;
    window.history.replaceState(window.history.state, "", window.location.pathname);
    const pending = takePendingOAuth();
    return { how, ...(pending ? { pending } : {}) };
  });
  const [oauthReturn, setOAuthReturn] = useState(oauthLanded);
  useEffect(() => { if (oauthLanded && !scoped && !member && section === undefined) onSection?.("connectors"); }, [oauthLanded, scoped, member, section, onSection]);
  const listed = listedSections({ member, scoped, exports, perms });
  const fallback: SettingsSection = member ? "notifications" : scoped ? "usage" : claudeOpen ? "providers" : oauthLanded ? "connectors" : "account";
  const shown: SettingsSection = section !== undefined && listed.includes(section) ? section : listed.includes(fallback) ? fallback : listed[0] ?? "notifications";
  const listOnPhone = section === undefined && !claudeOpen && !oauthLanded;
  const sections: Readonly<Record<SettingsSection, () => ReactNode>> = {
    account: () => <>
      {/* D140: the language here is also kept as this person's setting, for their other browsers. */}
      <p className="settings-language"><LanguagePicker testId="settings-language" onChange={(l) => {
        setLangNote(undefined);
        void api.saveLocale(l).then(() => setLangNote("saved"), () => setLangNote("failed"));
      }} /> <span className={`settings-language-status${langNote === "failed" ? " error" : ""}`} role="status" data-testid="settings-language-status">{langNote ? tr(`settings.language.${langNote}`) : null}</span></p>
      {account.me ? <>
        <h2>{tr("settings.account.heading")}</h2>
        <div className="account-lines" data-testid="settings-account">
          {/* D99 (lead): the Google account is masked everywhere in Settings, never in full next to a masked copy, since this page
              can be opened through the public address. */}
          {account.owner ? <p data-testid="settings-owner">{rich(tr("settings.account.owner"), { email: <strong>{maskAccount(account.owner.email)}</strong> })}</p> : null}
          <p data-testid="settings-signed-in">{signedInLine({ ...account.me, email: maskAccount(account.me.email) })}</p>
          {account.cloud ? <p data-testid="settings-cloud">{breakAtDots(cloudLine(account.cloud) ?? "")}</p> : null}
        </div>
      </> : null}
      {/* D115 (owner): a co-owner has every owner setting except the first owner's own Google sign-in, which only they link. */}
      {coOwner ? null : <>
      <h2>{tr("settings.google.heading")}</h2>
      {google === undefined ? <p role="status">{tr("common.loading")}</p> : linked
        ? <p>{tr("settings.google.linkedLine")} <button type="button" className="link" data-testid="google-unlink" aria-disabled={busy} onClick={() => void unlink()}>{tr("settings.google.unlink")}</button></p>
        : google
          ? <p>{tr("settings.google.linkLead")} <a className="google-signin" data-testid="google-link" href="/api/auth/google/link">{tr("settings.google.link")}</a></p>
          : <p className="admin-sub" data-testid="google-status">{rich(tr("settings.google.notSetUp"), { cmd: <code>{SIGNIN_CMD}</code>, cmd2: <code>{SIGNIN_CMD_LOCAL}</code>, cmd3: <code>{serverForm(SIGNIN_CMD)}</code> })}<br /><button type="button" className="to-cloud" data-testid="google-to-cloud" onClick={toCloud}>{tr("settings.google.toCloud")}</button></p>}
      </>}
    </>,
    security: () => <DevicesSection api={api} onSignedOut={onSignedOut} />,
    notifications: () => <NotificationsSection api={api} onSignedOut={onSignedOut} />,
    providers: () => <ProvidersSection api={api} onSignedOut={onSignedOut} onChanged={onProvidersChanged} providerSetup={providerSetup} claudeOpen={claudeOpen} onClaudeOpened={onClaudeOpened} />,
    agents: () => <AgentsSudoSection api={api} onSignedOut={onSignedOut} vault={onOpenPasswords !== undefined} />,
    skills: () => <SkillsSettingsSection api={api} onSignedOut={onSignedOut} onSetUpTwoFactor={onSetUpTwoFactor} />,
    connectors: () => <ConnectorsSettingsSection api={api} onSignedOut={onSignedOut} onSetUpTwoFactor={onSetUpTwoFactor} twoFactor={twoFactor} oauthReturn={oauthReturn} onOAuthTaken={() => setOAuthReturn(undefined)} />,
    browser: () => <BrowserSettingsSection api={api} onSignedOut={onSignedOut} />,
    safety: () => <SafetySection api={api} onSignedOut={onSignedOut} />,
    signin: () => <><SigninSourcesSection api={api} onSignedOut={onSignedOut} /><SessionPolicySection api={api} onSignedOut={onSignedOut} /></>,
    connections: () => <>
      <CloudSection api={api} onSignedOut={onSignedOut} account={account.cloud?.account} lan={onLanListener(api.listener)} />
      <PairingSection api={api} invites={invites} invitesChanges={invitesChanges} onSignedOut={onSignedOut} sharedAgents={sharedAgents} {...(remoteDms ? { remoteDms } : {})} />
      <SharedNameSection api={api} onSignedOut={onSignedOut} />
      {lan ? <LanSection api={api} onSignedOut={onSignedOut} /> : null}
      {tailscale ? <TailscaleSection api={api} onSignedOut={onSignedOut} /> : null}
    </>,
    // #1661 slice 3 [automapal-orcie-fe-2]: the devices running the owner's external agents.
    external: () => <ExternalDevicesSection api={api} onSignedOut={onSignedOut} />,
    usage: () => <UsageSection api={api} onSignedOut={onSignedOut} setModels={setModels} />,
    export: () => <ExportImportSection api={api} onSignedOut={onSignedOut} twoFactor={twoFactor} onSetUpTwoFactor={onSetUpTwoFactor} />,
    system: () => <>
      <DoctorSection api={api} onSignedOut={onSignedOut} onOpenProviders={toProviders} />
      {vm ? <VmSection api={api} onSignedOut={onSignedOut} /> : null}
      <h2>{tr("settings.about")}</h2>
      <p data-testid="settings-version">{version ? `${versionText(version)}.` : version === null ? tr("settings.versionUnknown") : null}</p>
      <UpdateNotice api={api} onSignedOut={onSignedOut} testId="settings-update" />
    </>,
  };
  // #463: opening Settings moves focus to its title, so the next Tab is inside the page. Picking a section leaves focus in
  // the list on a wider screen; on a phone the list screen goes away, so the section's title takes focus, never the page body.
  const titleRef = useFocusOnOpen();
  const prevSection = useRef(section);
  useEffect(() => {
    const left = prevSection.current;
    const picked = left !== section && section !== undefined;
    prevSection.current = section;
    // [automapal-orcie-fe-3] Back to the list on a phone: focus stayed on Back, which now reads "Back to conversations", so a
    // second Enter left Settings. Focus goes to the row of the section just left instead (the title if that row isn't shown).
    if (section === undefined && left !== undefined && phoneSettings()) {
      const row = document.querySelector<HTMLElement & { checkVisibility?: () => boolean }>(`[data-testid="settings-nav-${left}"]`);
      if (row && row.checkVisibility?.() !== false) { row.focus(); return; }
      titleRef.current?.focus();
      return;
    }
    if (focusLost() || (picked && phoneSettings())) titleRef.current?.focus();
  }, [section, titleRef]);
  // On a phone the list is one screen and each section another, so Back from a section goes to the list.
  const back = section !== undefined && onSection ? () => onSection(undefined) : onBack;
  const hintId = useId();

  return (
    <section className={listOnPhone ? "admin settings-page settings-list-only" : "admin settings-page"} data-testid="settings-page" aria-label={tr("side.settings")}>
      <h1 ref={titleRef} tabIndex={-1} data-testid="settings-title">{back ? <button type="button" className="back" data-testid="back" onClick={back} aria-label={section !== undefined && onSection ? tr("settings.back") : tr("gs.back")}>‹</button> : null}
        <span className="settings-title">{tr("side.settings")}</span>
        {section !== undefined && listed.includes(section) ? <span className="settings-title-section" data-testid="settings-title-section">{SECTION_TEXT[section].label}</span> : null}</h1>
      {/* [automapal-orcie-fe-3] The polite region is always there, so a saved note put into it is read out (a status that
          arrives already holding its words often isn't); an error is an alert, which is read when it appears. */}
      <div role="status">{note?.ok ? <p className="admin-ok" data-testid="settings-note">{note.text}</p> : null}</div>
      {note && !note.ok ? <p className="error" role="alert" data-testid="settings-note">{note.text}</p> : null}
      <div className="settings-layout">
        <nav className="settings-nav" aria-label={tr("settings.nav")} data-testid="settings-nav">
          <ul>
            {listed.map((id) => (
              <li key={id}>
                {/* [automapal-orcie-fe-3] The row is named by its label alone and described by its hint: inside the name they ran
                    together ("Account & sign-inWho is signed in"). */}
                <button type="button" className="settings-nav-item" data-testid={`settings-nav-${id}`} aria-current={shown === id ? "page" : undefined} aria-describedby={`${hintId}-${id}`} onClick={() => onSection?.(id)}>
                  <span className="settings-nav-label">{SECTION_TEXT[id].label}</span>
                  <span className="settings-nav-hint" id={`${hintId}-${id}`} aria-hidden="true">{SECTION_TEXT[id].hint}</span>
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
