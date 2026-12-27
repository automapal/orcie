// The agent menu (web-ui-parity U4): Restart and Lay off, owner only, from the agent's DM header and the org chart.
// Lay off needs the agent's exact name typed (the server checks it again) and can pack the agent's files first.
// Adapted under D38 from the earlier Orcie Manage menu and its lay-off dialog: plain JSX and CSS classes only.
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FocusEvent as ReactFocusEvent, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { HeaderNoteContext } from "./headerNote";
import { ApiError } from "./api";
import type { ResourceHostView } from "./contract";
import { ResourcesDialog, type AgentSize, type ResourcesLoad, type SizeChange } from "./ResourcesDialog";
import { LimitsDialog } from "./LimitsDialog";
import type { AgentLimitsView, AutonomyLevel } from "./contract";
import { DenyDialog, LinkPanel, TokenPanel, externalErrorText, type DenyChoice } from "./ExternalAgent";
import { NO_SHARED_TEXT, useNoSharedRooms } from "./NoSharedRooms";
import { forbiddenText } from "./notEncrypted";
import { t, useT } from "./i18n";
import { rich } from "./i18n/rich";
import { Icon } from "./Icons";
import { trapTab, useReturnFocus, type ReturnFocusTo } from "./modalFocus";
import { focusedTestid, useFocusAfter } from "./focusAfter";

export interface MenuAgent { readonly id: string; readonly name: string; readonly role?: string; readonly autonomy?: AutonomyLevel | undefined; readonly size?: AgentSize | undefined; readonly kind?: "container" | "external" | "host" | "connected" | undefined; readonly providerId?: string | undefined; readonly providerAccountId?: string | undefined;
  /** D100: set while a move to another provider runs. */
  readonly providerSwitch?: { readonly providerId: string; readonly stage: "waiting" | "restarting" } | undefined;
  /** Its web browser is on (D100: lost on a provider other than Claude). */
  readonly browser?: boolean | undefined;
  /** D119: set to "Don't add to shared rooms". */
  readonly noSharedRooms?: boolean | undefined }

export interface AgentMenuActions {
  readonly onProfile?: (() => void) | undefined;
  /** Opens this agent's reminders and promises (U7). */
  readonly onReminders?: ((agentId: string) => void) | undefined;
  /** Sets the agent's autonomy (U8). Autonomous asks for confirmation first (#576). */
  readonly onAutonomy?: ((agentId: string, level: AutonomyLevel) => Promise<void>) | undefined;
  /** Changes the agent's CPU and memory (D33); with the machine's bounds for the dialog. */
  readonly onResources?: ((agentId: string, change: SizeChange) => Promise<{ warning?: string }>) | undefined;
  /** P0: the bounds, and the models of this agent's own provider only. */
  readonly loadResources?: ((providerId: string | undefined) => Promise<ResourcesLoad>) | undefined;
  /** Pause and daily limits (spec 06.2). */
  readonly limits?: {
    load: (agentId: string) => Promise<AgentLimitsView>;
    save: (agentId: string, l: { dailyTokens?: number | null; dailyActions?: number | null }) => Promise<AgentLimitsView>;
    pause: (agentId: string, on: boolean) => Promise<AgentLimitsView>;
  } | undefined;
  /** X (spec 07.5): token actions for an external agent. */
  readonly external?: {
    rotate: (agentId: string) => Promise<string>;
    revoke: (agentId: string) => Promise<void>;
    endpoint: () => Promise<string | null>;
    loadDeny: (agentId: string) => Promise<readonly string[]>;
    saveDeny: (agentId: string, ids: readonly string[]) => Promise<readonly string[]>;
    /** Agents it could be kept from: every other agent, HR included (commander: HR sits in rooms like any agent). */
    others: (agentId: string) => readonly DenyChoice[];
    /** BYO: a pairing code for `orcie link`, and whether it was used. */
    issueLink?: (agentId: string) => Promise<{ code: string; expiresAt: string }>;
    linkStatus?: (agentId: string) => Promise<{ pending: boolean; expiresAt?: string; linked: boolean; lastSeenAt?: string }>;
  } | undefined;
  /** D119: `on` false switches "Don't add to shared rooms" on; `leave` once the owner confirmed the list (ApiError agent_in_shared_rooms). */
  readonly onSharedRooms?: ((agentId: string, on: boolean, leave: boolean) => Promise<void>) | undefined;
  /** Opens Settings → AI providers (the Resources dialog's "Sign in first"). */
  readonly onOpenProviders?: (() => void) | undefined;
  readonly onRestart: (agentId: string) => Promise<void>;
  readonly onLayoff: (agentId: string, confirm: string, archive: boolean) => Promise<{ archive?: string }>;
}

