// D136 (owner, home-network access): Settings → Connections shows the home-network listener read-only. Turning it on or off
// happens on this computer (`orcie lan on|off`, or the `orcie setup` question), never from a page that may itself travel
// unencrypted. Everything from GET /api/lan is normalized (api.ts normalizeLan) and rendered as plain text, never as links.
// Shown only when the server serves the route (`features.lan`). Author: automapal-frontend-dev.
import { useEffect, useState } from "react";
import { Api, ApiError, SignedOutError } from "./api";
import type { LanStatus } from "./api";
import { forbiddenText } from "./notEncrypted";
import { t, useT } from "./i18n";

/** The commands, the same in every language; they go into the sentence as {on} and {off}. */
const LAN_ON_CMD = "orcie lan on", LAN_OFF_CMD = "orcie lan off";
// D140: read in the current language each time (getters); the English is the same as before.
export const LAN_TEXT = {
  get heading() { return t("settings.lan.heading"); },
  get off() { return t("settings.lan.off"); },
  on: (port?: number) => (port ? t("settings.lan.onPort", { port }) : t("settings.lan.on")),
  get noAddress() { return t("settings.lan.noAddress"); },
  get names() { return t("settings.lan.names"); },
  get skipped() { return t("settings.lan.skipped"); },
  dropped: (n: number) => t("settings.lan.dropped", { count: n, n: n.toLocaleString("en") }),
  get how() { return t("settings.lan.how", { on: LAN_ON_CMD, off: LAN_OFF_CMD }); },
  get failed() { return t("settings.lan.failed"); },
};

export function LanSection({ api, onSignedOut }: { api: Api; onSignedOut: () => void }) {
  useT(); // re-render in the new language (LAN_TEXT reads it)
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
    {error ? <p className="error" role="alert" data-testid="lan-error">{error}</p>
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
