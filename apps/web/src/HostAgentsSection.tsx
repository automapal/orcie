// D114: host agents. Claude Code in a tmux session on the owner's own Mac, in a folder the owner picks, with no container: it
// runs as the owner. One switch per install, off by default, any owner (D115); turning it on needs two-step and asks once
// with the warning; turning it off ends every host session.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import { t, useT } from "./i18n";
import { tryAgainText } from "./notEncrypted";
import { formatDate } from "./i18n/dates";

export const HOST_TEXT = {
  get label() { return t("settings.host.label"); },
  get labelAny() { return t("settings.host.labelAny"); },
  get risk() { return t("settings.host.risk"); },
  get on() { return t("settings.host.on"); },
  get off() { return t("settings.host.off"); },
  get unavailable() { return t("settings.host.unavailable"); },
  get needs2fa() { return t("settings.host.needs2fa"); },
  get firstOwner() { return t("settings.host.firstOwner"); },
  get windows() { return t("settings.host.windows"); },
  get windowsIsolation() { return t("settings.host.windowsIsolation"); },
  get serverInstall() { return t("settings.host.serverInstall"); },
};

export function HostAgentsSection({ api, onSignedOut, readOnly = false }: { api: Pick<Api, "hostAgents" | "setHostAgents">; onSignedOut: () => void; readOnly?: boolean }) {
  const tr = useT();
  const [on, setOn] = useState<boolean | undefined | null>(null); // null: loading; undefined: not served
  const [since, setSince] = useState<string | undefined>(undefined);
  const [unavailable, setUnavailable] = useState(false);
  const [onWin, setOnWin] = useState(false);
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
  // #443 [automapal-orcie-fe-4]: the note (what turning it on or off did, or why it was refused) and the first-owner line describe
  // the switch, and a refusal in the confirm describes its Turn on too, so the reason is read with the control it is about.
  const noteId = useId();
  const ownerId = useId();
  // #459 [automapal-orcie-fe-4]: as relaxed mode (#435), the switch is named by its label alone, described by its state, the
  // first-owner line, the default line and the note; a save is said in a status that is there as soon as the switch is.
  const uid = useId();
  const labelId = `${uid}-label`, stateId = `${uid}-state`, subId = `${uid}-sub`;
  const [saving, setSaving] = useState<string | undefined>(undefined);
  useEffect(() => { if (confirming) noRef.current?.focus(); }, [confirming]);
  const cancel = () => { if (!busyRef.current) closeConfirm(); };
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const fail = useCallback((e: unknown) => {
    if (e instanceof SignedOutError) { onSignedOut(); return; }
    if (e instanceof ApiError && e.code === "2fa_required") return;
    if (e instanceof ApiError && e.code === "2fa_setup_required") { setNote({ ok: false, text: HOST_TEXT.needs2fa }); return; }
    if (e instanceof ApiError && e.code === "first_owner_only") { setNote({ ok: false, text: HOST_TEXT.firstOwner }); return; }
    if (e instanceof ApiError && e.code === "host_agents_unavailable") { setUnavailable(true); setConfirming(false); return; }
    setNote({ ok: false, text: tryAgainText(e) });
  }, [onSignedOut]);
  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => api.hostAgents()).then((v) => { if (live) { setOn(v === undefined ? undefined : v.on); setSince(v?.since); setUnavailable(v?.unavailable === true); setOnWin(v?.platform === "win32"); } },
      (e) => { if (!live) return; if (e instanceof SignedOutError) onSignedOut(); else setOn(undefined); });
    return () => { live = false; };
  }, [api, onSignedOut]);
  async function set(next: boolean) {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setNote(undefined); setSaving(next ? t("settings.host.turningOn") : t("settings.host.turningOff"));
    try { const v = await api.setHostAgents(next); setOn(v.on); setSince(v.since); if (confirming) closeConfirm(); setNote({ ok: true, text: v.on ? HOST_TEXT.on : HOST_TEXT.off }); }
    catch (e) { fail(e); }
    finally { busyRef.current = false; setBusy(false); setSaving(undefined); }
  }
  // Not served (an older server, or D114 not built in): nothing to show, as before.
  if (on === undefined) return null;
  // D117: a server install has no Mac to run them on; say so once, with no switch (unless one is somehow still on to turn off).
  if (unavailable && on !== true) return (
    <div data-testid="host-agents-section">
      <p className="sudo-text"><strong>{onWin ? HOST_TEXT.labelAny : HOST_TEXT.label}</strong></p>
      <p className="admin-sub" data-testid="host-agents-unavailable">{onWin ? HOST_TEXT.windows : HOST_TEXT.serverInstall}</p>
      {onWin ? <p className="admin-sub" data-testid="windows-isolation">{HOST_TEXT.windowsIsolation}</p> : null}
    </div>
  );
  return (
    <div data-testid="host-agents-section">
      {on === null ? <p role="status">{tr("common.loading")}</p> : <>
        <p className="sr-only" role="status" data-testid="host-agents-said">{saving ?? ""}</p>
        <label className="sudo-label">
          <span className="sudo-text">
            <strong id={labelId}>{HOST_TEXT.label}</strong>
            <span className={on ? "provider-state warn" : "provider-state todo"} data-testid="host-agents-state" id={stateId}>{on ? (since ? tr("settings.safety.state.since", { date: formatDate(since, { dateStyle: "medium", timeStyle: "short" }) }) : tr("settings.safety.state.on")) : tr("settings.safety.state.off")}</span>
          </span>
          <input type="checkbox" role="switch" className="switch" data-testid="host-agents-switch" ref={switchRef} checked={on}
            // #858: aria-disabled while saving, so the switch keeps keyboard focus; disabled only for an owner who can't change it.
            disabled={readOnly} aria-disabled={busy}
            aria-labelledby={labelId} aria-describedby={[stateId, readOnly ? ownerId : "", subId, note ? noteId : ""].filter(Boolean).join(" ")}
            onChange={(e) => { if (busyRef.current) return; setNote(undefined); if (e.target.checked) setConfirming(true); else void set(false); }} />
        </label>
        {readOnly ? <p className="admin-sub" id={ownerId} data-testid="host-agents-first-owner">{HOST_TEXT.firstOwner}</p> : null}
        <p className="admin-sub" id={subId} data-testid="host-agents-sub">{tr("settings.host.sub")}</p>
        {confirming ? (
          // #298 [automapal-orcie-fe-3]: the alert is the warning only (a live region read out with its buttons says "Turn on Cancel" too).
          <div className="confirm-card" data-testid="host-agents-confirm" onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); cancel(); } }}>
            <p id={riskId} role="alert" data-testid="host-agents-confirm-text">{HOST_TEXT.risk}</p>
            <div className="row">
              <button type="button" className="danger" data-testid="host-agents-confirm-yes" aria-describedby={note && !note.ok ? `${riskId} ${noteId}` : riskId} aria-disabled={busy} onClick={() => void set(true)}>{tr("settings.host.confirm")}</button>
              <button type="button" data-testid="host-agents-confirm-no" ref={noRef} aria-describedby={riskId} aria-disabled={busy} onClick={cancel}>{tr("common.cancel")}</button>
            </div>
          </div>
        ) : null}
      </>}
      {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} id={noteId} data-testid="host-agents-note">{note.text}</p> : null}
    </div>
  );
}
