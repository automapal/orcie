// #1661 slice 3 [automapal-orcie-fe-2]: Settings → External connections, the devices that run the owner's external agents
// (d1661-external-registry.md §5, GET /api/external/devices). One row per device: its name, its agent, the client version with an
// "Update available" badge, online or offline with the reason (§3.4), and when it was last seen. Each row opens to the device's
// sessions (conversation, adapter, last turn). "Show more" asks for the next page with the opaque cursor the last page gave.
// No action here: stopping a device stays on the agent's page (a new token). A device that never said hello has no version and
// shows as an unregistered client. Names come from the device and are shown as text only. A 404 means this Orcie does not serve
// the list yet.
import { useEffect, useId, useRef, useState } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import type { ExternalDeviceItem } from "./contract";
import type { ExternalDevicesPage } from "./externalDevices";
import { useT } from "./i18n";
import { tryAgainText } from "./notEncrypted";
import { ago } from "./relativeTime";

export function ExternalDevicesSection({ api, onSignedOut }: { api: Api; onSignedOut: () => void }) {
  const tr = useT();
  const uid = useId();
  const headingId = `${uid}-h`;
  const [items, setItems] = useState<readonly ExternalDeviceItem[] | undefined>(undefined);
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [loadFailed, setLoadFailed] = useState<string | undefined>(undefined);
  const [moreFailed, setMoreFailed] = useState<string | undefined>(undefined);
  const [unserved, setUnserved] = useState(false);
  const [loads, setLoads] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const live = useRef(true);
  const firstNew = useRef<string | undefined>(undefined);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const failed = (e: unknown, set: (t: string) => void) => {
    if (!live.current) return;
    if (e instanceof SignedOutError) { onSignedOut(); return; }
    if (e instanceof ApiError && e.status === 404) { setUnserved(true); return; }
    set(tryAgainText(e));
  };

  useEffect(() => {
    let current = true;
    Promise.resolve().then(() => api.externalDevices()).then((p: ExternalDevicesPage) => {
      if (!current) return;
      setItems(p.items);
      setCursor(p.nextCursor);
      setLoadFailed(undefined);
    }, (e: unknown) => { if (current) failed(e, setLoadFailed); });
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, onSignedOut, loads]);

  // After "Show more", focus goes to the first new row's toggle, so a keyboard user carries on where the list grew.
  useEffect(() => {
    const id = firstNew.current;
    if (id === undefined) return;
    firstNew.current = undefined;
    listRef.current?.querySelector<HTMLElement>(`[data-testid="external-device"][data-id="${CSS.escape(id)}"] [data-testid="external-device-toggle"]`)?.focus();
  }, [items]);

  const more = async () => {
    if (loadingMore || cursor === undefined) return;
    setLoadingMore(true);
    setMoreFailed(undefined);
    try {
      const p = await api.externalDevices(cursor);
      if (!live.current) return;
      const seen = new Set((items ?? []).map((d) => d.deviceId));
      const added = p.items.filter((d) => !seen.has(d.deviceId));
      firstNew.current = added[0]?.deviceId;
      setItems((old) => [...(old ?? []), ...added]);
      setCursor(p.nextCursor);
    } catch (e) {
      failed(e, setMoreFailed);
    } finally {
      if (live.current) setLoadingMore(false);
    }
  };

  const toggle = (id: string) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const stateText = (d: ExternalDeviceItem) => d.state === "online" ? tr("external.online")
    : d.offlineReason ? tr("external.offlineBecause", { reason: tr(`external.reason.${d.offlineReason}`) }) : tr("external.offline");

  return (
    <section data-testid="external-devices" aria-labelledby={headingId}>
      <h2 id={headingId} tabIndex={-1} data-testid="external-devices-title">{tr("external.heading")}</h2>
      <p className="admin-sub">{tr("external.lead")}</p>
      {unserved ? <p className="admin-sub" data-testid="external-devices-unserved">{tr("external.unserved")}</p>
        : loadFailed !== undefined ? <p className="error" role="alert" data-testid="external-devices-load-error">{loadFailed} <button type="button" data-testid="external-devices-retry" onClick={() => { setLoadFailed(undefined); setLoads((n) => n + 1); }}>{tr("external.retry")}</button></p>
        : items === undefined ? <p role="status" data-testid="external-devices-loading">{tr("common.loading")}</p>
        : items.length === 0 ? <p className="admin-sub" data-testid="external-devices-empty">{tr("external.empty")}</p>
        : <>
          <ul className="provider-list external-list" aria-labelledby={headingId} data-testid="external-devices-list" ref={listRef}>
            {items.map((d) => {
              const name = d.name || tr("external.unnamed");
              const expanded = open.has(d.deviceId);
              const sessionsId = `${uid}-s-${d.deviceId}`;
              return (
                <li key={d.deviceId} className="provider-row external-row" data-testid="external-device" data-id={d.deviceId} data-state={d.state}>
                  <p>
                    <strong data-testid="external-device-name">{name}</strong>
                    {d.updateAvailable && d.clientVersion ? <> <span className="badge" data-testid="external-device-update">{tr("external.update")}</span></> : null}
                  </p>
                  <p className="admin-sub" data-testid="external-device-agent">{tr("external.agent", { agent: d.agentName })}</p>
                  <p className="admin-sub" data-testid="external-device-version">{d.clientVersion ? tr("external.version", { version: d.clientVersion }) : tr("external.unregistered")}</p>
                  <p className="admin-sub">
                    <span data-testid="external-device-state">{stateText(d)}</span>{" · "}
                    <span data-testid="external-device-seen">{tr("external.lastSeen", { when: ago(d.lastSeenAt) })}</span>
                  </p>
                  <button type="button" className="link external-toggle" data-testid="external-device-toggle" aria-expanded={expanded} aria-controls={sessionsId}
                    onClick={() => toggle(d.deviceId)}>{tr("external.sessions", { count: d.sessions.length })}</button>
                  <div id={sessionsId} hidden={!expanded}>
                    {!expanded ? null : d.sessions.length === 0
                      ? <p className="admin-sub" data-testid="external-device-sessions-none">{tr("external.sessions.none")}</p>
                      : <ul className="external-sessions" aria-label={tr("external.sessions.label", { device: name })} data-testid="external-device-sessions">
                        {d.sessions.map((s) => (
                          <li key={s.conversationId} data-testid="external-session" data-id={s.conversationId}>
                            <span data-testid="external-session-title">{s.conversationId === "" ? tr("external.allConversations") : s.conversationTitle || tr("external.untitled")}</span>
                            <span className="admin-sub">{" · "}{tr("external.session.adapter", { adapter: s.adapter })}{" · "}{s.lastClaimAt ? tr("external.session.lastTurn", { when: ago(s.lastClaimAt) }) : tr("external.session.noTurn")}</span>
                          </li>
                        ))}
                      </ul>}
                  </div>
                </li>
              );
            })}
          </ul>
          {moreFailed !== undefined ? <p className="error" role="alert" data-testid="external-devices-more-error">{moreFailed}</p> : null}
          {cursor !== undefined ? <p><button type="button" data-testid="external-devices-more" aria-disabled={loadingMore} onClick={() => void more()}>{loadingMore ? tr("common.loading") : tr("external.more")}</button></p> : null}
        </>}
    </section>
  );
}