/** Text for a refused action, written here; the server's words are never shown. */
export function agentActionErrorText(e: unknown, what: "restart" | "layoff"): string {
  if (e instanceof ApiError) {
    if (e.code === "confirm_mismatch") return t("agent.err.mismatch");
    if (e.code === "hr") return t("agent.err.hr");
    if (e.status === 404) return t("agent.err.notFound");
    if (e.status === 403 || e.status === 401) return forbiddenText(e);
    if (e.status === 503) return t("agent.err.container");
    if (e.status === 500 && what === "layoff") return t("agent.err.archive");
  }
  return what === "restart" ? t("agent.err.restart") : t("agent.err.layoff");
}

export function LayoffDialog({ agent, onLayoff, onClose, onDone, returnFocusTo }: {
  agent: MenuAgent; onLayoff: AgentMenuActions["onLayoff"]; onClose: () => void; onDone: (archive: string | undefined) => void;
  /** Put focus here when it closes and the control that opened it is gone (the agent menu's item). */
  returnFocusTo?: ReturnFocusTo | undefined;
}) {
  const tr = useT();
  useReturnFocus({ fallback: () => returnFocusTo?.current });
  const [typed, setTyped] = useState("");
  const external = agent.kind === "external" || agent.kind === "connected"; // #229: a connected agent has no container either
  // D114: a host agent has no container, so there are no files of its own to archive; its folder is the owner's and stays.
  const host = agent.kind === "host";
  const [archive, setArchive] = useState(!external && !host);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const input = useRef<HTMLInputElement>(null);
  // #295 [automapal-orcie-fe-3]: Lay off is disabled while it runs, so after a refusal focus goes back to it.
  const focusAfter = useFocusAfter();
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [busy, onClose]);
  const matches = typed === agent.name;
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!matches || busy) return;
    const from = focusedTestid() ?? "layoff-submit";
    setBusy(true); setError(undefined);
    try { const r = await onLayoff(agent.id, typed, archive); onDone(r.archive); }
    catch (err) { setError(agentActionErrorText(err, "layoff")); setBusy(false); focusAfter({ testid: from }); }
  }
  return (
    <div className="modal-backdrop" data-testid="layoff-dialog">
      {/* A form may not take role="dialog": the dialog is the box, and the form inside it lays out as if it weren't there. */}
      <div className="modal" role="dialog" aria-modal="true" onKeyDown={trapTab} aria-labelledby="layoff-title">
      <form className="modal-form" onSubmit={(e) => void submit(e)}>
        <h2 id="layoff-title">{tr("agent.layoff.title", { name: agent.name })}</h2>
        {external ? (
          <p>{tr("agent.layoff.external", { name: agent.name })}</p>
        ) : host ? (
          <p data-testid="layoff-host">{tr("agent.layoff.host", { name: agent.name })}</p>
        ) : (
          <>
            <p>{tr("agent.layoff.body", { name: agent.name })}</p>
            <label className="check">
              <input type="checkbox" data-testid="layoff-archive" checked={archive} onChange={(e) => setArchive(e.target.checked)} />
              {tr("agent.layoff.archive")}
            </label>
          </>
        )}
        <label>{rich(tr("agent.layoff.confirm"), { name: <b>{agent.name}</b> })}
          <input ref={input} data-testid="layoff-confirm" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
        </label>
        {error ? <p className="error" role="alert" data-testid="layoff-error">{error}</p> : null}
        <div className="modal-actions">
          <button type="button" data-testid="layoff-cancel" onClick={onClose} disabled={busy}>{tr("common.cancel")}</button>
          <button type="submit" className="danger" data-testid="layoff-submit" disabled={!matches || busy}>{busy ? tr("agent.layoff.busy") : tr("agent.layoff")}</button>
        </div>
      </form>
      </div>
    </div>
  );
}

