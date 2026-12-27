// #453: the owner's banner while an upgrade waits for running turns. It lists who is still working and offers
// "Update now" (POST /api/drain/skip). Like PauseBanner, it catches its own refusal so the banner stays useful.
import { useId, useRef, useState } from "react";
import { ApiError } from "./api";
import type { ServerDrain } from "./drain";
import { focusSoon } from "./focusSoon";
import { forbiddenText } from "./notEncrypted";
import { t, useT } from "./i18n";

export function drainErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 403 || e.status === 401) return forbiddenText(e);
    if (e.status === 501) return t("drain.err.unsupported");
  }
  return t("drain.err");
}


export function DrainBanner({ state, onSkip, testId = "drain-banner" }: { state: ServerDrain | undefined; onSkip: () => Promise<void>; testId?: string }) {
  const tr = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const textId = useId();
  const errId = useId();
  // #241 [automapal-orcie-fe]: busy, Update now stays focusable (aria-disabled) so focus and its "Updating…" are kept; this
  // ref makes a second press while busy do nothing.
  const busyRef = useRef(false);
  if (!state?.draining) return null;
  async function skip() {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(undefined);
    // #232: on success the banner goes, so focus moves to the composer (on a phone's Home with no chat, to the first page in the sidebar); a refusal returns focus to Update now.
    try { await onSkip(); focusSoon(["main .mbox-input", ".side-nav button"]); }
    catch (e) { setError(drainErrorText(e)); focusSoon([`[data-testid="${testId}-skip"]`]); }
    finally { busyRef.current = false; setBusy(false); }
  }
  const count = state.running.length;
  const names = state.running.map((r) => r.name).join(tr("status.listSep"));
  return (
    // [automapal-orcie-fe-3] The live region is the words only: on the whole banner it wrapped Update now, so screen readers
    // read the button out as part of the status and some skipped it when tabbing.
    <div className="drain-banner" data-testid={testId}>
      <span className="drain-text" id={textId} role="status">
        <b>{tr("drain.banner", { count })}</b>
        {names ? <small data-testid={`${testId}-running`}>{tr("drain.running", { names })}</small> : null}
      </span>
      {error ? <span className="drain-error" id={errId} role="alert" data-testid={`${testId}-error`}>{error}</span> : null}
      <button type="button" className="drain-skip" data-testid={`${testId}-skip`} aria-describedby={error ? `${textId} ${errId}` : textId} aria-disabled={busy} onClick={() => void skip()}>
        {busy ? tr("drain.skipping") : tr("drain.skip")}
      </button>
    </div>
  );
}
