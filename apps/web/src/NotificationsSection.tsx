// #1444 [automapal-orcie-frontend]: Settings → Notifications. Lists this person's channels (GET /api/me/notifications) with a
// switch each; a switch saves at once (PUT /api/me/notifications/:id {on}). The switch moves before the answer comes back and
// goes back, with an alert that says so, if the save fails. While a channel saves its switch keeps focus (aria-disabled, #858)
// and a second press is dropped, so one press sends one request.
// #1440 slice 5 [automapal-orcie-fe-2]: a plugin channel with a link flow (`link` on its row, plugins-settings-ui.md §6) gains a line
// under the switch: Not linked + Link my account, or Linked + Unlink. Link asks the server for the plugin's address and goes there
// only if it is https. Core sends the person back to /settings/notifications?link=<id>&result=ok|refused[&code=], which is read
// once, taken off the address, and shown in a note that gets focus. Only core's own codes get their own words; any other code is
// the plugin's, so it gets the generic words with the code in brackets ([a-z0-9_], at most 32), and never the plugin's text.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ApiError, SignedOutError, type Api, type NotificationChannel } from "./api";
import { useFocusAfter } from "./focusAfter";
import { useT } from "./i18n";

/** Core's own link refusal codes (plugin-host.md §4), each with its own words; any other code is the plugin's. */
const CORE_LINK_CODES = ["state_expired", "state_used", "other_session", "plugin_unavailable"] as const;
type CoreLinkCode = (typeof CORE_LINK_CODES)[number];
const isCoreLinkCode = (c: string | undefined): c is CoreLinkCode => (CORE_LINK_CODES as readonly string[]).includes(c ?? "");

/** The return from a plugin's link page, read off `?link=<id>&result=ok|refused[&code=]`; a code of any other form is dropped. */
export type LinkReturn = { channel: string; ok: boolean; code?: string };
export function parseLinkReturn(search: string): LinkReturn | undefined {
  const q = new URLSearchParams(search);
  const channel = q.get("link"); const result = q.get("result");
  if (!channel || channel.length > 128 || (result !== "ok" && result !== "refused")) return undefined;
  const code = q.get("code");
  return { channel, ok: result === "ok", ...(result === "refused" && code && /^[a-z0-9_]{1,32}$/.test(code) ? { code } : {}) };
}

type LinkNote = { channel: string; ok: boolean; key: "ok" | "unlinked" | "refused" | CoreLinkCode; code?: string };

