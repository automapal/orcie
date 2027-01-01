import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ApiError, SignedOutError, type Api, type PluginPackage, type PluginRow, type PluginState, type PluginsView } from "./api";
import { useFocusAfter } from "./focusAfter";
import { useT } from "./i18n";
import { lanPowerText } from "./notEncrypted";
import { PluginManage, type PluginNote } from "./PluginManage";
import { PluginActivity } from "./PluginActivity";
import type { ConversationView } from "./contract";
import { messagesEntriesOf } from "./pluginAgentPorts";

/** How often the list is read again while it is on screen and the tab is visible (plugins-settings-ui.md §2 "Live updates"). */
export const PLUGINS_POLL_MS = 5000;
/** The refusals that mean this session has no two-step sign-in (the server's `needs_2fa`, and the codes other owner routes use). */
const NEEDS_2FA = new Set(["needs_2fa", "2fa_setup_required", "not_enrolled", "2fa_required"]);
/** The states in which the plugin is on, so its switch is checked. A `held` row's installed version keeps running. */
const ON: ReadonlySet<PluginState> = new Set<PluginState>(["starting", "running", "restarting", "held"]);

/**
 * #1440 step 3 slice 1 [automapal-orcie-fe-3]: Settings → Plugins, the "Installed plugins" block (docs/design/plugins-settings-ui.md
 * §1, §2, §9). It lists every installed plugin with its badge and state, and a switch that turns it on or off. It has its own load
 * and error states, so the list of plugins added by address above it works when this one fails, and the other way round.
 * Without two-step sign-in the list is read-only, except that a running plugin can still be turned off: that is the kill switch.
 * Slice 3 [automapal-orcie-fe-3] adds each row's Settings (secrets), Update and Remove (PluginManage.tsx). Install and approve
 * come in slice 2.
 */
