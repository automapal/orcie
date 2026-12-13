// D114: host agents. Claude Code in a tmux session on the owner's own Mac, in a folder the owner picks, with no container: it
// runs as the owner. One switch per install, off by default, first owner only; turning it on needs two-step and asks once
// with the warning; turning it off ends every host session.
import { useCallback, useEffect, useState } from "react";
import { ApiError, SignedOutError, type Api } from "./api";

export const HOST_TEXT = {
  label: "Agents on this Mac (no container)",
  risk: "A host agent runs as you, with your files and your programs, outside any container. Orcie's checks guard against mistakes, but an agent determined to get around them can. Turn this on only if you accept that.",
  on: "Host agents are on. You can hire one with \"Run on this Mac\".",
  off: "Host agents are off. Every host session has ended.",
  unavailable: "Host agents aren't available on this Orcie's server yet.",
  needs2fa: "Turning host agents on needs two-step sign-in set up and passed. Set it up under Two-step sign-in, then try again.",
  firstOwner: "Only the first owner of this Orcie can change this.",
} as const;

export function HostAgentsSection({ api, onSignedOut, readOnly = false }: { api: Pick<Api, "hostAgents" | "setHostAgents">; onSignedOut: () => void; readOnly?: boolean }) {
  const [on, setOn] = useState<boolean | undefined | null>(null); // null: loading; undefined: not served
  const [since, setSince] = useState<string | undefined>(undefined);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const fail = useCallback((e: unknown) => {
    if (e instanceof SignedOutError) { onSignedOut(); return; }
    if (e instanceof ApiError && e.code === "2fa_required") return;
    if (e instanceof ApiError && e.code === "2fa_setup_required") { setNote({ ok: false, text: HOST_TEXT.needs2fa }); return; }
    if (e instanceof ApiError && e.code === "first_owner_only") { setNote({ ok: false, text: HOST_TEXT.firstOwner }); return; }
    setNote({ ok: false, text: "That didn't work. Try again." });
  }, [onSignedOut]);
  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => api.hostAgents()).then((v) => { if (live) { setOn(v === undefined ? undefined : v.on); setSince(v?.since); } },
      (e) => { if (!live) return; if (e instanceof SignedOutError) onSignedOut(); else setOn(undefined); });
    return () => { live = false; };
  }, [api, onSignedOut]);
  async function set(next: boolean) {
    setBusy(true); setNote(undefined);
    try { const v = await api.setHostAgents(next); setOn(v.on); setSince(v.since); setConfirming(false); setNote({ ok: true, text: v.on ? HOST_TEXT.on : HOST_TEXT.off }); }
    catch (e) { fail(e); }
    finally { setBusy(false); }
  }
  // Not served (an older server, or D114 not built in): nothing to show, as before.
  if (on === undefined) return null;
  return (
    <div data-testid="host-agents-section">
      {on === null ? <p>Loading…</p> : <>
        <label className="sudo-label">
          <span className="sudo-text">
            <strong>{HOST_TEXT.label}</strong>
            <span className={on ? "provider-state warn" : "provider-state todo"} data-testid="host-agents-state">{on ? (since ? `On since ${new Date(since).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}` : "On") : "Off"}</span>
          </span>
          <input type="checkbox" role="switch" className="switch" data-testid="host-agents-switch" checked={on} disabled={busy || readOnly}
            onChange={(e) => { setNote(undefined); if (e.target.checked) setConfirming(true); else void set(false); }} />
        </label>
        {readOnly ? <p className="admin-sub" data-testid="host-agents-first-owner">{HOST_TEXT.firstOwner}</p> : null}
        <p className="admin-sub">Off by default. Each host agent runs Claude Code in a folder you pick in your home folder. Turning this off ends every host session.</p>
        {confirming ? (
          <div className="confirm-card" role="alert" data-testid="host-agents-confirm">
            <p>{HOST_TEXT.risk}</p>
            <div className="row">
              <button type="button" className="danger" data-testid="host-agents-confirm-yes" disabled={busy} onClick={() => void set(true)}>Turn on host agents</button>
              <button type="button" data-testid="host-agents-confirm-no" disabled={busy} onClick={() => setConfirming(false)}>Cancel</button>
            </div>
          </div>
        ) : null}
      </>}
      {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} data-testid="host-agents-note">{note.text}</p> : null}
    </div>
  );
}
