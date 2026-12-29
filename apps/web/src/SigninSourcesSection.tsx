// #1632 slice 2 [automapal-orcie-frontend]: Settings → Sign-in (design d1632 §1). The owner sees every sign-in source
// (GET /api/settings/signin) with one switch each, saved with PUT /api/settings/signin/:id. A plugin's label is plain text.
// The server keeps the owner's last way in on (409 last_owner_source) and asks for two-step first (403 2fa_setup_required);
// both are said in words. A server without the route shows nothing here.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import type { SigninSourceSetting } from "./contract";
import { tryAgainText } from "./notEncrypted";
import { SigninGroupsEditor } from "./SigninGroupsEditor";
import { t, useT } from "./i18n";

export const SIGNIN_TEXT = {
  get lastOwner() { return t("settings.signin.lastOwner"); },
  get needs2fa() { return t("settings.signin.needs2fa"); },
};

/** The words for a refused save. Undefined for the two-step prompt, which asks by itself. */
export function signinSaveError(e: unknown): string | undefined {
  if (e instanceof ApiError && e.code === "2fa_required") return undefined;
  if (e instanceof ApiError && e.status === 409 && e.code === "last_owner_source") return SIGNIN_TEXT.lastOwner;
  if (e instanceof ApiError && e.code === "2fa_setup_required") return SIGNIN_TEXT.needs2fa;
  return tryAgainText(e);
}

export function SigninSourcesSection({ api, onSignedOut }: { api: Api; onSignedOut: () => void }) {
  const tr = useT();
  const [sources, setSources] = useState<readonly SigninSourceSetting[] | undefined | null>(null); // null: loading; undefined: not served
  const [loadFailed, setLoadFailed] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const [failedId, setFailedId] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  // #858: a ref too, so a second press before the re-render is ignored; the switch stays focusable (aria-disabled).
  const busyRef = useRef(false);
  const [saying, setSaying] = useState("");
  const uid = useId();
  const headingId = `${uid}-h`;
  const noteId = `${uid}-note`;

  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => api.signinSettings()).then((v) => { if (live) setSources(v ? v.sources : undefined); }, (e) => {
      if (!live) return;
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      setLoadFailed(true); setNote({ ok: false, text: tryAgainText(e) });
    });
    return () => { live = false; };
  }, [api, onSignedOut]);

  const set = useCallback(async (s: SigninSourceSetting, enabled: boolean) => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setNote(undefined); setFailedId(undefined);
    setSaying(t(enabled ? "settings.signin.turningOn" : "settings.signin.turningOff", { label: s.label }));
    try {
      const row = await api.setSigninSource(s.id, enabled);
      setSources((list) => list?.map((x) => (x.id === row.id ? row : x)));
      setNote({ ok: true, text: t(row.enabled ? "settings.signin.on" : "settings.signin.off", { label: row.label }) });
    } catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      const text = signinSaveError(e);
      if (text !== undefined) { setFailedId(s.id); setNote({ ok: false, text }); }
    } finally { busyRef.current = false; setBusy(false); setSaying(""); }
  }, [api, onSignedOut]);

  if (sources === undefined && !loadFailed) return null;
  return (
    <div data-testid="settings-signin">
      <h2 id={headingId}>{tr("settings.signin.heading")}</h2>
      <p className="admin-sub">{tr("settings.signin.lead")}</p>
      {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} id={noteId} data-testid="signin-source-note">{note.text}</p> : null}
      <p className="sr-only" role="status" data-testid="signin-source-said">{saying}</p>
      {sources === null ? (loadFailed ? null : <p role="status">{tr("common.loading")}</p>) : sources === undefined ? null : sources.length === 0
        ? <p className="admin-sub" data-testid="signin-sources-none">{tr("settings.signin.none")}</p>
        : <ul className="provider-list" aria-labelledby={headingId} data-testid="signin-sources-settings">
          {sources.map((s) => {
            const whyId = `${uid}-why-${s.id}`;
            const name = s.kind === "google" ? tr("settings.signin.google") : s.kind === "password" ? tr("settings.signin.password") : s.label;
            const why = [s.state === "unavailable" ? tr("settings.signin.unavailable") : "", s.reachesOwner ? tr("settings.signin.reachesOwner") : ""].filter(Boolean);
            return (
              <li key={s.id} className="provider-row" data-testid={`signin-source-row-${s.id}`} data-kind={s.kind}>
                <label className="sudo-label">
                  <span className="sudo-text">
                    <strong>{name}</strong>
                    <span className={s.enabled ? "provider-state on" : "provider-state todo"} data-testid={`signin-source-state-${s.id}`}>{tr(s.enabled ? "settings.signin.state.on" : "settings.signin.state.off")}</span>
                  </span>
                  <input type="checkbox" role="switch" className="switch" data-testid={`signin-source-toggle-${s.id}`} checked={s.enabled}
                    aria-disabled={busy} aria-label={tr("settings.signin.switch", { label: s.label })}
                    aria-describedby={[why.length > 0 ? whyId : "", note && !note.ok && failedId === s.id ? noteId : ""].filter(Boolean).join(" ") || undefined}
                    onChange={(ev) => void set(s, ev.currentTarget.checked)} />
                </label>
                {why.length > 0 ? <p className="admin-sub" id={whyId} data-testid={`signin-source-why-${s.id}`}>{why.join(" ")}</p> : null}
                {/* #1632 slice 4 [automapal-orcie-frontend]: this source's group-to-role map. */}
                <SigninGroupsEditor api={api} sourceId={s.id} label={name} onSignedOut={onSignedOut} />
              </li>
            );
          })}
        </ul>}
    </div>
  );
}
