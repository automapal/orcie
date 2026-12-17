// D136 (owner, home-network access): Settings → Connections shows the home-network listener read-only. Turning it on or off
// happens on this computer (`orcie lan on|off`, or the `orcie setup` question), never from a page that may itself travel
// unencrypted. Everything from GET /api/lan is normalized (api.ts normalizeLan) and rendered as plain text, never as links.
// Shown only when the server serves the route (`features.lan`). Author: automapal-frontend-dev.
import { useEffect, useState } from "react";
import { Api, ApiError, SignedOutError } from "./api";
import type { LanStatus } from "./api";
import { forbiddenText } from "./notEncrypted";

export const LAN_TEXT = {
  heading: "Home network",
  off: "Off. Only this computer (and the encrypted address, if set up) can reach Orcie.",
  on: (port?: number) => `On${port ? `, port ${port}` : ""}. Devices on your home network can open Orcie at:`,
  noAddress: "On, but no home-network address was found on this computer right now.",
  names: "Also by name:",
  skipped: "Not offered on:",
  dropped: (n: number) => `${n.toLocaleString("en")} ${n === 1 ? "request" : "requests"} from outside the home network ${n === 1 ? "was" : "were"} refused.`,
  how: "Not encrypted. To turn it on or off, run orcie lan on or orcie lan off on this computer.",
  failed: "Couldn't read the home-network setting. Try again later.",
} as const;

export function LanSection({ api, onSignedOut }: { api: Api; onSignedOut: () => void }) {
  const [lan, setLan] = useState<LanStatus | undefined>();
  const [error, setError] = useState<string | undefined>();
  useEffect(() => {
    let live = true;
    api.lan().then((l) => { if (live) setLan(l); }).catch((e) => {
      if (!live) return;
      if (e instanceof SignedOutError) onSignedOut();
      else setError(e instanceof ApiError && e.status === 403 ? forbiddenText(e) : LAN_TEXT.failed);
    });
    return () => { live = false; };
  }, [api, onSignedOut]);
  return <section data-testid="lan-section" aria-labelledby="lan-heading">
    <h2 id="lan-heading">{LAN_TEXT.heading}</h2>
    {error ? <p className="form-error" role="alert" data-testid="lan-error">{error}</p>
      : !lan ? null
      : <div data-testid={lan.on ? "lan-on" : "lan-off"}>
        {!lan.on ? <p>{LAN_TEXT.off}</p> : lan.addresses.length === 0 ? <p>{LAN_TEXT.noAddress}</p> : <>
          <p>{LAN_TEXT.on(lan.port)}</p>
          <ul className="lan-list" data-testid="lan-addresses">{lan.addresses.map((a) => <li key={a}><code>{a}</code></li>)}</ul>
        </>}
        {lan.on && lan.names.length > 0 ? <p data-testid="lan-names">{LAN_TEXT.names} {lan.names.join(", ")}</p> : null}
        {lan.on && lan.skipped.length > 0 ? <p className="admin-sub" data-testid="lan-skipped">{LAN_TEXT.skipped} {lan.skipped.map((k) => `${k.iface} (${k.why})`).join(", ")}</p> : null}
        {lan.dropped > 0 ? <p className="admin-sub" data-testid="lan-dropped">{LAN_TEXT.dropped(lan.dropped)}</p> : null}
        <p className="admin-sub" data-testid="lan-how">{LAN_TEXT.how}</p>
      </div>}
  </section>;
}
