import { useState, type FormEvent } from "react";
import type { AgentProfile } from "./contract";
import { profileErrorText } from "./formError";
import { ProfileFields, profileTooLong, type ProfileDraft } from "./ProfileFields";
import { ApiError } from "./api";

export interface AgentChange { profile?: Partial<AgentProfile>; web?: boolean; browser?: boolean }

/**
 * Owner-only profile editor. Sends only what changed; an emptied field is sent as "" to clear it.
 * Turning web access on needs an explicit acknowledgement first (off by default; it opens the internet).
 * The browser (agent-browser B2) needs web: it is disabled while web is off, and turning web off turns it off.
 */
export function EditProfileForm({ name, profile, web = false, browser = false, browserAllowed = true, onSave, onCancel }: {
  name: string; profile: AgentProfile; web?: boolean; browser?: boolean; browserAllowed?: boolean;
  onSave: (change: AgentChange) => Promise<void>; onCancel: () => void;
}) {
  const [draft, setDraft] = useState<ProfileDraft>({ role: profile.role, description: profile.description, instructions: profile.instructions });
  const [webOn, setWebOn] = useState(web);
  const [browserOn, setBrowserOn] = useState(web && browser);
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; field?: keyof AgentProfile } | undefined>(undefined);
  const changes: Partial<Record<keyof AgentProfile, string>> = {};
  for (const f of ["role", "description", "instructions"] as const) if (draft[f] !== profile[f]) changes[f] = draft[f];
  const webChanged = webOn !== web;
  const turningOn = webChanged && webOn;
  const browserChanged = browserOn !== (web && browser);
  const tooLong = profileTooLong(draft);
  const canSave = !busy && tooLong === undefined && (Object.keys(changes).length > 0 || webChanged || browserChanged) && (!turningOn || ack);

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!canSave) return;
    setBusy(true);
    setError(undefined);
    const change: AgentChange = {
      ...(Object.keys(changes).length > 0 ? { profile: changes } : {}),
      ...(webChanged ? { web: webOn } : {}),
      ...(browserChanged ? { browser: browserOn } : {}),
    };
    try { await onSave(change); }
    catch (err) {
      if (err instanceof ApiError && err.code === "browser_unavailable") setBrowserOn(web && browser);
      setError({ text: profileErrorText(err), ...(err instanceof ApiError && err.field ? { field: err.field } : {}) }); }
    finally { setBusy(false); }
  }
  return (
    <form className="create-form profile-form" data-testid="profile-form" onSubmit={(e) => void submit(e)} aria-label={`Profile of ${name}`}>
      <h1>{name}'s profile</h1>
      <p className="hint">Everything here is optional. HR fills it in when it hires, so change it only if {name} should be described or work differently. {name} reads it from its next message on.</p>
      <h2 className="form-section">The job</h2>
      <ProfileFields value={draft} onChange={setDraft} errorField={error?.field} collapseInstructions />
      <h2 className="form-section">What it can use</h2>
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
      {error ? <p data-testid="form-error" role="alert" className="error">{error.text}</p> : null}
      <div className="actions">
        <button type="button" data-testid="profile-save" disabled={!canSave} onClick={() => void submit()}>{busy ? "Saving…" : "Save"}</button>
        <button type="button" data-testid="form-cancel" onClick={onCancel}>Cancel</button>
      </div>
      {!canSave && !busy ? <p className="hint" data-testid="profile-save-why">{tooLong ? "Shorten the field marked in red to save." : turningOn && !ack ? "Tick the box under Web access to save." : "Nothing changed yet."}</p> : null}
    </form>
  );
}
