// #453: the owner's banner while an upgrade waits for running turns. It lists who is still working and offers
// "Update now" (POST /api/drain/skip). Like PauseBanner, it catches its own refusal so the banner stays useful.
import { useState } from "react";
import { focusIfLost, useFocusAfter } from "./focusAfter";
import { ApiError } from "./api";
import type { ServerDrain } from "./drain";
import { forbiddenText } from "./notEncrypted";
import { t, useT } from "./i18n";

export function drainErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 403 || e.status === 401) return forbiddenText(e);
    if (e.status === 501) return t("drain.err.unsupported");
  }
  return t("drain.err");
}

/** Where focus goes when the banner leaves: the message box of an open chat, else the page's title (each takes focus by script). */
export const MAIN_FOCUS = ["main .mbox-input:not(:disabled)", "main h1[tabindex='-1']", "main h2[tabindex='-1']", "[data-testid='gs-title']", "[data-testid='gs-phone']"];

export function DrainBanner({ state, onSkip, testId = "drain-banner" }: { state: ServerDrain | undefined; onSkip: () => Promise<void>; testId?: string }) {
  const tr = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const focusAfter = useFocusAfter();
  if (!state?.draining) return null;
  // #298 [automapal-orcie-fe-3]: the button is disabled while it works, which drops focus on <body>. A refusal puts focus back
  // on it, beside the error; on success the banner goes, so focus goes to the message box or the page's title.
  async function skip() {
    setBusy(true);
    setError(undefined);
    try { await onSkip(); focusIfLost(MAIN_FOCUS); } catch (e) { setError(drainErrorText(e)); focusAfter({ testid: `${testId}-skip` }); } finally { setBusy(false); }
  }
  const count = state.running.length;
  const names = state.running.map((r) => r.name).join(tr("status.listSep"));
  return (
    <div className="drain-banner" data-testid={testId}>
      <span className="drain-text" role="status">
        <b>{tr("drain.banner", { count })}</b>
        {names ? <small data-testid={`${testId}-running`}>{tr("drain.running", { names })}</small> : null}
      </span>
      {error ? <span className="drain-error" role="alert" data-testid={`${testId}-error`}>{error}</span> : null}
      <button type="button" className="drain-skip" data-testid={`${testId}-skip`} disabled={busy} onClick={() => void skip()}>
        {busy ? tr("drain.skipping") : tr("drain.skip")}
      </button>
    </div>
  );
}
