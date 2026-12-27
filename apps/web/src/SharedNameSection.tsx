// D105 (lead, after backend's option a): the name the owner's posts carry in rooms shared with other Orcies. Empty by default:
// posts then carry the owner's own Orcie name (#358), and "Owner" only when nobody has signed in yet (no name at all). The org
// label always comes from the pairing, never from here. The server refuses over 60 characters, control/invisible ones or an
// email-like name (bad_name); this form only says why.
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import { t, useT } from "./i18n";
import { useFocusAfter } from "./focusAfter";
import { onEscape } from "./busy";

export const SHARED_NAME_MAX = 60;
// D140: read in the current language each time (getters); the English is the same as before.
export const SHARED_NAME_TEXT = {
  get label() { return t("settings.sharedName.label"); },
  get help() { return t("settings.sharedName.help"); },
  get saved() { return t("settings.sharedName.saved"); },
  get cleared() { return t("settings.sharedName.cleared"); },
  get tooLong() { return t("settings.sharedName.tooLong", { max: SHARED_NAME_MAX }); },
  get bad() { return t("settings.sharedName.bad", { max: SHARED_NAME_MAX }); },
  get needs2fa() { return t("settings.sharedName.needs2fa"); },
};

export function SharedNameSection({ api, onSignedOut }: { api: Api; onSignedOut: () => void }) {
  const tr = useT();
  const [stored, setStored] = useState<string | undefined | null>(null); // null: loading; undefined: not served
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  // #459 [automapal-orcie-fe-4]: what the save is doing, said in the status region (Save/Clear only go aria-disabled).
  const [saying, setSaying] = useState<string | undefined>(undefined);
  // Settings a11y [automapal-orcie-frontend]: while a save runs, Save/Clear stay focusable (aria-disabled, #858) and a ref drops
  // a second press before React re-renders, so one press sends one request.
  const busyRef = useRef(false);
  const focusAfter = useFocusAfter();
  const input = useRef<HTMLInputElement>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const fail = useCallback((e: unknown) => {
    if (e instanceof SignedOutError) { onSignedOut(); return; }
    if (e instanceof ApiError && e.code === "2fa_required") return; // the two-step prompt asks, then the owner tries again
    const text = e instanceof ApiError ? ({ name_too_long: SHARED_NAME_TEXT.tooLong, bad_name: SHARED_NAME_TEXT.bad, "2fa_setup_required": SHARED_NAME_TEXT.needs2fa } as Record<string, string>)[e.code ?? ""] : undefined;
    setNote({ ok: false, text: text ?? t("settings.sharedName.failed") });
    input.current?.focus(); // #403 [automapal-orcie-fe-4]: back to the name, which now says what went wrong (as on Pairing)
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
  const failed = note !== undefined && !note.ok;
  const about = ["shared-name-help", tooLong ? "shared-name-long" : "", failed ? "shared-name-error" : ""].filter(Boolean).join(" ");
  // #403 [automapal-orcie-fe-4]: Escape in a changed name puts the stored one back (and leaves an unchanged one, and any outer Escape, alone).
  const revert = () => { setDraft(stored ?? ""); setNote(undefined); };
  async function save(name: string) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true); setNote(undefined); setSaying(name ? tr("settings.sharedName.saving") : tr("settings.sharedName.clearing"));
    try { const v = await api.setSharedName(name); setStored(v); setDraft(v); setNote({ ok: true, text: v ? SHARED_NAME_TEXT.saved : SHARED_NAME_TEXT.cleared }); }
    catch (e) { fail(e); } finally { busyRef.current = false; setBusy(false); setSaying(undefined); }
  }
  return (
    <>
      <h2>{tr("settings.sharedName.heading")}</h2>
      <form className="shared-name" data-testid="shared-name" onSubmit={(e) => { e.preventDefault(); if (busyRef.current || tooLong || next === stored) return; focusAfter({ testid: "shared-name-input" }); void save(next); }}>
        <label htmlFor="shared-name-input"><strong>{SHARED_NAME_TEXT.label}</strong></label>
        <p className="admin-sub" id="shared-name-help">{SHARED_NAME_TEXT.help}</p>
        <div className="row">
          <input ref={input} id="shared-name-input" data-testid="shared-name-input" type="text" autoComplete="off" spellCheck={false} placeholder={tr("settings.sharedName.placeholder")}
            aria-describedby={about} aria-invalid={tooLong || failed} value={draft} readOnly={busy} onChange={(e) => { setDraft(e.target.value); setNote(undefined); }}
            onKeyDown={busy || draft === (stored ?? "") ? undefined : onEscape(revert)} />
          <button type="submit" className="primary" data-testid="shared-name-save" aria-disabled={busy || undefined} disabled={!busy && (tooLong || next === stored)}>{tr("settings.sharedName.save")}</button>
          {stored ? <button type="button" data-testid="shared-name-clear" aria-disabled={busy || undefined} onClick={() => { if (busyRef.current) return; focusAfter({ testid: "shared-name-input" }); void save(""); }}>{tr("settings.sharedName.clear")}</button> : null}
        </div>
        {tooLong ? <p className="error" role="alert" id="shared-name-long" data-testid="shared-name-long">{SHARED_NAME_TEXT.tooLong}</p> : null}
      </form>
      {/* #403 [automapal-orcie-fe-4]: the status region stays mounted so "Saved" is read out; the test id is on it only while it says so.
          A refusal is an alert, tied to the name field. */}
      <p className={note?.ok ? "admin-ok" : undefined} role="status" data-testid={note?.ok ? "shared-name-note" : undefined}>{note?.ok ? note.text : busy ? saying : ""}</p>
      {failed ? <p className="error" role="alert" id="shared-name-error" data-testid="shared-name-note">{note.text}</p> : null}
    </>
  );
}