/** #576: turning on autonomous mode changes what the agent may edit itself, so it asks first. */
export function AutonomyDialog({ agent, onConfirm, onClose, returnFocusTo }: { agent: MenuAgent; onConfirm: () => Promise<void>; onClose: () => void; returnFocusTo?: ReturnFocusTo | undefined }) {
  const tr = useT();
  useReturnFocus({ fallback: () => returnFocusTo?.current });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { cancel.current?.focus(); }, []);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [busy, onClose]);
  async function go() {
    setBusy(true); setError(undefined);
    try { await onConfirm(); }
    catch { setError(tr("agent.autonomy.failed")); setBusy(false); }
  }
  return (
    <div className="modal-backdrop" data-testid="autonomy-dialog">
      <div className="modal" role="dialog" aria-modal="true" onKeyDown={trapTab} aria-labelledby="autonomy-dialog-title">
        <h2 id="autonomy-dialog-title">{tr("agent.autonomy.confirmTitle", { name: agent.name })}</h2>
        <p>{tr("agent.autonomy.confirmBody", { name: agent.name })}</p>
        <p className="hint">{tr("agent.autonomy.confirmHint")}</p>
        {error ? <p className="error" role="alert" data-testid="autonomy-error">{error}</p> : null}
        <div className="modal-actions">
          <button type="button" ref={cancel} data-testid="autonomy-cancel" onClick={onClose} disabled={busy}>{tr("common.cancel")}</button>
          <button type="button" className="primary" data-testid="autonomy-confirm" onClick={() => void go()} disabled={busy}>{busy ? tr("agent.autonomy.confirming") : tr("agent.autonomy.confirm")}</button>
        </div>
      </div>
    </div>
  );
}

