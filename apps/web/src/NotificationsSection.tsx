// #1444 [automapal-orcie-frontend]: Settings → Notifications. Lists this person's channels (GET /api/me/notifications) with a
// switch each; a switch saves at once (PUT /api/me/notifications/:id {on}). The switch moves before the answer comes back and
// goes back, with an alert that says so, if the save fails. While a channel saves its switch keeps focus (aria-disabled, #858)
// and a second press is dropped, so one press sends one request.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { SignedOutError, type Api, type NotificationChannel } from "./api";
import { useT } from "./i18n";

export function NotificationsSection({ api, onSignedOut }: { api: Api; onSignedOut: () => void }) {
  const tr = useT();
  const uid = useId();
  const headingId = `${uid}-h`;
  const [channels, setChannels] = useState<NotificationChannel[] | undefined>(undefined);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const busyRef = useRef(new Set<string>());
  const [failed, setFailed] = useState<{ id: string; label: string; on: boolean } | undefined>(undefined);

  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => api.notificationChannels()).then((c) => { if (live) setChannels(c); },
      (e) => { if (!live) return; if (e instanceof SignedOutError) onSignedOut(); else setLoadFailed(true); });
    return () => { live = false; };
  }, [api, onSignedOut]);

  // The built-in channel reads in the page's language; one a plugin adds keeps the label the server gives it.
  const label = useCallback((c: NotificationChannel) => (c.id === "inbox" ? tr("settings.notifications.channel.inbox") : c.label), [tr]);

  const put = (id: string, on: boolean) => setChannels((cs) => cs?.map((c) => (c.id === id ? { ...c, on } : c)));
  async function toggle(c: NotificationChannel, on: boolean) {
    if (busyRef.current.has(c.id)) return;
    busyRef.current.add(c.id);
    setBusy(new Set(busyRef.current));
    setFailed(undefined);
    put(c.id, on);
    try { put(c.id, await api.setNotificationChannel(c.id, on)); }
    catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      put(c.id, !on);
      setFailed({ id: c.id, label: label(c), on });
    } finally { busyRef.current.delete(c.id); setBusy(new Set(busyRef.current)); }
  }

  const errorId = `${uid}-err`;
  return (
    <>
      <h2 id={headingId}>{tr("settings.notifications.heading")}</h2>
      <p className="admin-sub">{tr("settings.notifications.lead")}</p>
      {failed ? <p className="error" role="alert" id={errorId} data-testid="notifications-error">
        {tr(failed.on ? "settings.notifications.failedOn" : "settings.notifications.failedOff", { name: failed.label })}</p> : null}
      {channels === undefined
        ? (loadFailed ? <p className="error" role="alert" data-testid="notifications-error">{tr("settings.notifications.loadFailed")}</p>
          : <p role="status" data-testid="notifications-loading">{tr("common.loading")}</p>)
        : channels.length === 0 ? <p className="admin-sub" data-testid="notifications-none">{tr("settings.notifications.none")}</p> : (
          <ul className="provider-list" aria-labelledby={headingId} data-testid="notifications-list">
            {channels.map((c) => (
              <li key={c.id} className="provider-row sudo-row" data-testid="notifications-row" data-channel={c.id}>
                <label className="sudo-label">
                  <span className="sudo-text">
                    <strong>{label(c)}</strong>
                    <span className={c.on ? "provider-state on" : "provider-state todo"} data-testid="notifications-state">{tr(c.on ? "settings.notifications.on" : "settings.notifications.off")}</span>
                  </span>
                  <input type="checkbox" role="switch" className="switch" data-testid="notifications-switch" checked={c.on}
                    aria-disabled={busy.has(c.id) || undefined} aria-describedby={failed?.id === c.id ? errorId : undefined}
                    onChange={(ev) => void toggle(c, ev.currentTarget.checked)} />
                </label>
              </li>
            ))}
          </ul>
        )}
    </>
  );
}
