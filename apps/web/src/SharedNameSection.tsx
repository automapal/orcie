// D105 (lead, after backend's option a): the name the owner's posts carry in rooms shared with other Orcies. Empty by default,
// so nothing personal leaves this Orcie unless the owner types it; empty shows as "Owner". The org label always comes from
// the pairing, never from here. The server refuses over 60 characters, control/invisible ones or an email-like name (bad_name); this form only says why.
import { useCallback, useEffect, useState } from "react";
import { ApiError, SignedOutError, type Api } from "./api";

export const SHARED_NAME_MAX = 60;
export const SHARED_NAME_TEXT = {
  label: "Your name in shared rooms",
  help: "Other Orcies see this next to your Orcie's name when you post in a room they share with you. Leave it empty to show as \"Owner\".",
  saved: "Saved. Your next posts in shared rooms use it.",
  cleared: "Cleared. You show as \"Owner\" in shared rooms.",
  tooLong: `Use ${SHARED_NAME_MAX} characters or fewer.`,
  bad: `Use a plain name of ${SHARED_NAME_MAX} characters or fewer: not an email address, and no hidden characters.`,
  needs2fa: "Changing this needs two-step sign-in set up and passed. Set it up under Two-step sign-in, then try again.",
} as const;

export function SharedNameSection({ api, onSignedOut }: { api: Api; onSignedOut: () => void }) {
  const [stored, setStored] = useState<string | undefined | null>(null); // null: loading; undefined: not served
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const fail = useCallback((e: unknown) => {
    if (e instanceof SignedOutError) { onSignedOut(); return; }
    if (e instanceof ApiError && e.code === "2fa_required") return; // the two-step prompt asks, then the owner tries again
    const text = e instanceof ApiError ? ({ name_too_long: SHARED_NAME_TEXT.tooLong, bad_name: SHARED_NAME_TEXT.bad, "2fa_setup_required": SHARED_NAME_TEXT.needs2fa } as Record<string, string>)[e.code ?? ""] : undefined;
    setNote({ ok: false, text: text ?? "That didn't save. Try again." });
  }, [onSignedOut]);
  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => api.sharedName()).then((v) => { if (live) { setStored(v); setDraft(v ?? ""); } },
      (e) => { if (!live) return; if (e instanceof SignedOutError) onSignedOut(); else setStored(undefined); });
    return () => { live = false; };
  }, [api, onSignedOut]);
  if (stored === null || stored === undefined) return null; // nothing to offer until the server serves it

  const next = draft.trim();
  const tooLong = [...next].length > SHARED_NAME_MAX;
  async function save(name: string) {
    setBusy(true); setNote(undefined);
    try { const v = await api.setSharedName(name); setStored(v); setDraft(v); setNote({ ok: true, text: v ? SHARED_NAME_TEXT.saved : SHARED_NAME_TEXT.cleared }); }
    catch (e) { fail(e); } finally { setBusy(false); }
  }
  return (
    <>
      <h2>Shared rooms</h2>
      <form className="shared-name" data-testid="shared-name" onSubmit={(e) => { e.preventDefault(); if (!tooLong && next !== stored) void save(next); }}>
        <label htmlFor="shared-name-input"><strong>{SHARED_NAME_TEXT.label}</strong></label>
        <p className="admin-sub" id="shared-name-help">{SHARED_NAME_TEXT.help}</p>
        <div className="row">
          <input id="shared-name-input" data-testid="shared-name-input" type="text" autoComplete="off" spellCheck={false} placeholder="Owner"
            aria-describedby="shared-name-help" aria-invalid={tooLong} value={draft} disabled={busy} onChange={(e) => { setDraft(e.target.value); setNote(undefined); }} />
          <button type="submit" className="primary" data-testid="shared-name-save" disabled={busy || tooLong || next === stored}>Save</button>
          {stored ? <button type="button" data-testid="shared-name-clear" disabled={busy} onClick={() => void save("")}>Clear</button> : null}
        </div>
        {tooLong ? <p className="error" role="alert" data-testid="shared-name-long">{SHARED_NAME_TEXT.tooLong}</p> : null}
      </form>
      {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} data-testid="shared-name-note">{note.text}</p> : null}
    </>
  );
}
