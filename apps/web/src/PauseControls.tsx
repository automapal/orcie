// Pause all (web-ui-parity U8): the owner's emergency stop. Pausing is one click with no question asked; while paused a
// banner sits on every page with Resume. Adapted under D38 from the earlier Orcie paused banner: plain JSX, CSS classes only.
import { useId, useRef, useState } from "react";
import { ApiError } from "./api";
import type { PauseState } from "./contract";
import { Icon } from "./Icons";
import { focusSoon } from "./focusSoon";
import { forbiddenText } from "./notEncrypted";
import { t, useT } from "./i18n";
import { formatDate } from "./i18n/dates";

export function pauseErrorText(e: unknown, what: "pause" | "resume"): string {
  if (e instanceof ApiError) {
    if (e.status === 403 || e.status === 401) return forbiddenText(e);
    if (e.status === 501) return t("pause.err.unsupported");
  }
  return what === "pause" ? t("pause.err.pause") : t("pause.err.resume");
}

// #232: where focus goes once the pressed control is gone: Pause all hands over to Resume and back; a refusal returns to the same control.
const RESUME = '[data-testid="resume-all"]';
const PAUSE = '[data-testid="pause-all"]';
const COMPOSER = "main .mbox-input";
const SIDE_NAV = ".side-nav button"; // a phone's Home shows the sidebar alone (no banner, no composer, Home itself hidden): its first page

const since = (iso: string | undefined) => (iso ? formatDate(iso, { hour: "2-digit", minute: "2-digit", month: "short", day: "numeric" }) : undefined);

export function PauseBanner({ state, onResume }: { state: PauseState; onResume: () => Promise<void> }) {
  const tr = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const textId = useId();
  const errId = useId();
  // #241 [automapal-orcie-fe]: busy, Resume stays focusable (aria-disabled); this ref makes a second press do nothing.
  const busyRef = useRef(false);
  if (!state.paused) return null;
  async function resume() {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true); setError(undefined);
    try { await onResume(); focusSoon([PAUSE, COMPOSER, SIDE_NAV]); }
    catch (e) { setError(pauseErrorText(e, "resume")); focusSoon([RESUME]); }
    finally { busyRef.current = false; setBusy(false); }
  }
  const at = since(state.since);
  return (
    // #241 [automapal-orcie-fe]: the live region is the words only (as in DrainBanner): on the whole banner it wrapped
    // Resume, so the button was read out as part of the status.
    <div className="pause-banner" data-testid="pause-banner">
      <span className="pause-icon" aria-hidden="true">⏸</span>
      <span className="pause-text" id={textId} role="status">
        <b>{at ? tr("pause.banner.since", { at }) : tr("pause.banner")}</b>
        <small>{tr("pause.banner.detail")}</small>
      </span>
      {error ? <span className="pause-error" id={errId} role="alert" data-testid="pause-error">{error}</span> : null}
      <button type="button" className="pause-resume" data-testid="resume-all" aria-describedby={error ? `${textId} ${errId}` : textId} aria-disabled={busy} onClick={() => void resume()}>{busy ? tr("pause.resuming") : tr("pause.resume")}</button>
    </div>
  );
}

export function PauseButton({ paused, onPause }: { paused: boolean; onPause: () => Promise<void> }) {
  const tr = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const errId = useId();
  // #241 [automapal-orcie-fe]: busy, Pause all stays focusable (aria-disabled); this ref makes a second press do nothing.
  const busyRef = useRef(false);
  async function pause() {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true); setError(undefined);
    try { await onPause(); focusSoon([RESUME, COMPOSER, SIDE_NAV]); }
    catch (e) { setError(pauseErrorText(e, "pause")); focusSoon([PAUSE]); }
    finally { busyRef.current = false; setBusy(false); }
  }
  if (paused) return <span className="side-btn pause-on" data-testid="paused-tag" title={tr("pause.tag.title")} role="img" aria-label={tr("header.paused")}><Icon name="pause" /><span>{tr("header.paused")}</span></span>;
  return (
    <>
      <button type="button" className="side-btn pause-all" data-testid="pause-all" aria-disabled={busy} aria-describedby={error ? errId : undefined} onClick={() => void pause()}
        title={tr("pause.button.title")} aria-label={busy ? tr("pause.pausing") : tr("pause.button.aria")}><Icon name="pause" /><span>{busy ? tr("pause.pausing") : tr("gs.tip.pause.name")}</span></button>
      {error ? <span className="sidebar-error" id={errId} role="alert" data-testid="pause-error">{error}</span> : null}
    </>
  );
}
