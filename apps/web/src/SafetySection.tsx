// D102 (ARCHITECTURE row, owner: "lets be useful before being safe"): relaxed mode, one switch per install, off by default. With it on, the
// guards on memory, reminders, passwords, file sharing and approvals stay off in turns that read outside content, the
// lock-down after a password is fetched is off, and OpenAI agents get a browser. Turning it on asks once, with the risk in one line.
import { useCallback, useEffect, useState } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import { HostAgentsSection } from "./HostAgentsSection";
import { forbiddenText } from "./notEncrypted";

export const SAFETY_TEXT = {
  label: "Relaxed mode (fewer guards)",
  risk: "Web pages and files your agents read could make them use your passwords or memory. Passwords your agents fetch can be sent to any site.",
  on: "Relaxed mode is on. Your agents work with fewer guards.",
  off: "Relaxed mode is off. All guards are back.",
  unavailable: "Relaxed mode isn't available on this Orcie's server yet.",
  shared: "When on, your agents in rooms shared with other Orcies also use their memory and tools.",
  needs2fa: "Turning relaxed mode on needs two-step sign-in set up and passed. Set it up under Two-step sign-in, then try again.",
} as const;

export function SafetySection({ api, onSignedOut, readOnly = false }: { api: Api; onSignedOut: () => void; /** D115: a co-owner sees the state but only the first owner changes it. */ readOnly?: boolean }) {
  const [relaxed, setRelaxed] = useState<boolean | undefined | null>(null); // null: loading; undefined: not served
  const [since, setSince] = useState<string | undefined>(undefined);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const fail = useCallback((e: unknown) => {
    if (e instanceof SignedOutError) { onSignedOut(); return; }
    if (e instanceof ApiError && e.code === "2fa_required") return; // the two-step prompt asks, then the owner tries again
    if (e instanceof ApiError && e.code === "2fa_setup_required") { setNote({ ok: false, text: SAFETY_TEXT.needs2fa }); return; }
    setNote({ ok: false, text: e instanceof ApiError && e.status === 403 ? forbiddenText(e) : "That didn't work. Try again." });
  }, [onSignedOut]);
  useEffect(() => {
    let live = true;
    // A setting that can't be read counts as off and offers no switch (backend's terms); only a signed-out session is acted on.
    Promise.resolve().then(() => api.safety()).then((v) => { if (live) { setRelaxed(v === undefined ? undefined : v.relaxed); setSince(v?.since); } },
      (e) => { if (!live) return; if (e instanceof SignedOutError) onSignedOut(); else setRelaxed(undefined); });
    return () => { live = false; };
  }, [api, onSignedOut]);

  async function set(on: boolean) {
    setBusy(true); setNote(undefined);
    try {
      const v = await api.setSafety(on);
      setRelaxed(v.relaxed); setSince(v.since); setConfirming(false);
      setNote({ ok: true, text: v.relaxed ? SAFETY_TEXT.on : SAFETY_TEXT.off });
    } catch (e) { fail(e); }
    finally { setBusy(false); }
  }

  return (
    <>
      {relaxed === null ? <p>Loading…</p> : relaxed === undefined ? <p className="admin-sub" data-testid="safety-unavailable">{SAFETY_TEXT.unavailable}</p> : (
        <div data-testid="safety-section">
          <label className="sudo-label">
            <span className="sudo-text">
              <strong>{SAFETY_TEXT.label}</strong>
              <span className={relaxed ? "provider-state warn" : "provider-state todo"} data-testid="safety-state">{relaxed ? (since ? `On since ${new Date(since).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}` : "On") : "Off"}</span>
            </span>
            <input type="checkbox" role="switch" className="switch" data-testid="safety-relaxed" checked={relaxed} disabled={busy || readOnly}
              onChange={(e) => { setNote(undefined); if (e.target.checked) setConfirming(true); else void set(false); }} />
          </label>
          {readOnly ? <p className="admin-sub" data-testid="safety-first-owner">Only the first owner of this Orcie can change this.</p> : null}
          <p className="admin-sub">Off by default. Sign-in, two-step codes, agent containers and accepting other Orcies keep their checks either way.</p>
          {/* D104 (owner): a guest agent's turns in a shared room follow its own Orcie's relaxed mode. */}
          <p className="admin-sub" data-testid="safety-shared">{SAFETY_TEXT.shared}</p>
          {confirming ? (
            <div className="confirm-card" role="alert" data-testid="safety-confirm">
              <p>{SAFETY_TEXT.risk}</p>
              <p data-testid="safety-confirm-shared">{SAFETY_TEXT.shared}</p>
              <div className="row">
                <button type="button" className="danger" data-testid="safety-confirm-yes" disabled={busy} onClick={() => void set(true)}>Turn on relaxed mode</button>
                <button type="button" data-testid="safety-confirm-no" disabled={busy} onClick={() => setConfirming(false)}>Cancel</button>
              </div>
            </div>
          ) : null}
        </div>
      )}
      {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} data-testid="safety-note">{note.text}</p> : null}
      <HostAgentsSection api={api} onSignedOut={onSignedOut} readOnly={readOnly} />
    </>
  );
}
