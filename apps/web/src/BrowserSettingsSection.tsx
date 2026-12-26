// #633: Settings > Browser, the per-file download cap for every agent's browser (GET/PUT /api/browser/download-cap). The same
// cap is in each agent's Downloads panel; here the owner finds it without opening a browser first. A file over the cap is
// refused, and the agent is told to ask the owner to raise it here.
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError, DOWNLOAD_CAP_FALLBACK_MB, SignedOutError, type Api } from "./api";
import { forbiddenText, tryAgainText } from "./notEncrypted";
import { useT } from "./i18n";
import { useFocusAfter } from "./focusAfter";

/** The bound used until the server says its own (`limitMb`: the browser disk, else the free space; contract browser.ts). */
export const DOWNLOAD_CAP_MAX_MB = DOWNLOAD_CAP_FALLBACK_MB;
export const capOk = (n: number, limitMb: number = DOWNLOAD_CAP_MAX_MB): boolean => Number.isInteger(n) && n >= 1 && n <= limitMb;

export function BrowserSettingsSection({ api, onSignedOut }: { api: Pick<Api, "browserDownloadCap" | "setBrowserDownloadCap">; onSignedOut: () => void }) {
  const tr = useT();
  const [maxMb, setMaxMb] = useState<number | undefined | null>(null); // null: loading; undefined: could not read it
  const [limitMb, setLimitMb] = useState(DOWNLOAD_CAP_MAX_MB);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false); // Settings a11y [automapal-orcie-frontend]: one press, one request (Save stays focusable, #858)
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  // #298 Next 1 [automapal-orcie-fe-3]: a number out of range marks the field invalid, names the note as its error, and takes
  // focus there; after a save (Save is then disabled, as nothing changed) focus goes back to the field instead of <body>.
  const [invalid, setInvalid] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const focusAfter = useFocusAfter();
  const fail = useCallback((e: unknown) => {
    if (e instanceof SignedOutError) { onSignedOut(); return; }
    if (e instanceof ApiError && e.code === "2fa_required") return; // the two-step prompt asks, then the owner tries again
    if (e instanceof ApiError && e.code === "bad_cap") {
      // The browser disk (or the free space) changed since the page loaded: read the bound again and say it.
      void Promise.resolve().then(() => api.browserDownloadCap()).then((c) => c.limitMb, () => limitMb)
        .then((l) => { setLimitMb(l); setInvalid(true); setNote({ ok: false, text: tr("settings.browser.capRange", { max: l }) }); });
      return;
    }
    setNote({ ok: false, text: e instanceof ApiError && e.status === 403 ? forbiddenText(e) : tryAgainText(e) });
  }, [api, limitMb, onSignedOut, tr]);

  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => api.browserDownloadCap()).then((c) => { if (live) { setMaxMb(c.maxMb); setLimitMb(c.limitMb); setValue(String(c.maxMb)); } },
      (e) => { if (!live) return; if (e instanceof SignedOutError) onSignedOut(); else setMaxMb(undefined); });
    return () => { live = false; };
  }, [api, onSignedOut]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (busyRef.current) return;
    const n = Number(value.trim());
    if (value.trim() === "" || !capOk(n, limitMb)) { setInvalid(true); setNote({ ok: false, text: tr("settings.browser.capRange", { max: limitMb }) }); inputRef.current?.focus(); return; }
    focusAfter({ testid: "browser-cap" });
    busyRef.current = true;
    setBusy(true); setNote(undefined); setInvalid(false);
    try { const m = await api.setBrowserDownloadCap(n); setMaxMb(m); setValue(String(m)); setNote({ ok: true, text: tr("settings.browser.capSaved", { mb: m }) }); }
    catch (err) { fail(err); }
    finally { busyRef.current = false; setBusy(false); }
  }

  return (
    <div data-testid="browser-settings">
      <h2>{tr("settings.browser.heading")}</h2>
      <p className="admin-sub">{tr("settings.browser.lead")}</p>
      {maxMb === null ? <p>{tr("common.loading")}</p> : maxMb === undefined ? <p className="error" role="alert" data-testid="browser-cap-unavailable">{tr("settings.browser.unavailable")}</p> : (
        <form className="browser-cap-form" noValidate onSubmit={(e) => void save(e)}>
          <label className="browser-cap-field" htmlFor="browser-cap-input">{tr("settings.browser.cap")}</label>
          <div className="browser-cap-row">
            <input id="browser-cap-input" type="number" inputMode="numeric" data-testid="browser-cap" min={1} max={limitMb} step={1}
              ref={inputRef} aria-invalid={invalid || undefined} aria-describedby={invalid && note ? "browser-cap-hint browser-cap-note" : "browser-cap-hint"}
              // read-only, not disabled, while saving: Enter in the field keeps focus there
              value={value} onChange={(e) => { setValue(e.target.value); setNote(undefined); setInvalid(false); }} readOnly={busy} />
            <button type="submit" data-testid="browser-cap-save" aria-disabled={busy || undefined}
              // #245 [automapal-orcie-fe]: a failed save is named on Save itself, not only announced once
              aria-describedby={note && !note.ok && !invalid ? "browser-cap-note" : undefined} disabled={!busy && value.trim() === String(maxMb)}>{tr("settings.browser.capSave")}</button>
          </div>
          <p className="admin-sub" id="browser-cap-hint" data-testid="browser-cap-hint">{tr("settings.browser.capHint", { max: limitMb })}</p>
        </form>
      )}
      {/* #245 [automapal-orcie-fe]: the "saved" status is mounted once the cap is read, so its text is announced when it fills. */}
      {typeof maxMb === "number" ? <p className={note?.ok ? "admin-ok" : "sr-only"} role="status" {...(note?.ok ? { id: "browser-cap-note", "data-testid": "browser-cap-note" } : {})}>{note?.ok ? note.text : null}</p> : null}
      {note && !note.ok ? <p className="error" role="alert" id="browser-cap-note" data-testid="browser-cap-note">{note.text}</p> : null}
    </div>
  );
}
