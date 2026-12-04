import { useState, type FormEvent } from "react";
import type { AgentProfile } from "./contract";
import { profileErrorText } from "./formError";
import { ProfileFields, profileTooLong, type ProfileDraft } from "./ProfileFields";
import { ApiError } from "./api";

/** Owner-only profile editor. Sends only the fields that changed; an emptied field is sent as "" to clear it. */
export function EditProfileForm({ name, profile, onSave, onCancel }: {
  name: string; profile: AgentProfile; onSave: (changes: Partial<AgentProfile>) => Promise<void>; onCancel: () => void;
}) {
  const [draft, setDraft] = useState<ProfileDraft>({ role: profile.role, description: profile.description, instructions: profile.instructions });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; field?: keyof AgentProfile } | undefined>(undefined);
  const changes: Partial<Record<keyof AgentProfile, string>> = {};
  for (const f of ["role", "description", "instructions"] as const) if (draft[f] !== profile[f]) changes[f] = draft[f];
  const tooLong = profileTooLong(draft);
  const canSave = !busy && tooLong === undefined && Object.keys(changes).length > 0;

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!canSave) return;
    setBusy(true);
    setError(undefined);
    try { await onSave(changes); }
    catch (err) { setError({ text: profileErrorText(err), ...(err instanceof ApiError && err.field ? { field: err.field } : {}) }); }
    finally { setBusy(false); }
  }
  return (
    <form className="create-form profile-form" data-testid="profile-form" onSubmit={(e) => void submit(e)} aria-label={`Profile of ${name}`}>
      <h1>Profile of {name}</h1>
      <p className="hint">The agent reads this on its next turn. It describes the agent's job; it does not give it any extra authority.</p>
      <ProfileFields value={draft} onChange={setDraft} errorField={error?.field} />
      {error ? <p data-testid="form-error" role="alert" className="error">{error.text}</p> : null}
      <div className="actions">
        <button type="button" data-testid="profile-save" disabled={!canSave} onClick={() => void submit()}>{busy ? "Saving…" : "Save"}</button>
        <button type="button" data-testid="form-cancel" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