/** The "⋯" button with the menu. HR gets Profile and Restart only. */
/** In a DM header the menu reads "Manage" with Restart beside it, as the earlier Orcie header (L2); on org chart cards it is a compact "⋯". */
export function AgentMenu({ agent, actions, onLaidOff, showRestart = false, compact = false }: { agent: MenuAgent; actions: AgentMenuActions; onLaidOff: (archive: string | undefined) => void; showRestart?: boolean; compact?: boolean }) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const [layoff, setLayoff] = useState(false);
  const [autoAsk, setAutoAsk] = useState(false);
  const [resources, setResources] = useState(false);
  const [limits, setLimits] = useState(false);
  const [note, setNote] = useState<{ text: string; error: boolean } | undefined>(undefined);
  // In a chat header the note goes to the banner under it, not beside the buttons.
  const toHeader = useContext(HeaderNoteContext);
  useEffect(() => { toHeader?.(note); }, [toHeader, note]);
  useEffect(() => () => toHeader?.(undefined), [toHeader]);
  const [restarting, setRestarting] = useState(false);
  // #446 [automapal-orcie-fe-4]: what is still being sent. The items for it stay in the menu, focusable but aria-disabled, and a
  // ref (set before the first await) turns away a second click or Enter in the same tick, so each change is sent once.
  const [autonomyBusy, setAutonomyBusy] = useState(false);
  const [sharedBusy, setSharedBusy] = useState(false);
  const sending = useRef({ restart: false, autonomy: false, shared: false });
  const [shownToken, setShownToken] = useState<{ token: string; endpoint: string | null } | undefined>(undefined);
  const [revoking, setRevoking] = useState(false);
  const [denyOpen, setDenyOpen] = useState(false);
  const [link, setLink] = useState<{ endpoint: string | null } | undefined>(undefined);
  const external = agent.kind === "external" || agent.kind === "connected"; // #229: a connected agent has no container either
  const button = useRef<HTMLButtonElement>(null);
  const shared = useNoSharedRooms(agent.name, agent.noSharedRooms === true, (on, leave) => actions.onSharedRooms ? actions.onSharedRooms(agent.id, on, leave) : Promise.resolve(), setNote, button);
  const denyLoad = useCallback(() => actions.external!.loadDeny(agent.id), [actions.external, agent.id]);
  const box = useRef<HTMLDivElement>(null);
  useReturnFocus({ active: open, fallback: () => button.current });
  const list = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<CSSProperties | undefined>(undefined);
  // The menu floats over the page (fixed), placed by its button and kept inside the window: it opens upward when there is
  // more room above, slides sideways rather than under the sidebar, and scrolls when taller than the window. Inside a
  // scrolling page (the org chart) an absolute menu was cut off by the page's edges.
  useLayoutEffect(() => {
    if (!open) { setPlace(undefined); return; }
    const fit = () => {
      const b = button.current?.getBoundingClientRect(), m = list.current;
      if (!b || !m) return;
      const gap = 8, vw = window.innerWidth, vh = window.innerHeight;
      // Stay inside the page area (right of the sidebar) when it is wide enough, else inside the window.
      const pane = button.current?.closest("main")?.getBoundingClientRect();
      const lo = pane && pane.width >= m.offsetWidth + 2 * gap ? pane.left + gap : gap;
      const w = Math.min(m.offsetWidth, vw - lo - gap), h = m.scrollHeight;
      const left = Math.max(lo, Math.min(b.right - w, vw - w - gap));
      const below = vh - b.bottom - gap - 4, above = b.top - gap - 4;
      const down = h <= below || below >= above;
      const room = Math.max(120, down ? below : above);
      const top = down ? b.bottom + 4 : Math.max(gap, b.top - 4 - Math.min(h, room));
      setPlace({ position: "fixed", left, top, right: "auto", width: w, maxHeight: room });
    };
    fit();
    window.addEventListener("resize", fit); window.addEventListener("scroll", fit, true);
    return () => { window.removeEventListener("resize", fit); window.removeEventListener("scroll", fit, true); };
  }, [open]);
  // Board #232 [automapal-orcie-fe-4]: a role=menu takes focus when it opens (once placed: a hidden one can't be focused) and
  // the arrows, Home and End move between its items, as the ARIA menu button pattern says. Tab out of it closes it.
  const focusedOnOpen = useRef(false);
  useEffect(() => {
    if (!open) { focusedOnOpen.current = false; return; }
    if (!place || focusedOnOpen.current) return;
    focusedOnOpen.current = true;
    list.current?.querySelector<HTMLElement>("[role^=menuitem]")?.focus();
  }, [open, place]);
  const onMenuKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("[role^=menuitem]"));
    if (items.length === 0) return;
    const at = items.indexOf(document.activeElement as HTMLElement);
    const to = e.key === "ArrowDown" ? (at + 1) % items.length : e.key === "ArrowUp" ? (at <= 0 ? items.length - 1 : at - 1)
      : e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    items[to]!.focus();
  };
  // Focus gone to a control outside (Tab, Shift+Tab): the menu closes. A click on the menu's own label moves focus nowhere.
  const onMenuBlur = (e: ReactFocusEvent<HTMLDivElement>) => {
    const next = e.relatedTarget as Node | null;
    if (next && !box.current?.contains(next)) { setOpen(false); setRevoking(false); }
  };
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) { setOpen(false); setRevoking(false); } };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);
  const AUTONOMY_LEVELS = ["off", "supervised", "autonomous"] as const;
  const AUTONOMY_KEY = { off: "agent.autonomy.off", supervised: "agent.autonomy.sup", autonomous: "agent.autonomy.auto" } as const;
  async function setAutonomy(level: AutonomyLevel) {
    sending.current.autonomy = true; setAutonomyBusy(true);
    setOpen(false); setNote(undefined);
    try {
      await actions.onAutonomy!(agent.id, level);
      setNote({ text: t(level === "off" ? "agent.autonomy.offNote" : level === "supervised" ? "agent.autonomy.supNote" : "agent.autonomy.autoNote", { name: agent.name }), error: false });
    }
    catch { setNote({ text: t("agent.autonomy.failed"), error: true }); }
    finally { sending.current.autonomy = false; setAutonomyBusy(false); }
  }
  function autonomy(level: AutonomyLevel) {
    if (sending.current.autonomy) return;
    if (level === "autonomous") { setOpen(false); setNote(undefined); setAutoAsk(true); return; }
    void setAutonomy(level);
  }
  async function confirmAutonomous() {
    await actions.onAutonomy!(agent.id, "autonomous");
    setAutoAsk(false);
    setNote({ text: t("agent.autonomy.autoNote", { name: agent.name }), error: false });
  }
  async function rotate() {
    setOpen(false); setNote(undefined);
    if (!window.confirm(t("agent.token.confirm", { name: agent.name }))) return;
    try {
      const token = await actions.external!.rotate(agent.id);
      const endpoint = await actions.external!.endpoint().catch(() => null);
      setShownToken({ token, endpoint });
    } catch (e) { setNote({ text: externalErrorText(e), error: true }); }
  }
  async function openLink() {
    setOpen(false); setNote(undefined);
    setLink({ endpoint: await actions.external!.endpoint().catch(() => null) });
  }
  async function revoke() {
    setOpen(false); setNote(undefined); setRevoking(false);
    try { await actions.external!.revoke(agent.id); setNote({ text: t("agent.token.revoked", { name: agent.name }), error: false }); }
    catch (e) { setNote({ text: externalErrorText(e), error: true }); }
  }
  async function restart() {
    if (sending.current.restart) return;
    sending.current.restart = true;
    setOpen(false); setRestarting(true); setNote(undefined);
    try { await actions.onRestart(agent.id); setNote({ text: t("agent.restarted", { name: agent.name }), error: false }); }
    catch (e) { setNote({ text: agentActionErrorText(e, "restart"), error: true }); }
    finally { sending.current.restart = false; setRestarting(false); }
  }
  async function toggleShared() {
    if (sending.current.shared) return;
    sending.current.shared = true; setSharedBusy(true);
    setOpen(false); setNote(undefined);
    try { await shared.toggle(); } finally { sending.current.shared = false; setSharedBusy(false); }
  }
  return (
    <div className="agent-menu" ref={box}>
      {showRestart && !external ? (
        // Board #232 [automapal-orcie-fe-4]: aria-disabled, not disabled, while it runs: a disabled button drops focus to the page.
        <button type="button" className="hdr-btn" data-testid="header-restart" title={tr("agent.restart.title")} onClick={() => { if (!restarting) void restart(); }} aria-disabled={restarting}>
          {restarting ? tr("agent.restarting") : tr("agent.restart")}
        </button>
      ) : null}
      <button type="button" className="hdr-btn agent-menu-button" data-testid="agent-menu" aria-haspopup="menu" aria-expanded={open}
        ref={button} aria-label={tr("agent.manage.aria", { name: agent.name })} title={tr("agent.manage.aria", { name: agent.name })} onClick={() => { if (!restarting) setOpen((o) => !o); }} aria-disabled={restarting}>
        {compact ? "⋯" : <><span className="manage-word">{tr("agent.manage")}</span><span className="manage-dots" aria-hidden="true"><Icon name="more" /></span></>}
      </button>
      {open ? (
        <div className="agent-menu-list" role="menu" aria-label={tr("agent.manage.aria", { name: agent.name })} ref={list} data-placed={place ? "true" : "false"} onKeyDown={onMenuKey} onBlur={onMenuBlur}
          style={place ?? { visibility: "hidden", position: "fixed", left: 0, top: 0, right: "auto", maxWidth: 420 }}>
          {actions.onProfile ? <button type="button" role="menuitem" data-testid="menu-profile" onClick={() => { setOpen(false); actions.onProfile!(); }}>{tr("header.profile")}</button> : null}
          {actions.onReminders ? <button type="button" role="menuitem" data-testid="menu-reminders" onClick={() => { setOpen(false); actions.onReminders!(agent.id); }}>{tr("agent.menu.reminders")}</button> : null}
          {actions.onAutonomy && !external ? (
            <div className="agent-menu-group" role="group" aria-label={tr("agent.autonomy")}>
              {/* The group's own name says it; the visible label is not read again as text between the items. */}
              <span className="agent-menu-label" aria-hidden="true">{tr("agent.autonomy")}</span>
              {AUTONOMY_LEVELS.map((l) => (
                <button key={l} type="button" role="menuitemradio" aria-checked={(agent.autonomy ?? "off") === l} data-testid={`autonomy-${l}`}
                  aria-disabled={autonomyBusy} onClick={() => autonomy(l)}>{(agent.autonomy ?? "off") === l ? "✓ " : ""}{tr(AUTONOMY_KEY[l])}</button>
              ))}
            </div>
          ) : null}
          {actions.onResources && actions.loadResources && agent.size && !external && agent.kind !== "host" ? (
            <button type="button" role="menuitem" data-testid="menu-resources" onClick={() => { setOpen(false); setNote(undefined); setResources(true); }}>
              {tr("agent.menu.resources", { cpus: agent.size.cpus, gb: Math.round((agent.size.memoryMb / 1024) * 100) / 100, model: agent.size.model })}
            </button>
          ) : null}
          {actions.limits ? (
            <button type="button" role="menuitem" data-testid="menu-limits" onClick={() => { setOpen(false); setNote(undefined); setLimits(true); }}>{tr("agent.menu.limits")}</button>
          ) : null}
          {external && actions.external ? (
            <>
              <button type="button" role="menuitem" data-testid="external-deny-edit" onClick={() => { setOpen(false); setNote(undefined); setDenyOpen(true); }}>{tr("agent.menu.deny")}</button>
              {actions.external.issueLink && actions.external.linkStatus ? <button type="button" role="menuitem" data-testid="external-link-code" onClick={() => void openLink()}>{tr("agent.menu.linkCode")}</button> : null}
              <button type="button" role="menuitem" data-testid="external-token-rotate" onClick={() => void rotate()}>{tr("agent.menu.newToken")}</button>
              {revoking
                ? <button type="button" role="menuitem" className="danger-text" data-testid="external-token-revoke-confirm" onClick={() => void revoke()}>{tr("agent.menu.revokeConfirm")}</button>
                : <button type="button" role="menuitem" className="danger-text" data-testid="external-token-revoke" onClick={() => setRevoking(true)}>{tr("agent.menu.revoke")}</button>}
            </>
          ) : null}
          {actions.onSharedRooms ? (
            <button type="button" role="menuitemcheckbox" aria-checked={agent.noSharedRooms === true} data-testid="menu-no-shared-rooms"
              aria-disabled={sharedBusy} onClick={() => void toggleShared()}>{agent.noSharedRooms ? "✓ " : ""}{NO_SHARED_TEXT.menu}</button>
          ) : null}
          {!external ? <button type="button" role="menuitem" data-testid="menu-restart" aria-disabled={restarting} onClick={() => void restart()}>{tr("agent.restart")}</button> : null}
          {agent.role !== "hr" ? <button type="button" role="menuitem" className="danger-text" data-testid="menu-layoff" onClick={() => { setOpen(false); setLayoff(true); }}>{tr("agent.menu.layoff")}</button> : null}
        </div>
      ) : null}
      {/* Board #232 [automapal-orcie-fe-4]: the live region is always there (empty until a note), so the note is said when it comes. */}
      {!toHeader ? <span className="sr-only" role="status" data-testid="agent-menu-live">{note?.text ?? ""}</span> : null}
      {note && !toHeader ? <span className={note.error ? "agent-menu-note error" : "agent-menu-note"} aria-hidden="true" data-testid="agent-menu-note">{note.text}</span> : null}
      {resources && actions.onResources && actions.loadResources && agent.size ? (
        <ResourcesDialog onOpenProviders={actions.onOpenProviders} returnFocusTo={button} name={agent.name} current={agent.size} load={() => actions.loadResources!(agent.providerId)} switching={agent.providerSwitch} currentAccountId={agent.providerAccountId} browser={agent.browser === true} onClose={() => setResources(false)}
          onSave={async (c) => {
            const r = await actions.onResources!(agent.id, c);
            if ("diskGb" in c) { setNote({ text: t("agent.res.disk", { name: agent.name, gb: c.diskGb }), error: false }); return; }
            if (c.providerAccountId !== undefined && c.providerId === undefined) { setNote({ text: t("agent.res.accountChanged", { name: agent.name }), error: false }); return; }
            const s = { ...agent.size!, ...c };
            const moved = c.providerId !== undefined ? t("agent.res.moves", { model: s.model }) : "";
            const size = `${s.cpus} CPU, ${s.memoryMb / 1024} GB`;
            setNote({ text: `${moved ? t("agent.res.now", { name: agent.name, what: size }) : t("agent.res.nowModel", { name: agent.name, what: size, model: s.model })}${moved}${r.warning ? ` ${r.warning}` : ""}`, error: false });
          }} />
      ) : null}
      {limits && actions.limits ? (
        <LimitsDialog name={agent.name} returnFocusTo={button} load={() => actions.limits!.load(agent.id)} onSave={(l) => actions.limits!.save(agent.id, l)} onPause={(on) => actions.limits!.pause(agent.id, on)} onClose={() => setLimits(false)} />
      ) : null}
      {denyOpen && external && actions.external ? (
        <DenyDialog name={agent.name} returnFocusTo={button} agents={actions.external.others(agent.id)} load={denyLoad} save={(ids) => actions.external!.saveDeny(agent.id, ids)} onClose={() => setDenyOpen(false)} />
      ) : null}
      {link && actions.external?.issueLink && actions.external.linkStatus ? <LinkPanel name={agent.name} returnFocusTo={button} endpoint={link.endpoint} issue={() => actions.external!.issueLink!(agent.id)} status={() => actions.external!.linkStatus!(agent.id)} onClose={() => setLink(undefined)} /> : null}
      {shownToken ? <TokenPanel name={agent.name} returnFocusTo={button} token={shownToken.token} endpoint={shownToken.endpoint} onClose={() => setShownToken(undefined)} /> : null}
      {shared.dialog}
      {autoAsk ? <AutonomyDialog agent={agent} returnFocusTo={button} onConfirm={confirmAutonomous} onClose={() => setAutoAsk(false)} /> : null}
      {layoff ? <LayoffDialog agent={agent} returnFocusTo={button} onLayoff={actions.onLayoff} onClose={() => setLayoff(false)} onDone={(a) => { setLayoff(false); onLaidOff(a); }} /> : null}
    </div>
  );
}
