// D136 (owner, home-network access): Settings → Connections shows the home-network listener read-only. Turning it on or off
// happens on this computer (`orcie lan on|off`, or the `orcie setup` question), never from a page that may itself travel
// unencrypted. Everything from GET /api/lan is normalized (api.ts normalizeLan) and rendered as plain text, never as links.
// Shown only when the server serves the route (`features.lan`). Author: automapal-frontend-dev.
// #182: while the listener is on, the home-network HTTPS state, read from the same `lan-https` row as `orcie doctor`
// (GET /api/doctor) and worded by doctorWords, so Connections, the CLI and the Doctor panel never disagree. While HTTPS is
// serving, its https://<name>:<port> link (GET /api/lan `tls.name`, as `orcie lan status` prints it) is listed first. [automapal-orcie-fe-4]
import { useEffect, useId, useState } from "react";
import { Api, ApiError, SignedOutError } from "./api";
import type { DoctorCheck, LanStatus } from "./api";
import { doctorWords } from "./doctorText";
import { withCode } from "./Doctor";
import { forbiddenText } from "./notEncrypted";
import { t, useT } from "./i18n";
import { bothText, serverForm } from "./commands";
import { rich } from "./i18n/rich";

/** The commands, the same in every language; they go into the sentence as {on} and {off}. */
const LAN_OFF_CMD = "orcie lan off"; // no `lan on` hint: setup turns it on (server-commands rule)
// D140: read in the current language each time (getters); the English is the same as before.
export const LAN_TEXT = {
  get heading() { return t("settings.lan.heading"); },
  get off() { return t("settings.lan.off"); },
  on: (port?: number) => (port ? t("settings.lan.onPort", { port }) : t("settings.lan.on")),
  get noAddress() { return t("settings.lan.noAddress"); },
  get names() { return t("settings.lan.names"); },
  get skipped() { return t("settings.lan.skipped"); },
  dropped: (n: number) => t("settings.lan.dropped", { count: n, n: n.toLocaleString("en") }),
  get how() { return t("settings.lan.how", { off: bothText(LAN_OFF_CMD) }); },
  /** While HTTPS is serving, the "Not encrypted" line would be wrong for the https link. */
  get howHttps() { return t("settings.lan.howHttps", { off: bothText(LAN_OFF_CMD) }); },
  get failed() { return t("settings.lan.failed"); },
  https: (detail: string) => t("settings.lan.https", { detail }),
  get httpsLink() { return t("settings.lan.httpsLink"); },
  get otherAddresses() { return t("settings.lan.otherAddresses"); },
};

/** #272 [automapal-orcie-frontend]: the how-to line with each command as code marked lang="en", so a Chinese voice reads
 * `orcie lan off` as written instead of spelling it in Chinese. Its text is LAN_TEXT.how / howHttps, word for word. */
function HowLine({ https }: { https: boolean }) {
  const cmd = (c: string) => <code lang="en">{c}</code>;
  const off = rich(t("cmd.both"), { cmd: cmd(LAN_OFF_CMD), sudo: cmd(serverForm(LAN_OFF_CMD)) });
  return <>{rich(t(https ? "settings.lan.howHttps" : "settings.lan.how"), { off: <>{off}</> })}</>;
}

/** #182: the doctor's `lan-https` row (no row: the server doesn't report it, so nothing is shown). */
function LanHttps({ check }: { check: DoctorCheck }) {
  const w = doctorWords(check);
  // Next 1 [automapal-orcie-fe-3]: the level is said, not only shown by color (the same named mark as the Doctor panel), and
  // the fix line starts with "Fix: " as it does there.
  const level = check.level === "ok" ? "ok" : check.level === "warn" ? "warn" : "fail";
  return <div className={`lan-https doctor-check ${check.level}`} data-testid="lan-https" data-level={check.level} data-code={check.code}>
    <span className="doctor-mark" role="img" data-testid="lan-https-mark" aria-label={t(`doctor.level.${level}`)}>{level === "ok" ? "✓" : level === "warn" ? "!" : "✕"}</span>
    <div className="doctor-body">
      <p>{LAN_TEXT.https(w.detail)}</p>
      {check.level !== "ok" && w.fix ? <p className="admin-sub" data-testid="lan-https-fix">{t("doctor.fix")}{withCode(w.fix)}</p> : null}
    </div>
  </div>;
}

