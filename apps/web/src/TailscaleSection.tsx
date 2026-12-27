// D107 (owner, Tailscale access): Settings → Connections shows it read-only: the tailnet name, whether Tailscale still points
// at Orcie, the funnel and status-unknown warnings, and a sign-in lock with its end. Turning it on or off is
// `orcie public tailscale on|off` on this computer. Everything from GET /api/tailscale is normalized (api.ts) and shown as
// plain text, never as a link. Shown only with `features.tailscale`. Author: automapal-frontend-dev.
import { useEffect, useId, useState } from "react";
import { Api, ApiError, SignedOutError } from "./api";
import type { TailscaleStatus } from "./api";
import { forbiddenText } from "./notEncrypted";
import { t, useT } from "./i18n";
import { bothText } from "./commands";
import { formatDate } from "./i18n/dates";

// English keeps its 24-hour en-GB clock; other languages use their own.
const hhmm = (iso: string) => formatDate(iso, { hour: "2-digit", minute: "2-digit" }, { en: "en-GB" });
/** The commands, the same in every language; they go into the sentences as {cmd}. */
const TS_ON_CMD = "orcie public tailscale on", TS_LINK_CMD = "orcie public tailscale link";
// D140: read in the current language each time (getters); the English is the same as before.
export const TAILSCALE_TEXT = {
  get heading() { return t("settings.tailscale.heading"); },
  get off() { return t("settings.tailscale.off", { cmd: bothText(TS_ON_CMD) }); },
  get on() { return t("settings.tailscale.on"); },
  get notHere() { return t("settings.tailscale.notHere", { cmd: bothText(TS_ON_CMD) }); },
  get funnel() { return t("settings.tailscale.funnel"); },
  get statusUnknown() { return t("settings.tailscale.statusUnknown"); },
  locked: (iso: string) => t("settings.tailscale.locked", { time: hhmm(iso) }),
  get how() { return t("settings.tailscale.how", { cmd: bothText(TS_LINK_CMD) }); },
  get failed() { return t("settings.tailscale.failed"); },
};

export function TailscaleSection({ api, onSignedOut }: { api: Api; onSignedOut: () => void }) {
  useT(); // re-render in the new language (TAILSCALE_TEXT reads it)
  const [ts, setTs] = useState<TailscaleStatus | undefined>();
  const [error, setError] = useState<string | undefined>();
  const onId = useId();
  useEffect(() => {
    let live = true;
    api.tailscale().then((t) => { if (live) setTs(t); }).catch((e) => {
      if (!live) return;
      if (e instanceof SignedOutError) onSignedOut();
      else setError(e instanceof ApiError && e.status === 403 ? forbiddenText(e) : TAILSCALE_TEXT.failed);
    });
    return () => { live = false; };
  }, [api, onSignedOut]);
  return <section data-testid="tailscale-section" aria-labelledby="tailscale-heading">
    <h2 id="tailscale-heading">{TAILSCALE_TEXT.heading}</h2>
    {error ? <p className="error" role="alert" data-testid="tailscale-error">{error}</p>
      // #308 [automapal-orcie-fe-2]: a status while GET /api/tailscale is out, so the heading never stands alone and silent.
      : !ts ? <p className="admin-sub" role="status" data-testid="tailscale-loading">{t("common.loading")}</p>
      : !ts.on ? <p data-testid="tailscale-off">{TAILSCALE_TEXT.off}</p>
      : <div data-testid="tailscale-on">
        {ts.funnel ? <p className="error" role="alert" data-testid="tailscale-funnel">{TAILSCALE_TEXT.funnel}</p> : null}
        {ts.statusUnknown ? <p className="error" role="alert" data-testid="tailscale-status-unknown">{TAILSCALE_TEXT.statusUnknown}</p> : null}
        {ts.pointsHere === false ? <p className="error" role="alert" data-testid="tailscale-not-here">{TAILSCALE_TEXT.notHere}</p> : null}
        {/* #435 [automapal-orcie-fe-4]: the address list is named by the line that introduces it, as on Home network. */}
        {ts.name ? <><p id={onId}>{TAILSCALE_TEXT.on}</p><ul className="lan-list" data-testid="tailscale-names" aria-labelledby={onId}><li><code data-testid="tailscale-name">{`https://${ts.name}`}</code></li></ul></> : null}
        {ts.lockedUntil ? <p className="error" role="alert" data-testid="tailscale-locked">{TAILSCALE_TEXT.locked(ts.lockedUntil)}</p> : null}
        <p className="admin-sub" data-testid="tailscale-how">{TAILSCALE_TEXT.how}</p>
      </div>}
  </section>;
}
