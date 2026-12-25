// D108: relaxed mode for one chat (a room, an owner's DM or an agent pair). The whole-Orcie switch (Settings → Safety) is the
// master: while it is off nothing is relaxed, and a chat set "on" keeps its setting but reads inactive. While it is on, a chat
// follows it ("default") or is kept guarded ("off"). Only the first owner changes it; making a chat relaxed asks first (D102).
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { useFocusAfter } from "./focusAfter";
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
  const busyRef = useRef(false);
  const [error, setError] = useState<string | undefined>(undefined);
  // RelaxedChat a11y [automapal-orcie-fe-3] (lead #343): every step hands focus on, since each control hides itself. Change
  // lands on the picked mode; Save that asks lands on "Relax this chat" (described by the risk); the ask's Cancel goes back
  // to Save; Cancel, Escape and a saved change go back to Change. While saving, the controls stay focusable (aria-disabled)
  // and a second press does nothing, so focus never falls to the page. The radios' group name is unique to this bar.
  const box = useRef<HTMLDivElement>(null);
  const focusAfter = useFocusAfter(box);
  const ids = useId();
  const stateId = `${ids}-state`;
  const riskId = `${ids}-risk`;
  const line = relaxedLine(relaxed);
  // A saved change that leaves nothing to show (following a switch that is off) takes the bar away: focus goes on to the
  // message box rather than the page.
  const saved = useRef(false);
  useEffect(() => {
    if (!saved.current) return;
    saved.current = false;
    if (line) return;
    const a = document.activeElement;
    if (!a || a === document.body || !a.isConnected) document.querySelector<HTMLElement>('[data-testid="composer-input"]')?.focus();
  });
  async function save(mode: RelaxedMode) {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setError(undefined);
    try { await onSet(mode); saved.current = true; setOpen(false); setAsking(false); focusAfter({ testid: "chat-relaxed-change" }); }
    catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      setError(e instanceof ApiError && e.code === "2fa_setup_required" ? RELAXED_CHAT_TEXT.needs2fa
        : e instanceof ApiError && e.code === "first_owner_only" ? RELAXED_CHAT_TEXT.firstOwner : tryAgainText(e));
    } finally { busyRef.current = false; setBusy(false); }
  }
  const change = () => { setPick(relaxed.mode); setError(undefined); setOpen(true); focusAfter({ testid: `chat-relaxed-${relaxed.mode}` }); };
  const close = () => { if (busyRef.current) return; setOpen(false); setAsking(false); setError(undefined); focusAfter({ testid: "chat-relaxed-change" }); };
  const unask = () => { if (busyRef.current) return; setAsking(false); focusAfter({ testid: "chat-relaxed-save" }); };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    e.preventDefault(); e.stopPropagation();
    if (asking) unask(); else close();
  };
  // The quiet case (the switch off, the chat following it) shows nothing: there is nothing to relax until the switch is on.
  if (!line) return null;
  return (
    <div className={`chat-relaxed${relaxed.effective ? " warn" : ""}`} data-testid="chat-relaxed" ref={box}>
      {/* The line is a status: a saved change (or one made elsewhere) is read out where it shows. */}
      <p data-testid="chat-relaxed-state"><span role="status" id={stateId} data-testid="chat-relaxed-line">{line}</span>{canChange && !open ? <> <button type="button" className="link" data-testid="chat-relaxed-change" aria-describedby={stateId} onClick={change}>{tr("relaxedChat.change")}</button></> : null}</p>
      {open ? (
        <fieldset className="chat-relaxed-pick" data-testid="chat-relaxed-pick" aria-busy={busy} onKeyDown={onKey}>
          <legend>{tr("relaxedChat.legend")}</legend>
          {(["default", "on", "off"] as const).map((m) => (
            <label key={m}><input type="radio" name={`${ids}-mode`} data-testid={`chat-relaxed-${m}`} checked={pick === m} aria-disabled={busy}
              onChange={() => { if (busyRef.current) return; setPick(m); setAsking(false); setError(undefined); }} /> {RELAXED_CHAT_TEXT.modes[m]}</label>
          ))}
          {asking ? (
            <div className="confirm-card" data-testid="chat-relaxed-confirm">
              {/* #298 [automapal-orcie-fe-3]: the alert is the words only; a live region around the buttons reads them out too. */}
              <div className="confirm-text" role="alert" id={riskId} data-testid="chat-relaxed-confirm-text">
                {pick === "default" ? <p data-testid="chat-relaxed-confirm-why">{RELAXED_CHAT_TEXT.followRelaxes}</p> : null}
                <p>{SAFETY_TEXT.risk}</p>
              </div>
              <div className="row">
                <button type="button" className="danger" data-testid="chat-relaxed-confirm-yes" aria-describedby={riskId} aria-disabled={busy} onClick={() => void save(pick)}>{tr("relaxedChat.confirm")}</button>
                <button type="button" data-testid="chat-relaxed-confirm-no" aria-disabled={busy} onClick={unask}>{tr("common.cancel")}</button>
              </div>
            </div>
          ) : (
            <div className="row">
              <button type="button" className="primary" data-testid="chat-relaxed-save" disabled={pick === relaxed.mode} aria-disabled={busy}
                onClick={() => { if (busyRef.current) return; if (wouldRelax(relaxed, pick)) { setAsking(true); focusAfter({ testid: "chat-relaxed-confirm-yes" }); } else void save(pick); }}>{tr("relaxedChat.save")}</button>
              <button type="button" data-testid="chat-relaxed-cancel" aria-disabled={busy} onClick={close}>{tr("common.cancel")}</button>
            </div>
          )}
        </fieldset>
      ) : null}
      {error ? <p className="error" role="alert" data-testid="chat-relaxed-error">{error}</p> : null}
    </div>
  );
}
