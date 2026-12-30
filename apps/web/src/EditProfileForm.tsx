import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { ORG_LIMITS, type AgentProfile, type ProfileVersion } from "./contract";
import { profileErrorText } from "./formError";
import { draftOf, ProfileFields, profileTooLong, type ProfileDraft } from "./ProfileFields";
import { ApiError, type Api } from "./api";
import { useT } from "./i18n";
import { tryAgainText } from "./notEncrypted";
import { reportedWhen, type AgentReport } from "./reportStatus";
import { ProfileHistory } from "./ProfileHistory";
import { RunbooksPanel } from "./RunbooksPanel";
import { useFocusOnOpen } from "./focusOnOpen";
import { useReturnFocus } from "./modalFocus";
import { useFocusAfter } from "./focusAfter";

export interface AgentChange { profile?: Partial<AgentProfile>; org?: { team: string }; web?: boolean; browser?: boolean }

/**
 * Owner-only profile editor. Sends only what changed; an emptied field is sent as "" to clear it.
 * Turning web access on needs an explicit acknowledgement first (off by default; it opens the internet).
 * The browser (agent-browser B2) needs web: it is disabled while web is off, and turning web off turns it off.
 */
/** D106 part 4: a room the agent is a member of, as the conversation list already has it. */
export interface ProfileRoom { readonly id: string; readonly title: string; readonly purpose?: string | undefined }

/** D125: the fields a manager may write, as the owner reads them. */
export const MANAGER_FIELDS = { role: "profile.mf.role", description: "profile.mf.description", skills: "profile.mf.skills", startingMemory: "profile.mf.startingMemory", instructions: "profile.mf.instructions", team: "profile.mf.team" } as const;
export type ManagerField = keyof typeof MANAGER_FIELDS;

