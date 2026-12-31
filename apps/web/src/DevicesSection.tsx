// #1660 slice 3 [automapal-orcie-fe-2]: Settings → Security, the devices signed in as this person (d1660-sessions.md §4,
// GET /api/me/sessions). Each row says the browser, how and when it signed in, when it was last active, and the IP or network;
// this device is marked. An IPv6 address is shown as its /64 only; a network code the server sends ("local", "lan", "tailnet",
// "vpn") gets its own words and any other code is left out. Nothing here looks an address up anywhere. A built-in sign-in source
// (sourceLabel null, PR 1711) is worded here; a plugin's comes with its label, shown as plain text; any other code says nothing.
// Sign out is a two-step confirm (InlineConfirm) that sends one DELETE /api/me/sessions/:id for that row; the row goes and the
// others stay. Signing out this device asks in its own words and then takes the page to sign-in. A 404 means the session was
// already gone, so the row goes too; any other failure keeps the row and says so.
import { useEffect, useId, useRef, useState } from "react";
import { ApiError, SignedOutError, type Api, type MySession } from "./api";
import { InlineConfirm } from "./InlineConfirm";
import { useFocusAfter } from "./focusAfter";
import { useT, type TKey } from "./i18n";
import { tryAgainText } from "./notEncrypted";
import { ago } from "./relativeTime";

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** The address as shown: IPv4 as is, IPv6 as its /64 (`a:b:c:d::/64`); anything that is not an address gives undefined. */
export function shownAddress(ip: string | undefined): string | undefined {
  if (!ip) return undefined;
  const mapped = /^::ffff:(.+)$/i.exec(ip)?.[1];
  if (mapped && IPV4.test(mapped)) return shownAddress(mapped);
  const v4 = IPV4.exec(ip);
  if (v4) return v4.slice(1).every((n) => Number(n) <= 255) ? ip : undefined;
  const addr = ip.replace(/\/\d{1,3}$/, "");
  if (!addr.includes(":") || !/^[0-9a-f:]+$/i.test(addr) || addr.split("::").length > 2) return undefined;
  const [head = "", tail] = addr.split("::");
  const part = (s: string) => (s === "" ? [] : s.split(":"));
  const h = part(head), tl = tail === undefined ? [] : part(tail);
  if (tail === undefined ? h.length !== 8 : h.length + tl.length > 7) return undefined;
  const all = [...h, ...Array<string>(8 - h.length - tl.length).fill("0"), ...tl];
  if (all.some((x) => x.length < 1 || x.length > 4)) return undefined;
  return `${all.slice(0, 4).map((x) => parseInt(x, 16).toString(16)).join(":")}::/64`;
}

const NETWORK_KEY: Readonly<Record<string, TKey>> = {
  local: "devices.network.local", lan: "devices.network.lan", tailnet: "devices.network.tailnet", vpn: "devices.network.tailnet",
};

const SOURCE_KEY: Readonly<Record<string, TKey>> = {
  password: "devices.source.password", google: "devices.source.google", automapal: "devices.source.automapal", lan: "devices.source.lan", legacy: "devices.source.legacy",
};

