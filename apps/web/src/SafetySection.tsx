// D102 (ARCHITECTURE row, owner: "lets be useful before being safe"): relaxed mode, one switch per install, off by default. With it on, the
// guards on memory, reminders, passwords, file sharing and approvals stay off in turns that read outside content, the
// lock-down after a password is fetched is off, and OpenAI agents get a browser. Turning it on asks once, with the risk in one line.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import { HostAgentsSection } from "./HostAgentsSection";
import { ConnectedAgentsSection } from "./ConnectedAgents";
import { forbiddenText, tryAgainText } from "./notEncrypted";
import { t, useT } from "./i18n";
import { formatDate } from "./i18n/dates";

// D140: read in the current language each time (getters); the English is the same as before.
export const SAFETY_TEXT = {
  get label() { return t("settings.safety.label"); },
  get risk() { return t("settings.safety.risk"); },
  get on() { return t("settings.safety.on"); },
  get off() { return t("settings.safety.off"); },
  get unavailable() { return t("settings.safety.unavailable"); },
  get shared() { return t("settings.safety.shared"); },
  get needs2fa() { return t("settings.safety.needs2fa"); },
};

export function SafetySection({ api, onSignedOut, readOnly = false }: { api: Api; onSignedOut: () => void; /** D115: a co-owner sees the state but only the first owner changes it. */ readOnly?: boolean }) {
  const tr = useT();
  const [relaxed, setRelaxed] = useState<boolean | undefined | null>(null); // null: loading; undefined: not served
  const [since, setSince] = useState<string | undefined>(undefined);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  // #858: busy in a ref too, so a second press before the re-render is ignored; the switch, to give focus back after the confirm.
  const busyRef = useRef(false);
  const switchRef = useRef<HTMLInputElement>(null);
  const closeConfirm = () => { setConfirming(false); switchRef.current?.focus(); };
  // [automapal-orcie-fe-2] #297: the confirm takes focus on its Cancel (the safe choice), names its risk line on both buttons,
  // and Escape closes it, giving focus back to the switch as Cancel does.
  const noRef = useRef<HTMLButtonElement>(null);
  const riskId = useId();
  // #435 [automapal-orcie-fe-4]: the switch is named by its label alone and described by its state and the default line (and
  // the first-owner line); a save is said in a status that is in the page as soon as the switch is; a failed save's alert describes the
  // control that was pressed (the switch, or Turn on in the confirm).
  const uid = useId();
  const labelId = `${uid}-label`, stateId = `${uid}-state`, defaultId = `${uid}-default`, ownerId = `${uid}-owner`, noteId = `${uid}-note`;
  // #459 [automapal-orcie-fe-4]: the shared-rooms line (what relaxed mode does to agents in rooms shared with other Orcies)
  // describes the switch too, after the default line.
  const sharedId = `${uid}-shared`;
  const [saving, setSaving] = useState<string | undefined>(undefined);
  useEffect(() => { if (confirming) noRef.current?.focus(); }, [confirming]);
  const cancel = () => { if (!busyRef.current) closeConfirm(); };
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const fail = useCallback((e: unknown) => {
    if (e instanceof SignedOutError) { onSignedOut(); return; }
    if (e instanceof ApiError && e.code === "2fa_required") return; // the two-step prompt asks, then the owner tries again
    if (e instanceof ApiError && e.code === "2fa_setup_required") { setNote({ ok: false, text: SAFETY_TEXT.needs2fa }); return; }
    setNote({ ok: false, text: e instanceof ApiError && e.status === 403 ? forbiddenText(e) : tryAgainText(e) });
  }, [onSignedOut]);
  useEffect(() => {
    let live = true;
    // A setting that can't be read counts as off and offers no switch (backend's terms); only a signed-out session is acted on.
    Promise.resolve().then(() => api.safety()).then((v) => { if (live) { setRelaxed(v === undefined ? undefined : v.relaxed); setSince(v?.since); } },
      (e) => { if (!live) return; if (e instanceof SignedOutError) onSignedOut(); else setRelaxed(undefined); });
    return () => { live = false; };
  }, [api, onSignedOut]);

  async function set(on: boolean) {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setNote(undefined); setSaving(on ? t("settings.safety.turningOn") : t("settings.safety.turningOff"));
    try {
      const v = await api.setSafety(on);
      setRelaxed(v.relaxed); setSince(v.since); if (confirming) closeConfirm();
      setNote({ ok: true, text: v.relaxed ? SAFETY_TEXT.on : SAFETY_TEXT.off });
    } catch (e) { fail(e); }
    finally { busyRef.current = false; setBusy(false); setSaving(undefined); }
  }

  const failed = note !== undefined && !note.ok;
  return (
    <>
      {relaxed === null ? <p role="status">{tr("common.loading")}</p> : relaxed === undefined ? <p className="admin-sub" data-testid="safety-unavailable">{SAFETY_TEXT.unavailable}</p> : (
        <div data-testid="safety-section">
          <p className="sr-only" role="status" data-testid="safety-said">{saving ?? ""}</p>
          <label className="sudo-label">
            <span className="sudo-text">
              <strong id={labelId}>{SAFETY_TEXT.label}</strong>
              <span className={relaxed ? "provider-state warn" : "provider-state todo"} data-testid="safety-state" id={stateId}>{relaxed ? (since ? tr("settings.safety.state.since", { date: formatDate(since, { dateStyle: "medium", timeStyle: "short" }) }) : tr("settings.safety.state.on")) : tr("settings.safety.state.off")}</span>
            </span>
            <input type="checkbox" role="switch" className="switch" data-testid="safety-relaxed" ref={switchRef} checked={relaxed}
              aria-labelledby={labelId} aria-describedby={[stateId, readOnly ? ownerId : "", defaultId, sharedId, failed && !confirming ? noteId : ""].filter(Boolean).join(" ")}
              // #858: aria-disabled while saving, so the switch keeps keyboard focus; disabled only for an owner who can't change it.
              disabled={readOnly} aria-disabled={busy}
              onChange={(e) => { if (busyRef.current) return; setNote(undefined); if (e.target.checked) setConfirming(true); else void set(false); }} />
          </label>
          {readOnly ? <p className="admin-sub" data-testid="safety-first-owner" id={ownerId}>{tr("settings.safety.firstOwner")}</p> : null}
          <p className="admin-sub" id={defaultId}>{tr("settings.safety.default")}</p>
          {/* D104 (owner): a guest agent's turns in a shared room follow its own Orcie's relaxed mode. */}
          <p className="admin-sub" data-testid="safety-shared" id={sharedId}>{SAFETY_TEXT.shared}</p>
          {confirming ? (
            <div className="confirm-card" data-testid="safety-confirm" onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); cancel(); } }}>
              {/* #298 [automapal-orcie-fe-3]: the alert is the words only; a live region around the buttons reads them out too. */}
              <div className="confirm-text" role="alert" data-testid="safety-confirm-text">
                <p id={riskId}>{SAFETY_TEXT.risk}</p>
                <p data-testid="safety-confirm-shared">{SAFETY_TEXT.shared}</p>
              </div>
              <div className="row">
                <button type="button" className="danger" data-testid="safety-confirm-yes" aria-describedby={failed ? `${riskId} ${noteId}` : riskId} aria-disabled={busy} onClick={() => void set(true)}>{tr("settings.safety.turnOn")}</button>
                <button type="button" data-testid="safety-confirm-no" ref={noRef} aria-describedby={riskId} aria-disabled={busy} onClick={cancel}>{tr("common.cancel")}</button>
              </div>
            </div>
          ) : null}
        </div>
      )}
      {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} data-testid="safety-note" id={noteId}>{note.text}</p> : null}
      <HostAgentsSection api={api} onSignedOut={onSignedOut} readOnly={readOnly} />
      {"connectAgent" in api ? <ConnectedAgentsSection api={api as never} onSignedOut={onSignedOut} readOnly={readOnly} /> : null}
    </>
  );
}
