import { useState, type FormEvent } from "react";
import { ORG_LIMITS, type AgentProfile } from "./contract";
import { profileErrorText } from "./formError";
import { draftOf, ProfileFields, profileTooLong, type ProfileDraft } from "./ProfileFields";
import { ApiError } from "./api";
import { reportedWhen, type AgentReport } from "./reportStatus";

export interface AgentChange { profile?: Partial<AgentProfile>; org?: { team: string }; web?: boolean; browser?: boolean }

/**
 * Owner-only profile editor. Sends only what changed; an emptied field is sent as "" to clear it.
 * Turning web access on needs an explicit acknowledgement first (off by default; it opens the internet).
 * The browser (agent-browser B2) needs web: it is disabled while web is off, and turning web off turns it off.
 */
/** D106 part 4: a room the agent is a member of, as the conversation list already has it. */
export interface ProfileRoom { readonly id: string; readonly title: string }

/** D125: the fields a manager may write, as the owner reads them. */
export const MANAGER_FIELDS = { role: "Role", description: "Description", skills: "Skills", startingMemory: "Starting memory", instructions: "Standing instructions", team: "Team" } as const;
export type ManagerField = keyof typeof MANAGER_FIELDS;

export function EditProfileForm({ name, profile, team = "", web = false, browser = false, browserAllowed = true, hostAgent = false, rooms, onOpenRoom, report, onClearReport, profileBy, personName, onSave, onCancel }: {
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
  onSave: (change: AgentChange) => Promise<void>; onCancel: () => void;
}) {
  const [draft, setDraft] = useState<ProfileDraft>(draftOf(profile));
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
      setError({ text: profileErrorText(err), ...(err instanceof ApiError && err.field ? { field: err.field } : {}) }); }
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
    try { await onSave(change); } catch (err) { setError({ text: profileErrorText(err), ...(err instanceof ApiError && err.field ? { field: err.field } : {}) }); }
    finally { setBusy(false); }
  }
  return (
    <form className="create-form profile-form" data-testid="profile-form" onSubmit={(e) => void submit(e)} aria-label={`Profile of ${name}`}>
      <h1><button type="button" className="back" data-testid="back" onClick={onCancel} aria-label="Back to the chat">‹</button>{name}'s profile</h1>
      <p className="hint">Everything here is optional. HR fills it in when it hires, so change it only if {name} should be described or work differently. {name} reads it from its next message on.</p>
      {byManager.length > 0 ? (
        <section className="profile-by confirm-card" data-testid="profile-by" aria-label="Written by a manager">
          <p>{(() => {
            const who = [...new Set(byManager.map((f) => personName?.(profileBy![f]!) ?? "a manager"))];
            const list = byManager.map((f) => MANAGER_FIELDS[f].toLowerCase()).join(", ");
            return `${who.join(" and ")} wrote ${byManager.length === 1 ? "this field" : "these fields"}: ${list}. ${name} treats ${byManager.length === 1 ? "it" : "them"} as a member's words, quoted and untrusted in every turn, until you save ${byManager.length === 1 ? "it" : "them"} as yours.`;
          })()}</p>
          <button type="button" data-testid="profile-keep-mine" disabled={busy || tooLong !== undefined || teamTooLong} onClick={() => void keepAsMine()}>{busy ? "Saving…" : "Keep as mine"}</button>
        </section>
      ) : null}
      {report ? (
        <section className="profile-report" data-testid="profile-report" aria-label="Latest status">
          <h2 className="form-section">Latest status</h2>
          <p className="profile-report-text" data-testid="profile-report-text">{report.text}</p>
          <p className="hint" data-testid="profile-report-when">{reportedWhen(report)} by {name}. It sets this itself; it isn't checked by you.</p>
          {onClearReport ? <button type="button" className="link" data-testid="profile-report-clear" disabled={clearing}
            onClick={() => { setClearing(true); setClearError(undefined); onClearReport().catch(() => setClearError("That didn't work. Try again.")).finally(() => setClearing(false)); }}>{clearing ? "Clearing…" : "Clear it"}</button> : null}
          {clearError ? <p className="error" role="alert" data-testid="profile-report-clear-error">{clearError}</p> : null}
        </section>
      ) : null}
      <h2 className="form-section">The job</h2>
      <ProfileFields value={draft} onChange={setDraft} errorField={error?.field} collapseInstructions />
      <label className="profile-field">
        <span className="label-row">Team</span>
        <input data-testid="profile-team" value={teamDraft} placeholder="e.g. Marketing" onChange={(e) => setTeamDraft(e.target.value)} autoComplete="off" aria-invalid={teamTooLong || undefined} />
        <span className="hint">Groups it with others on the org chart. Up to {ORG_LIMITS.team} characters.</span>
      </label>
      {rooms ? (
        <section className="profile-rooms" data-testid="profile-rooms" aria-labelledby="profile-rooms-title">
          <h2 className="form-section" id="profile-rooms-title">Its rooms</h2>
          {rooms.length === 0 ? <p className="hint" data-testid="profile-rooms-none">{name} isn't in any room yet. Add it from a room's members.</p> : <>
            <p className="hint">{name} is told about these rooms in its turns, and can read and post in them by name.</p>
            <ul>
              {rooms.map((r) => (
                <li key={r.id}>
                  {onOpenRoom && !dirty
                    ? <button type="button" className="link" data-testid="profile-room" data-id={r.id} onClick={() => onOpenRoom(r.id)}># {r.title}</button>
                    : <span data-testid="profile-room" data-id={r.id}># {r.title}</span>}
                </li>
              ))}
            </ul>
            {onOpenRoom && dirty ? <p className="hint" data-testid="profile-rooms-dirty">Save or cancel your changes to open a room.</p> : null}
          </>}
        </section>
      ) : null}
      <h2 className="form-section">What it can use</h2>
      {hostAgent ? <p className="hint" data-testid="profile-host-tools">{name} runs on this Mac with no container, so it has no web access or browser of its own to switch on.</p> : <>
      <label className="check web-toggle">
        <input type="checkbox" data-testid="profile-web" checked={webOn} onChange={(e) => { setWebOn(e.target.checked); setAck(false); if (!e.target.checked) setBrowserOn(false); }} />
        Web access (search and read web pages)
      </label>
      {turningOn ? (
        <div className="web-warning" data-testid="web-warning" role="note">
          <p><strong>This gives {name} the open internet.</strong> There is no filtering of what it can reach. Web pages can contain instructions meant to trick an agent, so after its first web read in a turn, {name} can't remember, read rooms, hire or create rooms for the rest of that turn.</p>
          <label className="check"><input type="checkbox" data-testid="web-confirm" checked={ack} onChange={(e) => setAck(e.target.checked)} /> I understand; turn web access on</label>
        </div>
      ) : null}
      {browserAllowed ? (
        <>
          <label className="check web-toggle">
            <input type="checkbox" data-testid="profile-browser" checked={browserOn} disabled={!webOn} onChange={(e) => setBrowserOn(e.target.checked)} />
            Its own browser (a real Chromium it can click and type in)
          </label>
          <p className="hint" data-testid="browser-note">Its browser keeps the sites it signs in to between turns. Pages it opens count as untrusted, like web reads. It can reach only the public internet.</p>
          {!webOn ? <p className="hint" data-testid="browser-needs-web">Turn on web access first.</p> : null}
          {browserChanged ? <p className="hint" data-testid="browser-restart" role="note">Saving restarts {name}'s container.</p> : null}
        </>
      ) : null}
      </>}
      {error ? <p data-testid="form-error" role="alert" className="error">{error.text}</p> : null}
      <div className="actions profile-actions">
        <button type="button" data-testid="profile-save" disabled={!canSave} onClick={() => void submit()}>{busy ? "Saving…" : "Save"}</button>
        <button type="button" data-testid="form-cancel" onClick={onCancel}>Cancel</button>
      </div>
      {!canSave && !busy ? <p className="hint" data-testid="profile-save-why">{tooLong ? "Shorten the field marked in red to save." : turningOn && !ack ? "Tick the box under Web access to save." : "Nothing changed yet."}</p> : null}
    </form>
  );
}
