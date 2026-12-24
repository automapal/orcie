// D108: relaxed mode for one chat (a room, an owner's DM or an agent pair). The whole-Orcie switch (Settings → Safety) is the
// master: while it is off nothing is relaxed, and a chat set "on" keeps its setting but reads inactive. While it is on, a chat
// follows it ("default") or is kept guarded ("off"). Only the first owner changes it; making a chat relaxed asks first (D102).
import { useState } from "react";
import { ApiError, SignedOutError, type RelaxedChat, type RelaxedMode } from "./api";
import { SAFETY_TEXT } from "./SafetySection";
import { t, useT } from "./i18n";
import { tryAgainText } from "./notEncrypted";

/** D108's words, in the chosen language: read when used, so a language switch applies at once. */
export const RELAXED_CHAT_TEXT = {
  get relaxed() { return t("relaxedChat.relaxed"); },
  get relaxedDefault() { return t("relaxedChat.relaxedDefault"); },
  get inactive() { return t("relaxedChat.inactive"); },
  get guarded() { return t("relaxedChat.guarded"); },
  modes: {
    get default() { return t("relaxedChat.mode.default"); }, get on() { return t("relaxedChat.mode.on"); }, get off() { return t("relaxedChat.mode.off"); },
  } as Readonly<Record<RelaxedMode, string>>,
  get followRelaxes() { return t("relaxedChat.followRelaxes"); },
  get needs2fa() { return t("relaxedChat.needs2fa"); },
  get firstOwner() { return t("relaxedChat.firstOwner"); },
};

/** Shown only when the chat differs from the quiet default: relaxed, set to relaxed (inactive), or kept guarded. */
export const relaxedLine = (r: RelaxedChat): string | undefined =>
  r.effective ? (r.mode === "default" ? RELAXED_CHAT_TEXT.relaxedDefault : RELAXED_CHAT_TEXT.relaxed)
    : r.inactive || r.mode === "on" ? RELAXED_CHAT_TEXT.inactive
    : r.mode === "off" ? RELAXED_CHAT_TEXT.guarded : undefined;

/** Whether picking `next` would relax the chat, so it asks first. The switch is known on when the chat is relaxed now, or set
 *  to follow it or "on" without being inactive; unknown ("off") counts as on, so the ask is never skipped wrongly. */
export function wouldRelax(r: RelaxedChat, next: RelaxedMode): boolean {
  if (next === "off") return false;
  const switchOff = r.inactive === true || (r.mode === "default" && !r.effective);
  return !switchOff;
}

export function RelaxedChatBar({ relaxed, canChange, onSet, onSignedOut }: {
  relaxed: RelaxedChat; canChange: boolean; onSet: (mode: RelaxedMode) => Promise<void>; onSignedOut: () => void;
}) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<RelaxedMode>(relaxed.mode);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const line = relaxedLine(relaxed);
  async function save(mode: RelaxedMode) {
    setBusy(true); setError(undefined);
    try { await onSet(mode); setOpen(false); setAsking(false); }
    catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      setError(e instanceof ApiError && e.code === "2fa_setup_required" ? RELAXED_CHAT_TEXT.needs2fa
        : e instanceof ApiError && e.code === "first_owner_only" ? RELAXED_CHAT_TEXT.firstOwner : tryAgainText(e));
    } finally { setBusy(false); }
  }
  // The quiet case (the switch off, the chat following it) shows nothing: there is nothing to relax until the switch is on.
  if (!line) return null;
  return (
    <div className={`chat-relaxed${relaxed.effective ? " warn" : ""}`} data-testid="chat-relaxed">
      {<p data-testid="chat-relaxed-state">{line}{canChange && !open ? <> <button type="button" className="link" data-testid="chat-relaxed-change" onClick={() => { setPick(relaxed.mode); setOpen(true); }}>{tr("relaxedChat.change")}</button></> : null}</p>}
      {open ? (
        <fieldset className="chat-relaxed-pick" data-testid="chat-relaxed-pick" disabled={busy}>
          <legend>{tr("relaxedChat.legend")}</legend>
          {(["default", "on", "off"] as const).map((m) => (
            <label key={m}><input type="radio" name="chat-relaxed" data-testid={`chat-relaxed-${m}`} checked={pick === m} onChange={() => { setPick(m); setAsking(false); setError(undefined); }} /> {RELAXED_CHAT_TEXT.modes[m]}</label>
          ))}
          {asking ? (
            <div className="confirm-card" data-testid="chat-relaxed-confirm">
              {/* #298 [automapal-orcie-fe-3]: the alert is the words only; a live region around the buttons reads them out too. */}
              <div className="confirm-text" role="alert" data-testid="chat-relaxed-confirm-text">
                {pick === "default" ? <p data-testid="chat-relaxed-confirm-why">{RELAXED_CHAT_TEXT.followRelaxes}</p> : null}
                <p>{SAFETY_TEXT.risk}</p>
              </div>
              <div className="row">
                <button type="button" className="danger" data-testid="chat-relaxed-confirm-yes" onClick={() => void save(pick)}>{tr("relaxedChat.confirm")}</button>
                <button type="button" data-testid="chat-relaxed-confirm-no" onClick={() => setAsking(false)}>{tr("common.cancel")}</button>
              </div>
            </div>
          ) : (
            <div className="row">
              <button type="button" className="primary" data-testid="chat-relaxed-save" disabled={pick === relaxed.mode}
                onClick={() => { if (wouldRelax(relaxed, pick)) setAsking(true); else void save(pick); }}>{tr("relaxedChat.save")}</button>
              <button type="button" data-testid="chat-relaxed-cancel" onClick={() => { setOpen(false); setAsking(false); setError(undefined); }}>{tr("common.cancel")}</button>
            </div>
          )}
        </fieldset>
      ) : null}
      {error ? <p className="error" role="alert" data-testid="chat-relaxed-error">{error}</p> : null}
    </div>
  );
}
