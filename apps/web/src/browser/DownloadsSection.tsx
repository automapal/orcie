// #568: what the agent's browser saved to its downloads/ folder. While any file is there the agent's turns are marked untrusted;
// only Clear (owner only, confirmed) lifts that. File names come from the web page, so they are shown as plain text only.
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { SignedOutError, type Api, type BrowserDownloads } from "../api";
import { useT } from "../i18n";
import { isLanPower } from "../notEncrypted";
import { LanPowerNote } from "../LanPowerNote";
import { formatDate, FULL } from "../i18n/dates";
import { capOk } from "../BrowserSettingsSection";

export function sizeText(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function DownloadsSection({ api, agentId, agentName, onSignedOut, compact }: {
  api: Pick<Api, "browserDownloads" | "browserClearDownloads" | "setBrowserDownloadCap">;
  agentId: string; agentName: string; onSignedOut: () => void;
  /** The small floating view: nothing at all unless files are there, and then only the warning, the list and Clear. */
  compact?: boolean;
}) {
  const tr = useT();
  const [data, setData] = useState<BrowserDownloads | undefined>();
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [cap, setCap] = useState("");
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
    setBusy(true); setFailed(false);
    try { await api.browserClearDownloads(agentId); setData({ ...data, files: [] }); setAsk(false); }
    catch (e) { failChange(e); } finally { setBusy(false); }
  };
  const saveCap = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number(cap);
    if (!capOk(n, Number.MAX_SAFE_INTEGER)) { setLanPower(false); setFailed(true); return; } // the bound is the server's (#633 limitMb); over it is bad_cap
    setBusy(true); setFailed(false);
    try { const m = await api.setBrowserDownloadCap(n); setData({ ...data, maxMb: m }); setCap((c) => (c === cap ? String(m) : c)); }
    catch (err) { failChange(err); } finally { setBusy(false); }
  };
  const present = data.files.length > 0;
  if (compact && !present && !failed) return null;

  return (
    <div className="bp-downloads" data-testid="downloads">
      <h3>{tr("browser.dl.title")}</h3>
      {present ? <p className="bp-note" data-testid="downloads-taint">{tr("browser.dl.taint", { name: agentName })}</p> : <p className="bp-note" data-testid="downloads-none">{tr("browser.dl.none")}</p>}
      {present ? (
        <ul data-testid="downloads-list">
          {data.files.map((f) => (
            <li key={f.name}><span className="dl-name">{f.name}</span> <span className="dl-meta">{sizeText(f.size)} · {formatDate(f.savedAt, FULL)}</span></li>
          ))}
        </ul>
      ) : null}
      <div className="bp-row">
        {present ? (ask ? (
          <span className="bp-confirm">
            <span>{tr("browser.dl.clearAsk", { count: data.files.length, name: agentName })}</span>
            <button type="button" data-testid="downloads-clear-now" onClick={() => void clear()} disabled={busy}>{tr("browser.dl.clearNow")}</button>
            <button type="button" onClick={() => setAsk(false)}>{tr("common.cancel")}</button>
          </span>
        ) : <button type="button" data-testid="downloads-clear" onClick={() => setAsk(true)} disabled={busy}>{tr("browser.dl.clear")}</button>) : null}
      </div>
      {compact ? null : <form className="bp-row" noValidate onSubmit={(e) => void saveCap(e)}>
        <label className="bp-field"><span>{tr("browser.dl.cap")}</span>
          <input type="number" data-testid="downloads-cap" min={1} value={cap} onChange={(e) => setCap(e.target.value)} /></label>
        <button type="submit" data-testid="downloads-cap-save" disabled={busy}>{tr("browser.dl.capSave")}</button>
      </form>}
      {compact ? null : <p className="bp-note">{tr("browser.dl.capNote")}</p>}
      {failed && lanPower ? <LanPowerNote testId="downloads-error" role="alert" />
        : failed ? <p className="bp-msg error" role="alert" data-testid="downloads-error">{tr("browser.dl.failed")}</p> : null}
    </div>
  );
}