export function PluginsInstalledSection({ api, onSignedOut, onSetUpTwoFactor, twoFactor, onReview, reloadKey, storeUpdate, onHeldCount }: {
  api: Api; onSignedOut: () => void;
  /** Opens two-step set-up. Left out where the page already offers it, so there is one Set up button. */
  onSetUpTwoFactor?: (() => void) | undefined;
  /** The session's two-step state when known: false shows the block read-only from the start. */
  twoFactor?: boolean | undefined;
  /** #1440 [automapal-orcie-fe-4]: an unapproved row's Review, with its `pendingId` (§2, §11 item 8). No Review without it. */
  onReview?: ((pendingId: string) => void) | undefined;
  /** Grows when the install card changed what the server holds (an upload expired, was dropped or approved): read the list again. */
  reloadKey?: number | undefined;
  /** #1538 step 4 [automapal-orcie-frontend]: Browse → Update's package; its row opens the update card with it. */
  storeUpdate?: { pkg: PluginPackage; seq: number } | undefined;
  /** #1538 §9 choice 8 [automapal-orcie-frontend]: told how many shown rows have a held update (kept holds included), for the tab. */
  onHeldCount?: ((n: number) => void) | undefined;
}) {
  const tr = useT();
  const [view, setView] = useState<PluginsView | undefined>(undefined);
  const [status, setStatus] = useState<"ok" | "error" | "unserved">("ok");
  const [needs2fa, setNeeds2fa] = useState(twoFactor === false);
  useEffect(() => { if (twoFactor === false) setNeeds2fa(true); }, [twoFactor]);
  /** What the last call said, in `plugins-note`: tied (by `id`) to the control it is about, an alert when it failed. */
  const [note, setNote] = useState<PluginNote | undefined>(undefined);
  const noteFor = (key: string) => (note?.id === key ? noteId : undefined);
  /** After a Remove the row is gone: focus goes to the heading. */
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [toHeading, setToHeading] = useState(0);
  useEffect(() => { if (toHeading) headingRef.current?.focus(); }, [toHeading]);
  /** Confirmed updates not yet seen running or rolled back, by plugin id (§5 "Rolled back"). */
  const updating = useRef(new Map<string, { id: string; name: string; from: string; to: string }>());
  /** A held update kept on this page (Not now) until the server's list says so itself. */
  const holds = useRef(new Map<string, { version: string; held: NonNullable<PluginRow["held"]>; pendingId: string }>());
  /** The row whose "Turn off" confirm is open. */
  const [confirm, setConfirm] = useState<string | undefined>(undefined);
  const [live, setLive] = useState("");
  // #1592 [automapal-orcie-frontend]: an update that finishes while the page polls says so on its row too, not only in the
  // sr-only live region (the guides say you see it). No role: the live region already announces it.
  const [doneOn, setDoneOn] = useState<ReadonlyMap<string, string>>(new Map());
  const clearDone = (id: string) => setDoneOn((m) => { if (!m.has(id)) return m; const n = new Map(m); n.delete(id); return n; });
  /** #858: a switch in flight keeps focus (aria-disabled), and this ref drops a second press before the render shows it. */
  const busyRef = useRef(new Set<string>());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  /** Marks `id` (a plugin id, or a key like `${id}/secret/NAME`) busy; false when it already was, so the second press is dropped. */
  const markBusy = (id: string, on: boolean): boolean => {
    if (on && busyRef.current.has(id)) return false;
    if (on) busyRef.current.add(id); else busyRef.current.delete(id);
    setBusy(new Set(busyRef.current));
    return true;
  };
  const focusAfter = useFocusAfter();
  /** The row whose confirm was just opened: its Cancel takes focus once, as it mounts. */
  const openedFor = useRef<string | undefined>(undefined);
  const focusCancel = (id: string) => (el: HTMLButtonElement | null) => { if (el && openedFor.current === id) { openedFor.current = undefined; el.focus(); } };
  const toSwitch = (id: string) => focusAfter({ row: id, rowTestid: "plugins-row", rowAttr: "plugin", testid: "plugins-switch" });
  const idBase = useId();
  const headingId = `${idBase}-heading`, noteId = `${idBase}-note`, needs2faId = `${idBase}-needs2fa`, dockerId = `${idBase}-docker`;

  const signedOut = (e: unknown): boolean => {
    if (e instanceof SignedOutError || (e instanceof ApiError && e.status === 401)) { onSignedOut(); return true; }
    return false;
  };

  /** The last view read, for telling what changed since (the live region says only some changes). */
  const last = useRef<PluginsView | undefined>(undefined);
  // useT() and a caller's inline onSignedOut are new each render: read through refs, so `load` (and the poll) is made once per Api.
  const trRef = useRef(tr); trRef.current = tr;
  const signedOutRef = useRef(onSignedOut); signedOutRef.current = onSignedOut;
  /** A confirmed update the row now settles: done when the new version runs, rolled back when the old one is back (§5). */
  const settled = (p: PluginRow): PluginNote | undefined => {
    const u = updating.current.get(p.id);
    if (!u) return undefined;
    const tr = trRef.current;
    if (p.version === u.to && p.state !== "starting" && p.state !== "failing" && p.state !== "restarting") {
      updating.current.delete(p.id);
      return { text: tr("plugins.update.done", { name: u.name, version: u.to }), alert: false };
    }
    if (p.version === u.from && p.state !== "starting") {
      updating.current.delete(p.id);
      const n = { text: tr("plugins.update.rolledBack", { name: u.name, version: u.to }), alert: true };
      setNote(n);
      return undefined;
    }
    return undefined;
  };
  const settledRef = useRef(settled); settledRef.current = settled;
  const load = useCallback(async () => {
    const tr = trRef.current;
    let next: PluginsView;
    try { next = await api.plugins(); } catch (e) {
      if (e instanceof SignedOutError || (e instanceof ApiError && e.status === 401)) { signedOutRef.current(); return; }
      if (e instanceof ApiError && e.status === 404) { setStatus("unserved"); return; }
      // A poll that fails keeps the list it has; only a first read that fails says so.
      if (last.current === undefined) setStatus("error");
      return;
    }
    // A held update kept on this page stays on its row while the same version is installed and the server says nothing of it.
    next = { ...next, plugins: next.plugins.map((p) => {
      const h = holds.current.get(p.id);
      if (!h) return p;
      if (p.held || p.version !== h.version) { holds.current.delete(p.id); return p; }
      return { ...p, held: h.held, pendingId: h.pendingId };
    }) };
    const before = last.current;
    last.current = next;
    setStatus("ok");
    // A row whose switch call is in flight keeps the state the switch moved it to until that call answers.
    setView((shown) => ({ docker: next.docker, plugins: next.plugins.map((p) => busyRef.current.has(p.id) ? shown?.plugins.find((s) => s.id === p.id) ?? p : p) }));
    const said: string[] = [];
    if (!before) { for (const p of next.plugins) settledRef.current(p); return; }
    if (before.docker && !next.docker) said.push(tr("plugins.needDocker"));
    for (const p of next.plugins) {
      const was = before.plugins.find((b) => b.id === p.id)?.state;
      if (was === undefined || was === p.state || busyRef.current.has(p.id)) continue;
      if (p.state === "failing") said.push(tr("plugins.live.failing", { name: p.name }));
      else if (p.state === "running" && was === "starting") said.push(tr("plugins.live.running", { name: p.name }));
    }
    const done = new Map<string, string>();
    for (const p of next.plugins) { const s = settledRef.current(p); if (s) { said.push(s.text); done.set(p.id, s.text); } }
    if (done.size) setDoneOn((m) => new Map([...m, ...done]));
    if (said.length) setLive(said.join(" "));
  }, [api]);

  useEffect(() => {
    let stopped = false;
    void load();
    const timer = setInterval(() => { if (!stopped && document.visibilityState === "visible") void load(); }, PLUGINS_POLL_MS);
    return () => { stopped = true; clearInterval(timer); };
  }, [load]);
  useEffect(() => { if (reloadKey) void load(); }, [reloadKey, load]);
  // #1601 §3.1 [automapal-orcie-frontend]: the conversations, read once some row has a granted messages entry, so its Settings can
  // name the room it posts in and offer the rooms it can change to. Read again when the block is told the list changed.
  // #1662 [automapal-orcie-fe-3]: a granted channels entry needs them too, to name each binding's room and offer rooms to bind.
  const wantsRooms = view?.plugins.some((p) => messagesEntriesOf(p.grants.ports.messages, p.grants.people).length > 0
    || (p.grants.ports.channels ?? []).length > 0) ?? false;
  const [conversations, setConversations] = useState<readonly ConversationView[] | undefined>(undefined);
  useEffect(() => {
    if (!wantsRooms) return;
    let live = true;
    api.conversations().then((cs) => { if (live) setConversations(cs); }, (e: unknown) => { if (live && e instanceof SignedOutError) onSignedOut(); });
    return () => { live = false; };
  }, [api, wantsRooms, reloadKey]);

  const put = (row: PluginRow) => {
    setView((v) => v && { ...v, plugins: v.plugins.map((p) => (p.id === row.id ? row : p)) });
    if (last.current) last.current = { ...last.current, plugins: last.current.plugins.map((p) => (p.id === row.id ? row : p)) };
  };

  /** Turns the plugin on or off: the row moves at once and moves back, with an alert, if the call fails. */
  const run = async (row: PluginRow, on: boolean) => {
    if (busyRef.current.has(row.id)) return;
    markBusy(row.id, true);
    setNote(undefined);
    clearDone(row.id);
    put({ ...row, state: on ? "starting" : "off" });
    try {
      const next = on ? await api.enablePlugin(row.id) : await api.disablePlugin(row.id);
      put(next ?? { ...row, state: on ? "starting" : "off" });
    } catch (e) {
      put(row);
      if (signedOut(e)) { markBusy(row.id, false); return; }
      if (on && e instanceof ApiError && e.code !== undefined && NEEDS_2FA.has(e.code)) setNeeds2fa(true);
      // #671 Q104 [automapal-orcie-frontend]: an owner-power refusal over the home network says why and where, not "Try again".
      setNote({ id: row.id, text: lanPowerText(e) ?? tr(on ? "plugins.switch.failedOn" : "plugins.switch.failedOff", { name: row.name }), alert: true });
    }
    markBusy(row.id, false);
  };

  const onSwitch = (row: PluginRow, blocked: boolean) => {
    if (blocked || busyRef.current.has(row.id)) return;
    if (!ON.has(row.state)) { void run(row, true); return; }
    if (row.signInOnly > 0) {
      if (confirm === row.id) return;
      // The switch stays on the page and enabled, so focusAfter would rightly leave focus on it: Cancel takes focus as it mounts.
      openedFor.current = row.id;
      setConfirm(row.id);
      return;
    }
    void run(row, false);
  };
  const closeConfirm = (id: string) => { setConfirm(undefined); toSwitch(id); };
  const turnOff = (row: PluginRow) => {
    if (busyRef.current.has(row.id)) return;
    setConfirm(undefined); toSwitch(row.id);
    void run(row, false);
  };
  const restart = (row: PluginRow) => {
    if (needs2fa || busyRef.current.has(row.id)) return;
    // Start again goes once the row is starting: focus goes on to the row's switch.
    toSwitch(row.id);
    void run(row, true);
  };
  // An Escape a control inside already handled isn't acted on twice, and this one closes only the confirm.
  const onEscape = (close: () => void) => (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); close(); } };

  const onRow = (row: PluginRow) => {
    if (row.held && row.pendingId) holds.current.set(row.id, { version: row.version, held: row.held, pendingId: row.pendingId });
    else holds.current.delete(row.id);
    put(row);
  };
  const onUpdating = (u: { id: string; name: string; from: string; to: string }, answer: PluginRow | undefined) => {
    holds.current.delete(u.id);
    updating.current.set(u.id, u);
    clearDone(u.id);
    const shownRow = view?.plugins.find((p) => p.id === u.id);
    const row = answer ?? (shownRow && { ...shownRow, state: "restarting" as const });
    if (!row) { void load(); return; }
    const { held: _h, pendingId: _p, ...rest } = row;
    const clean: PluginRow = answer ? row : rest;
    put(clean);
    const s = settled(clean);
    if (s) setNote(s);
  };
  const onRemoved = (row: PluginRow, already: boolean) => {
    holds.current.delete(row.id); updating.current.delete(row.id); clearDone(row.id);
    setConfirm((c) => (c === row.id ? undefined : c));
    if (already) void load();
    else {
      setView((v) => v && { ...v, plugins: v.plugins.filter((p) => p.id !== row.id) });
      if (last.current) last.current = { ...last.current, plugins: last.current.plugins.filter((p) => p.id !== row.id) };
    }
    setNote({ text: tr(already ? "plugins.removed.already" : "plugins.removed", { name: row.name }), alert: false });
    setToHeading((n) => n + 1);
  };

  const stateText = (p: PluginRow): string => {
    const own = (s: PluginState): string => {
      if (s === "restarting") return tr("plugins.state.restarting", { n: p.restartTry ?? 1 });
      if (s === "failing" && p.exitCode !== undefined) return `${tr("plugins.state.failing")} · ${tr("plugins.state.failingCode", { code: p.exitCode })}`;
      return tr(`plugins.state.${s}`);
    };
    // A held update: the installed version's own state comes after a "·" when the server sends it.
    if (p.held && p.state !== "held") return `${tr("plugins.state.held")} · ${own(p.state)}`;
    return own(p.state);
  };
  const stateClass = (s: PluginState) => (s === "running" ? "provider-state on" : s === "failing" || s === "needsDocker" ? "provider-state warn" : "provider-state todo");

  const heading = <><h3 id={headingId} ref={headingRef} tabIndex={-1}>{tr("plugins.heading")}</h3><p className="admin-sub">{tr("plugins.lead")}</p></>;
  const shown = view?.plugins;
  const heldCount = shown?.filter((p) => p.held).length ?? 0;
  const onHeldCountRef = useRef(onHeldCount); onHeldCountRef.current = onHeldCount;
  useEffect(() => { onHeldCountRef.current?.(heldCount); }, [heldCount]);
  return (
    <section className="plugins-installed" aria-labelledby={headingId} data-testid="plugins-installed">
      {heading}
      {status === "unserved" ? <p className="admin-sub" data-testid="plugins-unserved">{tr("plugins.unserved")}</p>
        : status === "error" ? <p className="error" role="alert" data-testid="plugins-error">{tr("plugins.loadFailed")}</p>
        : <>
          {needs2fa ? <>
            <p className="admin-sub" role="note" id={needs2faId} data-testid="plugins-needs2fa">{tr("plugins.needs2fa")}</p>
            {onSetUpTwoFactor ? <button type="button" data-testid="plugins-setup-2fa" onClick={onSetUpTwoFactor}>{tr("settings.export.setUp2fa")}</button> : null}
          </> : null}
          {view && !view.docker ? <p className="admin-sub" role="note" id={dockerId} data-testid="plugins-needs-docker">{tr("plugins.needDocker")}</p> : null}
          {note ? <p className={note.alert ? "error" : "admin-sub"} role={note.alert ? "alert" : "status"} id={noteId} data-testid="plugins-note">{note.text}</p> : null}
          {shown === undefined ? <p role="status" data-testid="plugins-loading">{tr("common.loading")}</p>
            : shown.length === 0 ? <p className="admin-sub" data-testid="plugins-none">{tr("plugins.none")}</p>
            : <ul className="provider-list plugins-list" aria-labelledby={headingId}>
              {shown.map((p, i) => {
                const rowId = `${idBase}-plugin-${i}`;
                const on = ON.has(p.state);
                const isBusy = busy.has(p.id);
                // Why the switch can't be used now: no Docker, not yet approved, or (to turn it on) no two-step.
                const reason = p.state === "needsDocker" || p.state === "unapproved" ? `${rowId}-state` : !on && needs2fa ? needs2faId : undefined;
                const describedBy = [reason, noteFor(p.id)].filter(Boolean).join(" ") || undefined;
                const hint = p.badge === "verified" ? undefined : tr(`plugins.badge.${p.badge}.hint`);
                return (
                  <li key={p.id} className="provider-row plugins-row" data-testid="plugins-row" data-plugin={p.id}>
                    <p className="plugins-name">
                      <strong id={`${rowId}-name`}>{p.name}</strong>{" "}
                      <span className="admin-sub"><code>{p.id}</code> <code>{p.version}</code></span>{" "}
                      <span className={`plugins-badge ${p.badge}`} data-testid="plugins-badge" data-badge={p.badge} title={hint} aria-describedby={hint ? `${rowId}-badge` : undefined}>{tr(`plugins.badge.${p.badge}`)}</span>
                      {hint ? <span className="sr-only" id={`${rowId}-badge`}>{hint}</span> : null}
                    </p>
                    <p className="plugins-state-line"><span className={stateClass(p.state)} id={`${rowId}-state`} data-testid="plugins-state" data-state={p.state}>{stateText(p)}</span></p>
                    {doneOn.has(p.id) ? <p className="admin-sub" data-testid="plugins-update-done">{doneOn.get(p.id)}</p> : null}
                    <label className="sudo-label">
                      <span className="sudo-text">{tr("plugins.switch", { name: p.name })}</span>
                      <input type="checkbox" role="switch" className="switch" data-testid="plugins-switch" checked={on}
                        aria-disabled={isBusy || reason !== undefined || undefined} aria-describedby={describedBy}
                        onChange={() => onSwitch(p, reason !== undefined)} />
                    </label>
                    {confirm === p.id ? (
                      <div className="confirm-card" role="note" data-testid="plugins-disable-confirm" onKeyDown={onEscape(() => closeConfirm(p.id))}>
                        <p>{tr("plugins.disable.warnSignIn", { count: p.signInOnly, name: p.name })}</p>
                        <div className="row">
                          <button type="button" data-testid="plugins-disable-no" aria-describedby={`${rowId}-name`} ref={focusCancel(p.id)} onClick={() => closeConfirm(p.id)}>{tr("common.cancel")}</button>
                          <button type="button" className="danger" data-testid="plugins-disable-yes" aria-describedby={`${rowId}-name`} onClick={() => turnOff(p)}>{tr("plugins.disable.confirm")}</button>
                        </div>
                      </div>
                    ) : null}
                    <PluginManage api={api} row={p} rowId={rowId} needs2fa={needs2fa} needs2faId={needs2faId} noteFor={noteFor} onNote={setNote}
                      onRow={onRow} onUpdating={onUpdating} onRemoved={onRemoved} signedOut={signedOut} onNeeds2fa={() => setNeeds2fa(true)}
                      markBusy={markBusy} isBusy={(k) => busy.has(k)} conversations={conversations}
                      loadThreads={(roomId) => api.messages(roomId, { topOnly: true, limit: 20 })} storeUpdate={storeUpdate?.pkg.id === p.id ? storeUpdate : undefined}
                      lead={<>
                        {p.state === "failing" ? (
                          <button type="button" data-testid="plugins-restart" aria-disabled={isBusy || needs2fa || undefined}
                            aria-describedby={[`${rowId}-name`, needs2fa ? needs2faId : undefined].filter(Boolean).join(" ")} onClick={() => restart(p)}>{tr("plugins.restart")}</button>
                        ) : null}
                        {p.state === "unapproved" && p.pendingId && onReview ? (
                          <button type="button" data-testid="plugins-review" aria-describedby={`${rowId}-name`}
                            onClick={() => onReview(p.pendingId!)}>{tr("plugins.review")}</button>
                        ) : null}
                      </>}
                      tail={<PluginActivity api={api} pluginId={p.id} nameId={`${rowId}-name`} />} />
                  </li>
                );
              })}
            </ul>}
        </>}
      <span role="status" className="sr-only" data-testid="plugins-busy">{busy.size ? tr("common.confirm.busy") : ""}</span>
      <span role="status" aria-live="polite" className="sr-only" data-testid="plugins-live">{live}</span>
    </section>
  );
}