export function LanSection({ api, onSignedOut }: { api: Api; onSignedOut: () => void }) {
  useT(); // re-render in the new language (LAN_TEXT reads it)
  const errorId = useId();
  const [lan, setLan] = useState<LanStatus | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [https, setHttps] = useState<DoctorCheck | undefined>();
  const on = lan?.on === true;
  useEffect(() => {
    if (!on) return;
    let live = true;
    // Best effort: a doctor that fails or isn't served leaves the section as it was.
    Promise.resolve().then(() => api.doctor()).then((checks) => {
      if (live) setHttps(checks?.find((c) => c.id === "lan-https"));
    }).catch((e) => { if (live && e instanceof SignedOutError) onSignedOut(); });
    return () => { live = false; };
  }, [api, on, onSignedOut]);
  useEffect(() => {
    let live = true;
    api.lan().then((l) => { if (live) setLan(l); }).catch((e) => {
      if (!live) return;
      if (e instanceof SignedOutError) onSignedOut();
      else setError(e instanceof ApiError && e.status === 403 ? forbiddenText(e) : LAN_TEXT.failed);
    });
    return () => { live = false; };
  }, [api, onSignedOut]);
  // #272: a failed read describes the section, so moving into it says why it is empty, not only the one-time alert.
  return <section data-testid="lan-section" aria-labelledby="lan-heading" {...(error ? { "aria-describedby": errorId } : {})}>
    <h2 id="lan-heading">{LAN_TEXT.heading}</h2>
    {error ? <p className="error" role="alert" data-testid="lan-error" id={errorId}>{error}</p>
      // #308 [automapal-orcie-fe-2]: a status while GET /api/lan is out, so the heading never stands alone and silent.
      : !lan ? <p className="admin-sub" role="status" data-testid="lan-loading">{t("common.loading")}</p>
      : <div data-testid={lan.on ? "lan-on" : "lan-off"}>
        {lan.on && lan.httpsLink ? <div data-testid="lan-https-link">
          {/* Next 1 [automapal-orcie-fe-3]: each list is named by the line that introduces it. */}
          <p id="lan-https-link-label">{LAN_TEXT.httpsLink}</p>
          <ul className="lan-list" aria-labelledby="lan-https-link-label"><li><code>{lan.httpsLink}</code></li></ul>
        </div> : null}
        {!lan.on ? <p>{LAN_TEXT.off}</p> : lan.addresses.length === 0 ? (lan.httpsLink ? null : <p>{LAN_TEXT.noAddress}</p>) : lan.httpsLink ? <>
          <p className="admin-sub" id="lan-addresses-label">{LAN_TEXT.otherAddresses}</p>
          <ul className="lan-list" data-testid="lan-addresses" aria-labelledby="lan-addresses-label">{lan.addresses.map((a) => <li key={a}><code>{a}</code></li>)}</ul>
        </> : <>
          <p id="lan-addresses-label">{LAN_TEXT.on(lan.port)}</p>
          <ul className="lan-list" data-testid="lan-addresses" aria-labelledby="lan-addresses-label">{lan.addresses.map((a) => <li key={a}><code>{a}</code></li>)}</ul>
        </>}
        {lan.on && lan.names.length > 0 ? <p data-testid="lan-names">{LAN_TEXT.names} {lan.names.join(", ")}</p> : null}
        {lan.on && lan.skipped.length > 0 ? <p className="admin-sub" data-testid="lan-skipped">{LAN_TEXT.skipped} {lan.skipped.map((k) => `${k.iface} (${k.why})`).join(", ")}</p> : null}
        {lan.on && https ? <LanHttps check={https} /> : null}
        {lan.dropped > 0 ? <p className="admin-sub" data-testid="lan-dropped">{LAN_TEXT.dropped(lan.dropped)}</p> : null}
        {lan.on ? <p className="admin-sub" data-testid="lan-how"><HowLine https={Boolean(lan.httpsLink)} /></p> : null}
      </div>}
  </section>;
}
