// Pause all (web-ui-parity U8): the owner's emergency stop. Pausing is one click with no question asked; while paused a
// banner sits on every page with Resume. Adapted under D38 from the earlier Orcie paused banner: plain JSX, CSS classes only.
import { useState } from "react";
import { ApiError } from "./api";
import type { PauseState } from "./contract";
import { Icon } from "./Icons";

export function pauseErrorText(e: unknown, what: "pause" | "resume"): string {
  if (e instanceof ApiError) {
    if (e.code === "2fa_required") return `Confirm with your two-factor code first, then ${what} again.`;
    if (e.status === 403 || e.status === 401) return "You are not allowed to do that.";
    if (e.status === 501) return "This server can't do that yet.";
  }
  return what === "pause" ? "Could not pause. Try again, or stop agents one by one." : "Could not resume. Try again.";
}

const since = (iso: string | undefined) => (iso ? new Date(iso).toLocaleString(undefined, { hour: "2-digit", minute: "2-digit", month: "short", day: "numeric" }) : undefined);

export function PauseBanner({ state, onResume }: { state: PauseState; onResume: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  if (!state.paused) return null;
  async function resume() {
    setBusy(true); setError(undefined);
    try { await onResume(); } catch (e) { setError(pauseErrorText(e, "resume")); } finally { setBusy(false); }
  }
  const at = since(state.since);
  return (
    <div className="pause-banner" role="status" data-testid="pause-banner">
      <span className="pause-icon" aria-hidden="true">⏸</span>
      <span className="pause-text">
        <b>All agents are paused{at ? ` since ${at}` : ""}.</b>
        <small>Messages are kept, and nothing wakes until you resume. Agents with unread messages answer them then.</small>
      </span>
      {error ? <span className="pause-error" role="alert" data-testid="pause-error">{error}</span> : null}
      <button type="button" className="pause-resume" data-testid="resume-all" disabled={busy} onClick={() => void resume()}>{busy ? "Resuming…" : "Resume"}</button>
    </div>
  );
}

export function PauseButton({ paused, onPause }: { paused: boolean; onPause: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  async function pause() {
    setBusy(true); setError(undefined);
    try { await onPause(); } catch (e) { setError(pauseErrorText(e, "pause")); } finally { setBusy(false); }
  }
  if (paused) return <span className="side-btn pause-on" data-testid="paused-tag" title="All agents are paused. Resume from the banner at the top." role="img" aria-label="Paused"><Icon name="pause" /><span>Paused</span></span>;
  return (
    <>
      <button type="button" className="side-btn pause-all" data-testid="pause-all" disabled={busy} onClick={() => void pause()}
        title="Emergency stop: every agent stops now, and nothing wakes until you resume. Messages are kept." aria-label={busy ? "Pausing…" : "Pause all agents"}><Icon name="pause" /><span>{busy ? "Pausing…" : "Pause all"}</span></button>
      {error ? <span className="sidebar-error" role="alert" data-testid="pause-error">{error}</span> : null}
    </>
  );
}