export function EditProfileForm({ name, profile, team = "", web = false, browser = false, browserAllowed = true, hostAgent = false, rooms, onOpenRoom, report, onClearReport, profileBy, personName, peerBudget, peerConversations, access, sharing, skills, agentId, api, proposalChanges = 0, onSignedOut, onProfileChanged, onSave, onCancel }: {
  /** D125, owner only: which fields a manager wrote (person ids). The agent treats them as a member's words until the owner saves them. */
  profileBy?: Partial<Record<ManagerField, string>> | undefined;
  /** D125: a person's name for the note; "a manager" when unknown. */
  personName?: ((personId: string) => string | undefined) | undefined;
  name: string; profile: AgentProfile; team?: string; web?: boolean; browser?: boolean; browserAllowed?: boolean;
  /** D114: a host agent has no container, so no web access or browser to switch (the server refuses them). */
  hostAgent?: boolean;
  /** D106 part 4: its rooms; undefined hides the section (a member's view, or no list yet). */
  /** report_status: the status it last reported (plain text, the agent's own words). */
  report?: AgentReport | undefined;
  /** D124: the owner clears it (DELETE /api/agents/:id/report). */
  onClearReport?: (() => Promise<void>) | undefined;
  rooms?: readonly ProfileRoom[] | undefined; onOpenRoom?: ((id: string) => void) | undefined;
  /** C3 (D82): the agent's total peer budget field, saved on its own; given only with features.sharedAgents. */
  peerBudget?: ReactNode;
  /** C3: "From other orgs", the agent's peer conversations; given only with features.sharedAgents. */
  peerConversations?: ReactNode;
  /** #1672 slice 5 [automapal-orcie-fe-2]: "who can do what here" for this agent (owner). */
  access?: ReactNode;
  /** #1659 slice 5 [automapal-orcie-fe-2]: the Sharing panel (SharingPanel); given only to someone who can read the agent's sharing. */
  sharing?: ReactNode;
  /** #642: the owner's Claude Code skills picker (SkillsSection); given only for the owner on a container agent whose runtime loads skills. */
  skills?: ReactNode;
  /** #576: the agent id and API for the owner-only Runbooks and History tabs; omitted when the viewer isn't the owner. */
  agentId?: string | undefined; api?: Api | undefined; proposalChanges?: number | undefined; onSignedOut?: (() => void) | undefined;
  /** #576: called after a revert or approved edit changed the agent's profile text, so the page can reload it. */
  onProfileChanged?: (() => void | Promise<void>) | undefined;
  onSave: (change: AgentChange) => Promise<void>; onCancel: () => void;
}) {
  const tr = useT();
  // #224 [automapal-orcie-frontend]: unique ids (two forms can be mounted), and the save button points at why it is off.
  const roomsTitle = useId(), saveWhy = useId();
  // #255 [automapal-orcie-frontend]: the form's error, Clear's error and the team hint get unique ids and describe the controls
  // they are about; Clear keeps focus while it works (aria-disabled, the ref stops a second press); a status line says Saving….
  const errorId = useId(), clearErrorId = useId(), teamHint = useId();
  const clearingNow = useRef(false);
  // Rooms a11y [automapal-orcie-fe-3]: the editor replaces the chat, so focus starts on its title (the next Tab is the back
  // button) instead of on the body. Closing it puts focus back on the control that opened it; that control went away with the
  // chat, so the room's member list or the agent's Profile button, which come back with the chat, take it.
  const title = useFocusOnOpen();
  useReturnFocus({ fallback: () => document.querySelector<HTMLElement>('[data-testid="member-stack"], [data-testid="edit-profile"]') });
  // Board #232 [automapal-orcie-fe-4]: Save, Keep as mine and Clear disable themselves while they work, and a cleared report
  // takes its section away, so focus would fall to the page. A failed save goes to the field the server named (else back to the
  // button); a cleared report goes to the "Its job" heading, a failed clear back to Clear.
  const focusAfter = useFocusAfter();
  const fieldTestid = (f: keyof AgentProfile) => (f === "startingMemory" ? "profile-memory" : `profile-${f}`);
  const showTabs = !!(api && agentId);
  const [tab, setTab] = useState<"profile" | "runbooks" | "history">("profile");
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [draft, setDraft] = useState<ProfileDraft>(draftOf(profile));
  const lastProfile = useRef(draftOf(profile));
  useEffect(() => {
    const next = draftOf(profile), prev = lastProfile.current;
    lastProfile.current = next;
    setDraft((cur) => {
      let changed = false;
      const out = { ...cur };
      for (const f of ["role", "description", "instructions", "skills", "startingMemory"] as const) {
        if (cur[f] === prev[f] && next[f] !== prev[f]) { out[f] = next[f]; changed = true; }
      }
      return changed ? out : cur;
    });
  }, [profile]);
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState<string | undefined>(undefined);
  const [teamDraft, setTeamDraft] = useState(team);
  const teamChanged = teamDraft.trim() !== team.trim();
  const teamTooLong = [...teamDraft].length > ORG_LIMITS.team;
  const [webOn, setWebOn] = useState(web);
  const [browserOn, setBrowserOn] = useState(web && browser);
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; field?: keyof AgentProfile } | undefined>(undefined);
  // #406 [automapal-orcie-fe-4]: Save and "Keep as mine" keep focus while busy, so focusAfter (which leaves focus on a live
  // control) would leave it there. A refusal that names a field moves focus from the pressed button (or the page) to that field,
  // once it is shown (its <details> opens on the error); focus the owner put elsewhere meanwhile is left alone.
  const [refusedFrom, setRefusedFrom] = useState<{ field: string; from: string } | undefined>(undefined);
  useEffect(() => {
    if (!refusedFrom) return;
    setRefusedFrom(undefined);
    const now = document.activeElement as HTMLElement | null;
    if (now && now !== document.body && now.isConnected && now.dataset?.testid !== refusedFrom.from) return;
    document.querySelector<HTMLElement>(`[data-testid="${refusedFrom.field}"]`)?.focus();
  }, [refusedFrom]);
  const changes: Partial<Record<keyof AgentProfile, string>> = {};
  const was = draftOf(profile);
  for (const f of ["role", "description", "instructions", "skills", "startingMemory"] as const) if (draft[f] !== was[f]) changes[f] = draft[f];
  const webChanged = webOn !== web;
  const turningOn = webChanged && webOn;
  const browserChanged = browserOn !== (web && browser);
  const tooLong = profileTooLong(draft);
  const dirty = Object.keys(changes).length > 0 || teamChanged || webChanged || browserChanged;
  const canSave = !busy && tooLong === undefined && !teamTooLong && (Object.keys(changes).length > 0 || teamChanged || webChanged || browserChanged) && (!turningOn || ack);

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!canSave) return;
    setBusy(true);
    setError(undefined);
    const change: AgentChange = {
      ...(Object.keys(changes).length > 0 ? { profile: changes } : {}),
      ...(teamChanged ? { org: { team: teamDraft.trim() } } : {}),
      ...(webChanged ? { web: webOn } : {}),
      ...(browserChanged ? { browser: browserOn } : {}),
    };
    try { await onSave(change); }
    catch (err) {
      if (err instanceof ApiError && err.code === "browser_unavailable") setBrowserOn(web && browser);
      setError({ text: profileErrorText(err), ...(err instanceof ApiError && err.field ? { field: err.field } : {}) });
      if (err instanceof ApiError && err.field) setRefusedFrom({ field: fieldTestid(err.field), from: "profile-save" }); else focusAfter({ testid: "profile-save" }); }
    finally { setBusy(false); }
  }
  // D125: the manager-written fields, and "Keep as mine", which saves them unchanged (with any edits) so they become the owner's.
  const byManager = (Object.keys(MANAGER_FIELDS) as ManagerField[]).filter((f) => typeof profileBy?.[f] === "string" && profileBy[f] !== "");
  async function keepAsMine() {
    if (busy || tooLong !== undefined || teamTooLong) return;
    setBusy(true); setError(undefined);
    const keep: Partial<Record<keyof AgentProfile, string>> = { ...changes };
    for (const f of byManager) if (f !== "team" && keep[f] === undefined) keep[f] = draft[f];
    const change: AgentChange = {
      ...(Object.keys(keep).length > 0 ? { profile: keep } : {}),
      ...(teamChanged || byManager.includes("team") ? { org: { team: teamDraft.trim() } } : {}),
      ...(webChanged ? { web: webOn } : {}),
      ...(browserChanged ? { browser: browserOn } : {}),
    };
    try { await onSave(change); } catch (err) {
      setError({ text: profileErrorText(err), ...(err instanceof ApiError && err.field ? { field: err.field } : {}) });
      if (err instanceof ApiError && err.field) setRefusedFrom({ field: fieldTestid(err.field), from: "profile-keep-mine" }); else focusAfter({ testid: "profile-keep-mine" });
    }
    finally { setBusy(false); }
  }
  function applied(version: ProfileVersion) {
    if (version.field) {
      setDraft((cur) => ({ ...cur, [version.field!]: version.to ?? "" }));
      return onProfileChanged?.();
    }
    return undefined;
  }
  const tabs = [{ id: "profile" as const, key: "profile.tab.profile" as const }, { id: "runbooks" as const, key: "profile.tab.runbooks" as const }, { id: "history" as const, key: "profile.tab.history" as const }];
  // [automapal-orcie-fe] ARIA tabs: one tab stop (roving tabindex); arrows wrap, Home/End jump, and focus follows the selection.
  function tabKey(e: KeyboardEvent<HTMLButtonElement>, i: number) {
    const n = tabs.length;
    const to = e.key === "ArrowRight" ? (i + 1) % n : e.key === "ArrowLeft" ? (i - 1 + n) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    setTab(tabs[to]!.id);
    tabRefs.current[to]?.focus();
  }
  return (
    <form className="create-form profile-form" data-testid="profile-form" onSubmit={(e) => { if (tab !== "profile") { e.preventDefault(); return; } void submit(e); }} aria-label={tr("profile.formLabel", { name })}>
      {/* #473 [automapal-orcie-fe-4]: Back beside the title, not in it, so the heading's name is only the title (as #470). */}
      <div className="profile-head"><button type="button" className="back" data-testid="back" onClick={onCancel} aria-label={tr("profile.back")}>‹</button><h1 ref={title} tabIndex={-1}>{tr("profile.title", { name })}</h1></div>
      {showTabs ? (
        <div className="profile-tabs audit-tabs" role="tablist" aria-label={tr("profile.tabs")}>
          {tabs.map((x, i) => (
            <button key={x.id} ref={(el) => { tabRefs.current[i] = el; }} type="button" role="tab" className="chip" id={`profile-tab-${x.id}`} data-testid={`profile-tab-${x.id}`}
              aria-selected={tab === x.id} tabIndex={tab === x.id ? 0 : -1} aria-controls={tab === x.id ? `profile-panel-${x.id}` : undefined}
              onKeyDown={(e) => tabKey(e, i)} onClick={() => setTab(x.id)}>{tr(x.key)}</button>
          ))}
        </div>
      ) : null}
      {tab === "profile" || !showTabs ? (
        <div className="profile-tab-panel" role="tabpanel" id="profile-panel-profile" aria-labelledby={showTabs ? "profile-tab-profile" : undefined} data-testid="profile-panel-profile">
      <p className="hint">{tr("profile.intro", { name })}</p>
      {byManager.length > 0 ? (
        <section className="profile-by confirm-card" data-testid="profile-by" aria-label={tr("profile.by.label")}>
          <p>{(() => {
            const who = [...new Set(byManager.map((f) => personName?.(profileBy![f]!) ?? tr("profile.aManager")))];
            return tr(byManager.length === 1 ? "profile.by.one" : "profile.by.many", { who: who.join(tr("profile.and")), list: byManager.map((f) => tr(MANAGER_FIELDS[f])).join(tr("profile.listSep")), name });
          })()}</p>
          <button type="button" data-testid="profile-keep-mine" disabled={!busy && (tooLong !== undefined || teamTooLong)} aria-disabled={busy || undefined} aria-describedby={error ? errorId : undefined} onClick={() => void keepAsMine()}>{busy ? tr("profile.saving") : tr("profile.keepMine")}</button>
        </section>
      ) : null}
      {report ? (
        <section className="profile-report" data-testid="profile-report" aria-label={tr("profile.report.label")}>
          <h2 className="form-section">{tr("profile.report.label")}</h2>
          <p className="profile-report-text" data-testid="profile-report-text">{report.text}</p>
          <p className="hint" data-testid="profile-report-when">{tr("profile.report.when", { when: reportedWhen(report), name })}</p>
          {onClearReport ? <button type="button" className="link" data-testid="profile-report-clear" aria-disabled={clearing || undefined} aria-describedby={clearError ? clearErrorId : undefined}
            onClick={() => { if (clearingNow.current) return; clearingNow.current = true; setClearing(true); setClearError(undefined); onClearReport().then(() => focusAfter({ testid: "profile-job" }), (e: unknown) => { setClearError(tryAgainText(e)); focusAfter({ testid: "profile-report-clear" }); }).finally(() => { clearingNow.current = false; setClearing(false); }); }}>{clearing ? tr("profile.report.clearing") : tr("profile.report.clear")}</button> : null}
          {clearError ? <p className="error" role="alert" id={clearErrorId} data-testid="profile-report-clear-error">{clearError}</p> : null}
        </section>
      ) : null}
      <h2 className="form-section" data-testid="profile-job" tabIndex={-1}>{tr("profile.job")}</h2>
      <ProfileFields value={draft} onChange={setDraft} errorField={error?.field} errorId={errorId} collapseInstructions />
      <label className="profile-field">
        <span className="label-row">{tr("profile.team")}</span>
        <input data-testid="profile-team" value={teamDraft} placeholder={tr("profile.teamPh")} onChange={(e) => setTeamDraft(e.target.value)} autoComplete="off" aria-invalid={teamTooLong || undefined} aria-describedby={teamHint} />
        <span className="hint" id={teamHint}>{tr("profile.teamHint", { max: ORG_LIMITS.team })}</span>
      </label>
      {rooms ? (
        <section className="profile-rooms" data-testid="profile-rooms" aria-labelledby={roomsTitle}>
          <h2 className="form-section" id={roomsTitle}>{tr("profile.rooms")}</h2>
          {rooms.length === 0 ? <p className="hint" data-testid="profile-rooms-none">{tr("profile.rooms.none", { name })}</p> : <>
            <p className="hint">{tr("profile.rooms.hint", { name })}</p>
            <ul>
              {rooms.map((r) => (
                <li key={r.id}>
                  {onOpenRoom && !dirty
                    ? <button type="button" className="link" data-testid="profile-room" data-id={r.id} onClick={() => onOpenRoom(r.id)}># {r.title}</button>
                    : <span data-testid="profile-room" data-id={r.id}># {r.title}</span>}
                  {r.purpose ? <span className="hint profile-room-purpose" data-testid="profile-room-purpose" title={r.purpose}>{r.purpose}</span> : null}
                </li>
              ))}
            </ul>
            {onOpenRoom && dirty ? <p className="hint" data-testid="profile-rooms-dirty">{tr("profile.rooms.dirty")}</p> : null}
          </>}
        </section>
      ) : null}
      {peerConversations}
      {access}
      {sharing}
      <h2 className="form-section">{tr("profile.use")}</h2>
      {hostAgent ? <p className="hint" data-testid="profile-host-tools">{tr("profile.hostTools", { name })}</p> : <>
      <label className="check web-toggle">
        <input type="checkbox" data-testid="profile-web" checked={webOn} onChange={(e) => { setWebOn(e.target.checked); setAck(false); if (!e.target.checked) setBrowserOn(false); }} />
        {tr("profile.web")}
      </label>
      {turningOn ? (
        <div className="web-warning" data-testid="web-warning" role="note">
          <p><strong>{tr("profile.webWarn", { name })}</strong> {tr("profile.webWarnBody", { name })}</p>
          <label className="check"><input type="checkbox" data-testid="web-confirm" checked={ack} onChange={(e) => setAck(e.target.checked)} /> {tr("profile.webConfirm")}</label>
        </div>
      ) : null}
      {browserAllowed ? (
        <>
          <label className="check web-toggle">
            <input type="checkbox" data-testid="profile-browser" checked={browserOn} disabled={!webOn} onChange={(e) => setBrowserOn(e.target.checked)} />
            {tr("profile.browser")}
          </label>
          <p className="hint" data-testid="browser-note">{tr("profile.browserNote")}</p>
          {!webOn ? <p className="hint" data-testid="browser-needs-web">{tr("profile.browserNeedsWeb")}</p> : null}
          {browserChanged ? <p className="hint" data-testid="browser-restart" role="note">{tr("profile.browserRestart", { name })}</p> : null}
        </>
      ) : null}
      </>}
      {skills}
      {peerBudget ? <><h2 className="form-section">{tr("peerBudget.title")}</h2>{peerBudget}</> : null}
      {error ? <p id={errorId} data-testid="form-error" role="alert" className="error">{error.text}</p> : null}
      <div className="actions profile-actions">
        {/* #406 [automapal-orcie-fe-4]: while saving, Save and "Keep as mine" stay focusable (aria-disabled, and submit/keepAsMine
            return while busy) so keyboard focus isn't dropped to the page; native disabled is only for "nothing to save". */}
        <button type="button" data-testid="profile-save" disabled={!canSave && !busy} aria-disabled={busy || undefined} aria-describedby={[!canSave && !busy ? saveWhy : "", error ? errorId : ""].filter(Boolean).join(" ") || undefined} onClick={() => void submit()}>{busy ? tr("profile.saving") : tr("profile.save")}</button>
        <button type="button" data-testid="form-cancel" onClick={onCancel}>{tr("common.cancel")}</button>
      </div>
      <p className="sr-only" role="status" data-testid="profile-status">{busy ? tr("profile.saving") : clearing ? tr("profile.report.clearing") : ""}</p>
      {!canSave && !busy ? <p className="hint" id={saveWhy} data-testid="profile-save-why">{tooLong ? tr("profile.why.long") : turningOn && !ack ? tr("profile.why.ack") : tr("profile.why.none")}</p> : null}
        </div>
      ) : tab === "runbooks" && api && agentId ? (
        <div className="profile-tab-panel" role="tabpanel" id="profile-panel-runbooks" aria-labelledby="profile-tab-runbooks" data-testid="profile-panel-runbooks">
          <RunbooksPanel api={api} agentId={agentId} name={name} onSignedOut={onSignedOut ?? (() => undefined)} />
        </div>
      ) : api && agentId ? (
        <div className="profile-tab-panel" role="tabpanel" id="profile-panel-history" aria-labelledby="profile-tab-history" data-testid="profile-panel-history">
          <ProfileHistory api={api} agentId={agentId} proposalChanges={proposalChanges} onSignedOut={onSignedOut ?? (() => undefined)} onApplied={applied} />
        </div>
      ) : null}
    </form>
  );
}
