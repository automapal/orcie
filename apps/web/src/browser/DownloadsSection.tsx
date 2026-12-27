// #568: what the agent's browser saved to its downloads/ folder. While any file is there the agent's turns are marked untrusted;
// only Clear (owner only, confirmed) lifts that. File names come from the web page, so they are shown as plain text only.
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { SignedOutError, type Api, type BrowserDownloads } from "../api";
import { useT } from "../i18n";
import { isLanPower } from "../notEncrypted";
import { LanPowerNote } from "../LanPowerNote";
import { formatDate, FULL } from "../i18n/dates";
import { capOk } from "../BrowserSettingsSection";
import { useFocusAfter } from "../focusAfter";

export function sizeText(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function DownloadsSection({ api, agentId, agentName, onSignedOut, compact, leaveTo, member = false, readOnly = false }: {
  api: Pick<Api, "browserDownloads" | "browserClearDownloads" | "setBrowserDownloadCap">;
  agentId: string; agentName: string; onSignedOut: () => void;
  /** The small floating view: nothing at all unless files are there, and then only the warning, the list and Clear. */
  compact?: boolean;
  /** a11y pass [automapal-orcie-fe]: the testid focus goes to when Clear empties the compact view (which then hides itself). */
  leaveTo?: string | undefined;
  /** #279 [automapal-orcie-frontend]: a member: no cap form (PUT /api/browser/download-cap is the owner's). Read-only: no Clear either. */
  member?: boolean;
  readOnly?: boolean;
}) {
  const tr = useT();
  const errorId = useId(); // #237: the compact and full views can both be on screen
  const [data, setData] = useState<BrowserDownloads | undefined>();
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [cap, setCap] = useState("");
  // #278 [automapal-orcie-frontend]: a refused cap marks its field; a saved cap and a finished Clear are said in a status.
  const [badCap, setBadCap] = useState(false);
  const [said, setSaid] = useState("");
  const capRef = useRef<HTMLInputElement>(null); // shown and enabled when Set is pressed, so it is focused at once
  // a11y pass [automapal-orcie-fe]: focus after Clear / Cancel / Escape lands on what is shown then, never <body>; a busy
  // button stays focusable (aria-disabled) and this ref refuses a second press.
  const focusAfter = useFocusAfter();
  const busyNow = useRef(false);
  const fail = useCallback((e: unknown) => { if (e instanceof SignedOutError) onSignedOut(); else setFailed(true); }, [onSignedOut]);
  // #671: Clear and the cap are owner-power over the home network (lan_owner_power): that refusal says why and what to do,
  // instead of the fixed "couldn't".
  const [lanPower, setLanPower] = useState(false);
  const failChange = (e: unknown) => {
    if (e instanceof SignedOutError) { onSignedOut(); return; }
    setLanPower(isLanPower(e)); setFailed(true);
  };

  useEffect(() => {
    let alive = true;
    setData(undefined); setAsk(false); setFailed(false);
    api.browserDownloads(agentId).then((d) => { if (alive) { setData(d); setCap(String(d.maxMb)); } }, (e) => { if (alive) fail(e); });
    return () => { alive = false; };
  }, [api, agentId, fail]);

  if (!data) return failed ? <p className="bp-msg error" role="alert" data-testid="downloads-error">{tr("browser.dl.failed")}</p> : null;

  const clear = async () => {
    if (busyNow.current) return;
    busyNow.current = true; setBusy(true); setFailed(false); setBadCap(false); setSaid("");
    try {
      await api.browserClearDownloads(agentId); setData({ ...data, files: [] }); setAsk(false); setSaid(tr("browser.dl.cleared"));
      const to = compact ? leaveTo : "downloads-cap";
      if (to) focusAfter({ testid: to });
    }
    catch (e) { failChange(e); } finally { busyNow.current = false; setBusy(false); }
  };
  const saveCap = async (e: FormEvent) => {
    e.preventDefault();
    if (busyNow.current) return;
    const n = Number(cap);
    setSaid("");
    if (!capOk(n, Number.MAX_SAFE_INTEGER)) { setLanPower(false); setFailed(true); setBadCap(true); capRef.current?.focus(); return; } // the bound is the server's (#633 limitMb); over it is bad_cap
    busyNow.current = true; setBusy(true); setFailed(false); setBadCap(false);
    try { const m = await api.setBrowserDownloadCap(n); setData({ ...data, maxMb: m }); setCap((c) => (c === cap ? String(m) : c)); setSaid(tr("browser.dl.capSaved", { mb: String(m) })); }
    catch (err) { failChange(err); } finally { busyNow.current = false; setBusy(false); }
  };
  const askClear = () => { if (busyNow.current) return; setAsk(true); focusAfter({ testid: "downloads-clear-now" }); };
  const cancelClear = () => { if (busyNow.current) return; setAsk(false); focusAfter({ testid: "downloads-clear" }); };
  const onConfirmKey = (e: KeyboardEvent<HTMLElement>) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancelClear(); } };
  const present = data.files.length > 0;
  // #237 [automapal-orcie-fe]: after a refusal the action buttons are described by it, so the reason is read with the button.
  const about = failed ? errorId : undefined;
  if (compact && !present && !failed) return null;
  // #278 [automapal-orcie-frontend]: the view is a region named by its heading, the list is named, the Delete question names
  // its buttons' group, and the cap field is described by its note (and by the error while it is refused).
  const ids = errorId;
  return (
    <section className="bp-downloads" data-testid="downloads" aria-labelledby={`${ids}-title`}>
      <h2 id={`${ids}-title`}>{tr("browser.dl.title")}</h2>
      {present ? <p className="bp-note" data-testid="downloads-taint">{tr("browser.dl.taint", { name: agentName })}</p> : <p className="bp-note" data-testid="downloads-none">{tr("browser.dl.none")}</p>}
      {present ? (
        <ul data-testid="downloads-list" aria-label={tr("browser.dl.files")}>
          {data.files.map((f) => (
            <li key={f.name}><span className="dl-name">{f.name}</span> <span className="dl-meta">{sizeText(f.size)} · {formatDate(f.savedAt, FULL)}</span></li>
          ))}
        </ul>
      ) : null}
      <div className="bp-row">
        {present && !readOnly ? (ask ? (
          <span className="bp-confirm" role="group" aria-labelledby={`${ids}-ask`} onKeyDown={onConfirmKey}>
            <span id={`${ids}-ask`}>{tr("browser.dl.clearAsk", { count: data.files.length, name: agentName })}</span>
            <button type="button" data-testid="downloads-clear-now" aria-describedby={about} onClick={() => void clear()} aria-disabled={busy || undefined}>{tr("browser.dl.clearNow")}</button>
            <button type="button" data-testid="downloads-clear-cancel" onClick={cancelClear} aria-disabled={busy || undefined}>{tr("common.cancel")}</button>
          </span>
        ) : <button type="button" data-testid="downloads-clear" aria-describedby={about} onClick={askClear} aria-disabled={busy || undefined}>{tr("browser.dl.clear")}</button>) : null}
      </div>
      {/* #278 nit [automapal-orcie-frontend]: the cap field and the note it is described by are shown together or not at all. */}
      {compact || member ? null : <><form className="bp-row" noValidate onSubmit={(e) => void saveCap(e)}>
        <label className="bp-field"><span>{tr("browser.dl.cap")}</span>
          <input ref={capRef} type="number" data-testid="downloads-cap" min={1} value={cap} aria-invalid={badCap || undefined}
            aria-describedby={[badCap && failed ? errorId : "", `${ids}-capnote`].filter(Boolean).join(" ")}
            onChange={(e) => { setCap(e.target.value); setBadCap(false); }} /></label>
        <button type="submit" data-testid="downloads-cap-save" aria-describedby={about} aria-disabled={busy || undefined}>{tr("browser.dl.capSave")}</button>
      </form>
      <p className="bp-note" id={`${ids}-capnote`}>{tr("browser.dl.capNote")}</p></>}
      {failed && lanPower ? <LanPowerNote id={errorId} testId="downloads-error" role="alert" />
        : failed ? <p className="bp-msg error" role="alert" id={errorId} data-testid="downloads-error">{tr("browser.dl.failed")}</p> : null}
      <p className="sr-only" role="status" data-testid="downloads-said">{said}</p>
    </section>
  );
}