export function DevicesSection({ api, onSignedOut }: { api: Api; onSignedOut: () => void }) {
  const tr = useT();
  const uid = useId();
  const headingId = `${uid}-h`;
  const [rows, setRows] = useState<MySession[] | undefined>(undefined);
  const [loadFailed, setLoadFailed] = useState<string | undefined>(undefined);
  const [unserved, setUnserved] = useState(false);
  const [loads, setLoads] = useState(0);
  const [asking, setAsking] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const going = useRef(false);
  const focusAfter = useFocusAfter();
  const signOutButton = (id: string) => ({ testid: "device-signout", rowTestid: "device", row: id, rowAttr: "id" });

  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => api.mySessions()).then((r) => { if (live) { setRows(r); setLoadFailed(undefined); } }, (e: unknown) => {
      if (!live) return;
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      if (e instanceof ApiError && e.status === 404) { setUnserved(true); return; }
      setLoadFailed(tryAgainText(e));
    });
    return () => { live = false; };
  }, [api, onSignedOut, loads]);

  const nameOf = (s: MySession) => s.device ?? tr("devices.unknown");
  const drop = (s: MySession, key: "devices.signout.done" | "devices.signout.gone") => {
    setRows((r) => r?.filter((x) => x.id !== s.id));
    setAsking(undefined);
    setNote({ ok: true, text: tr(key, { device: nameOf(s) }) });
    focusAfter({ testid: "devices-title" });
  };
  const signOut = async (s: MySession) => {
    if (going.current) return;
    going.current = true;
    setBusy(s.id);
    setNote(undefined);
    try {
      await api.signOutDevice(s.id);
      if (s.current) { onSignedOut(); return; }
      drop(s, "devices.signout.done");
    } catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      if (e instanceof ApiError && e.status === 404) {
        if (s.current) { onSignedOut(); return; }
        drop(s, "devices.signout.gone");
        return;
      }
      setAsking(undefined);
      setNote({ ok: false, text: tryAgainText(e) });
      focusAfter(signOutButton(s.id));
    } finally {
      going.current = false;
      setBusy(undefined);
    }
  };

  return (
    <section data-testid="devices" aria-labelledby={headingId}>
      <h2 id={headingId} tabIndex={-1} data-testid="devices-title">{tr("devices.heading")}</h2>
      <p className="admin-sub">{tr("devices.lead")}</p>
      {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} data-testid={note.ok ? "devices-note" : "devices-error"}>{note.text}</p> : null}
      {unserved ? <p className="admin-sub" data-testid="devices-unserved">{tr("devices.unserved")}</p>
        : loadFailed !== undefined ? <p className="error" role="alert" data-testid="devices-load-error">{loadFailed} <button type="button" data-testid="devices-retry" onClick={() => { setLoadFailed(undefined); setLoads((n) => n + 1); }}>{tr("devices.retry")}</button></p>
        : rows === undefined ? <p role="status" data-testid="devices-loading">{tr("common.loading")}</p>
        : <ul className="provider-list" aria-labelledby={headingId} data-testid="devices-list">
          {rows.map((s) => {
            const addr = shownAddress(s.ip);
            const netKey = s.network ? NETWORK_KEY[s.network] : undefined;
            const where = [addr, netKey ? tr(netKey) : undefined].filter(Boolean).join(" · ");
            const sourceKey = s.source ? SOURCE_KEY[s.source] : undefined;
            const how = s.sourceLabel ?? (sourceKey ? tr(sourceKey) : undefined);
            const off = busy === s.id;
            return (
              <li key={s.id} className="provider-row" data-testid="device" data-id={s.id} data-current={s.current ? "true" : "false"}>
                <p className="device-head">
                  <strong data-testid="device-name">{nameOf(s)}</strong>
                  {s.current ? <> <span className="badge" data-testid="device-current">{tr("devices.current")}</span></> : null}
                </p>
                <p className="admin-sub" data-testid="device-source">{how ? tr("devices.signedInWith", { how, when: ago(s.createdAt) }) : tr("devices.signedIn", { when: ago(s.createdAt) })}</p>
                <p className="admin-sub" data-testid="device-active">{s.current ? tr("devices.activeNow") : tr("devices.lastActive", { when: ago(s.lastUsedAt) })}</p>
                <p className="admin-sub" data-testid="device-ip">{where ? tr("devices.from", { where }) : tr("devices.fromUnknown")}</p>
                <div className="admin-actions">
                  {asking === s.id
                    ? <InlineConfirm ask={s.current ? tr("devices.signout.askSelf") : tr("devices.signout.ask", { device: nameOf(s) })} cancelTestid="device-signout-cancel" busy={off}
                        onCancel={() => { setAsking(undefined); focusAfter(signOutButton(s.id)); }}>
                        <button type="button" className="danger" data-testid="device-signout-confirm" aria-disabled={off} onClick={() => void signOut(s)}>{tr(s.current ? "devices.signout.confirmSelf" : "devices.signout.confirm")}</button>
                      </InlineConfirm>
                    : <button type="button" data-testid="device-signout" aria-disabled={busy !== undefined} onClick={() => { if (busy === undefined) { setNote(undefined); setAsking(s.id); } }}>{tr("devices.signout")}</button>}
                </div>
              </li>
            );
          })}
        </ul>}
    </section>
  );
}
