// D108: relaxed mode for one chat (a room, an owner's DM or an agent pair). The whole-Orcie switch (Settings → Safety) is the
// master: while it is off nothing is relaxed, and a chat set "on" keeps its setting but reads inactive. While it is on, a chat
// follows it ("default") or is kept guarded ("off"). Only the first owner changes it; making a chat relaxed asks first (D102).
import { useState } from "react";
import { ApiError, SignedOutError, type RelaxedChat, type RelaxedMode } from "./api";
import { SAFETY_TEXT } from "./SafetySection";

export const RELAXED_CHAT_TEXT = {
  relaxed: "Relaxed here: your agents in this chat work with fewer guards.",
  relaxedDefault: "Relaxed here, as relaxed mode is on for this Orcie.",
  inactive: "Set to relaxed. Inactive: relaxed mode is off for this Orcie.",
  guarded: "Always guarded here, whatever relaxed mode is for this Orcie.",
  modes: { default: "Follow this Orcie's setting", on: "Relaxed", off: "Always guarded" } as Record<RelaxedMode, string>,
  followRelaxes: "Following this Orcie's setting makes this chat relaxed whenever relaxed mode is on for this Orcie.",
  needs2fa: "Making a chat relaxed needs two-step sign-in set up and passed. Set it up under Two-step sign-in, then try again.",
  firstOwner: "Only the first owner of this Orcie can change this.",
} as const;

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
        : e instanceof ApiError && e.code === "first_owner_only" ? RELAXED_CHAT_TEXT.firstOwner : "That didn't work. Try again.");
    } finally { setBusy(false); }
  }
  // The quiet case (the switch off, the chat following it) shows nothing: there is nothing to relax until the switch is on.
  if (!line) return null;
  return (
    <div className={`chat-relaxed${relaxed.effective ? " warn" : ""}`} data-testid="chat-relaxed">
      {<p data-testid="chat-relaxed-state">{line}{canChange && !open ? <> <button type="button" className="link" data-testid="chat-relaxed-change" onClick={() => { setPick(relaxed.mode); setOpen(true); }}>Change</button></> : null}</p>}
      {open ? (
        <fieldset className="chat-relaxed-pick" data-testid="chat-relaxed-pick" disabled={busy}>
          <legend>Relaxed mode for this chat</legend>
          {(["default", "on", "off"] as const).map((m) => (
            <label key={m}><input type="radio" name="chat-relaxed" data-testid={`chat-relaxed-${m}`} checked={pick === m} onChange={() => { setPick(m); setAsking(false); setError(undefined); }} /> {RELAXED_CHAT_TEXT.modes[m]}</label>
          ))}
          {asking ? (
            <div className="confirm-card" role="alert" data-testid="chat-relaxed-confirm">
              {pick === "default" ? <p data-testid="chat-relaxed-confirm-why">{RELAXED_CHAT_TEXT.followRelaxes}</p> : null}
              <p>{SAFETY_TEXT.risk}</p>
              <div className="row">
                <button type="button" className="danger" data-testid="chat-relaxed-confirm-yes" onClick={() => void save(pick)}>Relax this chat</button>
                <button type="button" data-testid="chat-relaxed-confirm-no" onClick={() => setAsking(false)}>Cancel</button>
              </div>
            </div>
          ) : (
            <div className="row">
              <button type="button" className="primary" data-testid="chat-relaxed-save" disabled={pick === relaxed.mode}
                onClick={() => { if (wouldRelax(relaxed, pick)) setAsking(true); else void save(pick); }}>Save</button>
              <button type="button" data-testid="chat-relaxed-cancel" onClick={() => { setOpen(false); setAsking(false); setError(undefined); }}>Cancel</button>
            </div>
          )}
        </fieldset>
      ) : null}
      {error ? <p className="error" role="alert" data-testid="chat-relaxed-error">{error}</p> : null}
    </div>
  );
}
