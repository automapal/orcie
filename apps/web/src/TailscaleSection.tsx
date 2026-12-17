// D107 (owner, Tailscale access): Settings → Connections shows it read-only: the tailnet name, whether Tailscale still points
// at Orcie, the funnel and status-unknown warnings, and a sign-in lock with its end. Turning it on or off is
// `orcie public tailscale on|off` on this computer. Everything from GET /api/tailscale is normalized (api.ts) and shown as
// plain text, never as a link. Shown only with `features.tailscale`. Author: automapal-frontend-dev.
import { useEffect, useState } from "react";
import { Api, ApiError, SignedOutError } from "./api";
import type { TailscaleStatus } from "./api";
import { forbiddenText } from "./notEncrypted";

const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
export const TAILSCALE_TEXT = {
  heading: "Tailscale",
  off: "Off. To reach Orcie from your own devices over Tailscale, run orcie public tailscale on on this computer.",
  on: "On. Your devices on your tailnet can open Orcie at:",
  notHere: "Tailscale no longer points at Orcie. Run orcie public tailscale on again on this computer.",
  funnel: "Tailscale Funnel is on for Orcie's port, which would put it on the public internet. Orcie refuses every request over Tailscale until Funnel is off.",
  statusUnknown: "Orcie can't read Tailscale's status, so it refuses requests over Tailscale until it can. Check that Tailscale is running on this computer.",
  locked: (iso: string) => `Sign-in over Tailscale is locked until ${hhmm(iso)} after too many failed attempts. This computer and your cloud address still work.`,
  how: "Only you, on your own tailnet, can reach it, over an encrypted address. Sign in there with a link from orcie public tailscale link on this computer.",
  failed: "Couldn't read the Tailscale setting. Try again later.",
} as const;

export function TailscaleSection({ api, onSignedOut }: { api: Api; onSignedOut: () => void }) {
  const [ts, setTs] = useState<TailscaleStatus | undefined>();
  const [error, setError] = useState<string | undefined>();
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
      : !ts ? null
      : !ts.on ? <p data-testid="tailscale-off">{TAILSCALE_TEXT.off}</p>
      : <div data-testid="tailscale-on">
        {ts.funnel ? <p className="error" role="alert" data-testid="tailscale-funnel">{TAILSCALE_TEXT.funnel}</p> : null}
        {ts.statusUnknown ? <p className="error" role="alert" data-testid="tailscale-status-unknown">{TAILSCALE_TEXT.statusUnknown}</p> : null}
        {ts.pointsHere === false ? <p className="error" data-testid="tailscale-not-here">{TAILSCALE_TEXT.notHere}</p> : null}
        {ts.name ? <><p>{TAILSCALE_TEXT.on}</p><ul className="lan-list"><li><code data-testid="tailscale-name">{`https://${ts.name}`}</code></li></ul></> : null}
        {ts.lockedUntil ? <p className="error" data-testid="tailscale-locked">{TAILSCALE_TEXT.locked(ts.lockedUntil)}</p> : null}
        <p className="admin-sub" data-testid="tailscale-how">{TAILSCALE_TEXT.how}</p>
      </div>}
  </section>;
}