export function NotificationsSection({ api, onSignedOut, go = (url) => window.location.assign(url) }: {
  api: Api; onSignedOut: () => void;
  /** Where Link my account sends the page; a test passes its own. */
  go?: ((url: string) => void) | undefined;
}) {
  const tr = useT();
  const uid = useId();
  const headingId = `${uid}-h`;
  const [channels, setChannels] = useState<NotificationChannel[] | undefined>(undefined);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const busyRef = useRef(new Set<string>());
  const [failed, setFailed] = useState<{ id: string; label: string; on: boolean } | undefined>(undefined);
  // The return from a link page, read once and taken off the address (so Back or a reload doesn't show it again).
  const [note, setNote] = useState<LinkNote | undefined>(() => {
    const r = parseLinkReturn(window.location.search);
    if (!r) return undefined;
    window.history.replaceState(window.history.state, "", window.location.pathname);
    return { channel: r.channel, ok: r.ok, key: r.ok ? "ok" : isCoreLinkCode(r.code) ? r.code : "refused", ...(r.code && !isCoreLinkCode(r.code) ? { code: r.code } : {}) };
  });
  const [linkError, setLinkError] = useState<{ channel: string; key: "refused" | "unlinkFailed" | CoreLinkCode } | undefined>(undefined);
  const [linking, setLinking] = useState<ReadonlySet<string>>(new Set());
  const linkingRef = useRef(new Set<string>());
  const noteRef = useRef<HTMLParagraphElement>(null);
  const focusAfter = useFocusAfter();

  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => api.notificationChannels()).then((c) => { if (live) setChannels(c); },
      (e) => { if (!live) return; if (e instanceof SignedOutError) onSignedOut(); else setLoadFailed(true); });
    return () => { live = false; };
  }, [api, onSignedOut]);

  // The built-in channel reads in the page's language; one a plugin adds keeps the label the server gives it.
  const label = useCallback((c: NotificationChannel) => (c.id === "inbox" ? tr("settings.notifications.channel.inbox") : c.label), [tr]);
  // A channel the list no longer has (its plugin was turned off) is named by its id, as plain text.
  const labelOf = (id: string) => { const c = channels?.find((x) => x.id === id); return c ? label(c) : id; };

  const ready = channels !== undefined || loadFailed;
  // A return note gets focus once it shows with its label (after the list loads). After Unlink focus goes to Link my account instead.
  useEffect(() => { if (note && note.key !== "unlinked" && ready) noteRef.current?.focus(); }, [note, ready]);
  // Back to this page from the plugin's (the browser's page cache): Link my account is usable again.
  useEffect(() => {
    const back = (e: PageTransitionEvent) => { if (e.persisted) { linkingRef.current.clear(); setLinking(new Set()); } };
    window.addEventListener("pageshow", back);
    return () => window.removeEventListener("pageshow", back);
  }, []);

  const busyLink = (id: string, on: boolean) => { if (on) linkingRef.current.add(id); else linkingRef.current.delete(id); setLinking(new Set(linkingRef.current)); };
  const putLinked = (id: string, linked: boolean) => setChannels((cs) => cs?.map((c) => (c.id === id && c.link ? { ...c, link: { linked } } : c)));
  async function link(c: NotificationChannel) {
    if (linkingRef.current.has(c.id)) return;
    busyLink(c.id, true); setLinkError(undefined); setNote(undefined);
    try {
      const url = await api.linkNotificationChannel(c.id);
      let https = false;
      try { https = new URL(url).protocol === "https:"; } catch { /* not an address */ }
      if (!https) { setLinkError({ channel: c.id, key: "refused" }); busyLink(c.id, false); return; }
      go(url); // stays "Opening…" while the browser leaves
    } catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      const code = e instanceof ApiError ? e.code : undefined;
      setLinkError({ channel: c.id, key: isCoreLinkCode(code) ? code : "refused" });
      busyLink(c.id, false);
    }
  }
  async function unlink(c: NotificationChannel) {
    if (linkingRef.current.has(c.id)) return;
    busyLink(c.id, true); setLinkError(undefined); setNote(undefined);
    try {
      const linked = await api.unlinkNotificationChannel(c.id);
      putLinked(c.id, linked);
      if (!linked) { setNote({ channel: c.id, ok: true, key: "unlinked" }); focusAfter({ testid: "notifications-link", row: c.id, rowTestid: "notifications-row", rowAttr: "channel" }); }
      else setLinkError({ channel: c.id, key: "unlinkFailed" });
    } catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      setLinkError({ channel: c.id, key: "unlinkFailed" });
    } finally { busyLink(c.id, false); }
  }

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
  const linkErrorId = `${uid}-link-err`;
  const hintId = (id: string) => `${uid}-hint-${id}`;
  return (
    <>
      <h2 id={headingId}>{tr("settings.notifications.heading")}</h2>
      <p className="admin-sub">{tr("settings.notifications.lead")}</p>
      {failed ? <p className="error" role="alert" id={errorId} data-testid="notifications-error">
        {tr(failed.on ? "settings.notifications.failedOn" : "settings.notifications.failedOff", { name: failed.label })}</p> : null}
      {note && ready ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} tabIndex={-1} ref={noteRef}
        data-testid="notifications-link-note" data-channel={note.channel}>
        {note.key === "ok" ? tr("notifications.link.ok", { label: labelOf(note.channel) })
          : note.key === "unlinked" ? tr("notifications.link.unlinked", { label: labelOf(note.channel) })
          : note.key === "refused" ? tr("notifications.link.refused", { label: labelOf(note.channel) })
          : tr(`notifications.link.err.${note.key}`, { label: labelOf(note.channel) })}
        {note.code ? <> <code data-testid="notifications-link-code">[{note.code}]</code></> : null}</p> : null}
      {linkError ? <p className="error" role="alert" id={linkErrorId} data-testid="notifications-link-error" data-channel={linkError.channel}>
        {linkError.key === "refused" ? tr("notifications.link.refused", { label: labelOf(linkError.channel) })
          : linkError.key === "unlinkFailed" ? tr("notifications.link.unlinkFailed", { label: labelOf(linkError.channel) })
          : tr(`notifications.link.err.${linkError.key}`, { label: labelOf(linkError.channel) })}</p> : null}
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
                {c.link ? <p className="notifications-link-line" data-testid="notifications-link-state" data-linked={String(c.link.linked)}>
                  <span className={c.link.linked ? "provider-state on" : "provider-state todo"}>{tr(c.link.linked ? "notifications.link.linked" : "notifications.link.notLinked")}</span>{" "}
                  {c.link.linked
                    ? <button type="button" className="link" data-testid="notifications-unlink" aria-disabled={linking.has(c.id) || undefined}
                      aria-describedby={linkError?.channel === c.id ? linkErrorId : undefined} onClick={() => void unlink(c)}>{tr("notifications.link.unlink")}</button>
                    : <button type="button" className="link" data-testid="notifications-link" aria-disabled={linking.has(c.id) || undefined}
                      aria-describedby={[linkError?.channel === c.id ? linkErrorId : "", hintId(c.id)].filter(Boolean).join(" ")}
                      onClick={() => void link(c)}>{tr(linking.has(c.id) ? "notifications.link.opening" : "notifications.link.link")}</button>}
                  {c.link.linked ? null : <><br /><span className="admin-sub" id={hintId(c.id)}>{tr("notifications.link.firstHint")}</span></>}
                </p> : null}
              </li>
            ))}
          </ul>
        )}
    </>
  );
}
