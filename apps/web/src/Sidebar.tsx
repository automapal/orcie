import { agentReport, reportedWhen } from "./reportStatus";
import { inArchivedList, isArchivedRoom, isEndedRoom } from "./archived";
import { addAccountUrl, heldLabel, type HeldSession, type Slot, type SwitcherProps } from "./sessions";
import { hostTag } from "./HostAgent";
import { orgCollapseKey, sidebarTree } from "./sidebarTree";
import type { HostAgentView } from "./contract";
import { signedInLine, type AccountView } from "./account";
import { useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from "react";
import { OrgToggle, treeIndent } from "./OrgTreeList";
import { ChangePassword } from "./Password";
import { PINS_MAX, versionText, type AppVersion } from "./api";
import { Avatar } from "./Avatar";
import { countsTowardOwnerUnread, type AgentStatus, type ConversationView } from "./contract";
import { externalPresence, footerStatus, isBusy, uiStatus } from "./status";
import { Icon, Logo, type IconName } from "./Icons";
import { applyTheme, savedTheme, THEMES, type ThemeId } from "./themes";
import { t, useT, type TKey } from "./i18n";
import { matchConversations, movePin, movePinTo } from "./pins";

export interface SidebarAgent {
  readonly id: string; readonly name: string; readonly status: AgentStatus | string; readonly dmId: string;
  readonly model: string; readonly role: string; readonly profile?: { readonly role: string };
  /** X: "external" agents get an EXTERNAL tag. */
  readonly kind?: string;
  readonly lastSeenAt?: string | undefined;
  /** The org chart's manager ("" for the owner) and team, for the Agents tree. */
  readonly org?: { readonly team?: unknown; readonly manager?: unknown } | undefined;
  /** D114: a host agent (Claude Code on the owner's Mac). */
  readonly host?: HostAgentView | undefined;
}

/** #198 a11y: at phone width the sidebar is the Home screen (`.app:not(.has-selection) .chat` is hidden), so it must be
 * the main landmark and carry the page's h1; at wider widths it stays the navigation landmark beside the chat main. */
function narrowScreen(): boolean {
  try { return window.matchMedia?.("(max-width: 640px)").matches === true; } catch { return false; }
}
function useNarrowScreen(): boolean {
  const [narrow, setNarrow] = useState(narrowScreen);
  useEffect(() => {
    let mq: MediaQueryList | undefined;
    try { mq = window.matchMedia?.("(max-width: 640px)"); } catch { return; }
    if (!mq) return;
    const on = () => setNarrow(mq!.matches);
    on();
    mq.addEventListener?.("change", on);
    return () => mq?.removeEventListener?.("change", on);
  }, []);
  return narrow;
}

const COLLAPSE_KEY = "orcie.sidebar.collapsed";
function readCollapsed(): Record<string, boolean> {
  try { const v = JSON.parse(window.localStorage.getItem(COLLAPSE_KEY) ?? "{}"); return v && typeof v === "object" ? v : {}; } catch { return {}; }
}
function writeCollapsed(v: Record<string, boolean>) {
  try { window.localStorage.setItem(COLLAPSE_KEY, JSON.stringify(v)); } catch { /* storage may be unavailable */ }
}

interface RowProps {
  c: ConversationView; selected: boolean; pinned: boolean; working: boolean; agent: SidebarAgent | undefined; help?: boolean;
  onSelect: (c: ConversationView) => void;
  /** The org tree in the Agents section: how deep the row sits, and its collapse toggle when it has reports. */
  tree?: { depth: number; toggle?: { open: boolean; under: number; unreadUnder: number; onToggle: () => void } | undefined; spacer: boolean } | undefined;
  /** #1639 [automapal-orcie-frontend]: an archived (or ended) room listed outside "Archived (N)", in a search or under Pinned, says so. */
  archivedTag?: boolean;
  /** #1639: a room row's menu (Pin, Unpin, Move): right-click, a long press, Shift+F10 or the menu key. */
  onMenu?: ((row: HTMLElement) => void) | undefined;
  /** #1639: a pinned row moves with Alt+Up and Alt+Down (the keyboard way to drag), and by dragging. */
  onMove?: ((delta: number) => void) | undefined;
  drag?: { readonly over: boolean; readonly onStart: () => void; readonly onOver: () => void; readonly onDrop: () => void; readonly onEnd: () => void } | undefined;
}
/** D116: the member a member DM belongs to, in the owners' view (absent until the server names them). */
const memberName = (c: ConversationView): string | undefined => { const n = (c as unknown as { member?: { name?: unknown } }).member?.name; return typeof n === "string" && n.length > 0 ? n.slice(0, 60) : undefined; };
const LONG_PRESS_MS = 500;
function Row({ c, selected, pinned, working, agent, help = false, onSelect, tree, archivedTag = false, onMenu, onMove, drag }: RowProps) {
  // A long press opens the menu; the tap that ends it then doesn't open the room.
  const press = useRef<{ timer?: number | undefined; fired: boolean }>({ fired: false });
  const endPress = () => { if (press.current.timer !== undefined) window.clearTimeout(press.current.timer); press.current.timer = undefined; };
  useEffect(() => endPress, []);
  const preview = (c as { lastPreview?: unknown }).lastPreview;
  // Busy shows on the row whether the agent works in this conversation or anywhere else (an agent's DM row lights up while it
  // answers in a room), so the sidebar alone tells you who is working.
  const agentState = agent ? uiStatus(agent.status) : undefined;
  const busy = working || (c.kind !== "room" && isBusy(agentState));
  const tr = useT();
  const busyState = agentState === "browsing" ? "browsing" : "working";
  const busyWord = busyState === "browsing" ? tr("side.busy.browsing") : tr("side.busy.working");
  // report_status: the agent's own one-line status, under its name (plain text; the whole of it and when, in the title).
  const report = c.kind === "owner-dm" ? agentReport(agent) : undefined;
  // #179: while the agent images are built after an update, the row says so under the name (a report_status line goes first).
  const starting = !report && c.kind !== "room" && !busy && agentState === "starting";
  return (
    <li className={[tree ? "tree-li" : "", drag?.over ? "drop-over" : ""].filter(Boolean).join(" ") || undefined} data-depth={tree ? tree.depth : undefined}
      style={tree ? treeIndent(tree.depth) : undefined} draggable={drag ? true : undefined} data-drop-over={drag?.over ? "true" : undefined}
      onDragStart={drag ? (e) => { e.dataTransfer?.setData("text/plain", c.id); if (e.dataTransfer) e.dataTransfer.effectAllowed = "move"; drag.onStart(); } : undefined}
      onDragOver={drag ? (e) => { e.preventDefault(); drag.onOver(); } : undefined}
      onDrop={drag ? (e) => { e.preventDefault(); drag.onDrop(); } : undefined}
      onDragEnd={drag ? () => drag.onEnd() : undefined}>
      {tree?.toggle ? (
        <OrgToggle open={tree.toggle.open} under={tree.toggle.under} name={c.title} unreadUnder={tree.toggle.unreadUnder} agentId={agent?.id} onToggle={tree.toggle.onToggle} />
      ) : tree && (tree.spacer || tree.depth > 0) ? <span className="tree-spacer" aria-hidden="true" /> : null}
      <button type="button" className="row" data-testid="conversation-item" data-id={c.id}
        aria-current={selected ? "page" : undefined} data-pinned={pinned ? "true" : undefined}
        data-unread={c.unread > 0 ? "true" : undefined} data-working={busy ? "true" : undefined} data-off={agent?.host?.off ? "true" : undefined}
        title={[agent?.profile?.role, report ? `${report.text} (${reportedWhen(report)})` : undefined, typeof preview === "string" ? preview : undefined].filter(Boolean).join(" · ") || undefined}
        data-archived={archivedTag ? "true" : undefined} aria-haspopup={onMenu ? "menu" : undefined}
        onClick={() => { if (press.current.fired) { press.current.fired = false; return; } onSelect(c); }}
        onContextMenu={onMenu ? (e) => { e.preventDefault(); endPress(); onMenu(e.currentTarget); } : undefined}
        onKeyDown={onMenu || onMove ? (e) => {
          if (onMenu && ((e.shiftKey && e.key === "F10") || e.key === "ContextMenu")) { e.preventDefault(); onMenu(e.currentTarget); }
          else if (onMove && e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) { e.preventDefault(); onMove(e.key === "ArrowUp" ? -1 : 1); }
        } : undefined}
        onTouchStart={onMenu ? (e) => { const el = e.currentTarget; endPress(); press.current.fired = false; press.current.timer = window.setTimeout(() => { press.current.timer = undefined; press.current.fired = true; onMenu(el); }, LONG_PRESS_MS); } : undefined}
        onTouchMove={onMenu ? endPress : undefined} onTouchEnd={onMenu ? endPress : undefined} onTouchCancel={onMenu ? endPress : undefined}>
        {c.kind === "room" ? <span className="room-mark" aria-hidden="true">#</span>
          : <Avatar name={agent?.name ?? c.title} size="sm" status={agent ? (busy ? busyState : agent.kind === "external" ? externalPresence(agent.lastSeenAt, Date.now(), () => "").dot : uiStatus(agent.status)) : undefined} />}
        {report ? (
          <span className="row-main">
            <span className="title" title={c.title}>{c.title}</span>
            <span className="row-report" data-testid="row-report">{report.text}</span>
          </span>
        ) : starting ? (
          <span className="row-main">
            <span className="title" title={c.title}>{c.title}</span>
            <span className="row-report" data-testid="row-starting">{tr("header.starting")}</span>
          </span>
        ) : <span className="title" title={c.title}>{c.title}</span>}
        {archivedTag ? <span className="tag archived-tag" data-testid="row-archived-tag">{tr("side.archivedTag")}</span> : null}
        {c.kind === "member-dm" && memberName(c) ? <span className="tag" data-testid="member-dm-tag">{memberName(c)}</span> : null}
        {pinned && c.title.trim().toUpperCase() !== "HR" ? <span className="tag">HR</span> : null}
        {agent?.host ? (() => { const t = hostTag(agent.host); return <span className={`tag host-tag${t.warn ? " warn" : ""}`} data-testid="host-tag" title={t.title}>{t.text}</span>; })() : null}
        {agent?.kind === "external" ? <span className="tag external-tag" data-testid="external-tag" title={tr("side.external.title")}>{tr("header.tag.external")}</span> : null}
        {help ? <span className="tag help-tag" data-testid="help-tag" title={tr("side.help.title")}>{tr("gs.tip.needs.name")}</span> : null}
        {busy ? <span className="busy" data-testid="row-busy" role="img" aria-label={busyWord} title={c.kind === "room" ? tr("side.roomBusy") : tr("side.isBusy", { name: agent?.name ?? c.title, what: busyWord })}><i /><i /><i /></span> : null}
        {/* Rooms a11y [automapal-orcie-fe-3]: the count alone read as "launch 3"; the number stays visible, a screen reader hears "launch, 3 unread". */}
        {c.unread > 0 ? <><span className="badge" aria-hidden="true">{c.unread}</span><span className="sr-only" data-testid="row-unread-sr">{tr("side.unreadSr", { count: c.unread })}</span></> : null}
      </button>
    </li>
  );
}

function Section({ id, label, items, collapsed, onToggle, render, add, extra, empty, after }: {
  id: string; label: string; items: readonly ConversationView[]; collapsed: boolean; onToggle: () => void;
  render: (c: ConversationView) => ReactElement;
  /** The small + at the right of the heading (shown on hover, always on touch). */
  add?: { label: string; testId: string; onClick: () => void } | undefined;
  /** A text link under the list, for a second way to add (X: external agents). */
  extra?: { label: string; testId: string; onClick: () => void } | undefined;
  /** Shown when the list is empty: what goes here. */
  empty?: string | undefined;
  /** Under the list (and its extra link): the owner's "Archived (N)" rooms. */
  after?: ReactNode;
}) {
  return (
    <section data-testid={id} aria-label={label} className="side-section">
      <div className="section-head">
        <button type="button" className="section-toggle" data-testid={`toggle-${id}`} aria-expanded={!collapsed} onClick={onToggle}>
          <span className="caret" aria-hidden="true">{collapsed ? "▸" : "▾"}</span>{label}
        </button>
        {add ? <button type="button" className="section-add" data-testid={add.testId} title={add.label} aria-label={add.label} onClick={add.onClick}>+</button> : null}
      </div>
      {collapsed ? null : items.length === 0 && empty ? <p className="section-empty" data-testid={`${id}-empty`}>{empty}</p> : <ul>{items.map(render)}</ul>}
      {!collapsed && extra ? <button type="button" className="section-extra" data-testid={extra.testId} onClick={extra.onClick}>{extra.label}</button> : null}
      {!collapsed ? after : null}
    </section>
  );
}

/** #1639 [automapal-orcie-frontend]: a room row's menu. The first item takes focus; arrows, Home and End move; Esc or Tab closes it
 * and puts focus back on the row; a click outside closes it. */
function RowMenu({ c, row, pinned, index, count, onClose, onPin, onMove }: {
  c: ConversationView; row: HTMLElement; pinned: boolean; index: number; count: number; onClose: () => void;
  onPin: (c: ConversationView, on: boolean) => void; onMove: (c: ConversationView, delta: number) => void;
}) {
  const tr = useT();
  const ref = useRef<HTMLDivElement>(null);
  const items = () => [...(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
  useEffect(() => { items()[0]?.focus(); }, []);
  useEffect(() => {
    const down = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) onClose(); };
    document.addEventListener("mousedown", down);
    return () => document.removeEventListener("mousedown", down);
  }, [onClose]);
  const close = (back = true) => { onClose(); if (back && row.isConnected) row.focus(); };
  const act = (f: () => void) => { close(); f(); };
  const box = row.getBoundingClientRect();
  return (
    <div ref={ref} className="row-menu pop" role="menu" data-testid="row-menu" data-id={c.id} aria-label={tr("side.pins.menu", { title: c.title })}
      style={{ position: "fixed", top: box.bottom, left: box.left, zIndex: 50 }}
      onKeyDown={(e) => {
        const list = items(), at = list.indexOf(document.activeElement as HTMLElement);
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
        else if (e.key === "Tab") { e.preventDefault(); close(); }
        else if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); list[(at + (e.key === "ArrowDown" ? 1 : list.length - 1)) % list.length]?.focus(); }
        else if (e.key === "Home" || e.key === "End") { e.preventDefault(); (e.key === "Home" ? list[0] : list[list.length - 1])?.focus(); }
      }}>
      <button type="button" role="menuitem" tabIndex={-1} data-testid="row-menu-pin" data-pinned={pinned ? "true" : "false"} onClick={() => act(() => onPin(c, !pinned))}>
        {tr(pinned ? "side.pins.unpin" : "side.pins.pin")}
      </button>
      {pinned && index > 0 ? <button type="button" role="menuitem" tabIndex={-1} data-testid="row-menu-up" onClick={() => act(() => onMove(c, -1))}>{tr("side.pins.moveUp")}</button> : null}
      {pinned && index >= 0 && index < count - 1 ? <button type="button" role="menuitem" tabIndex={-1} data-testid="row-menu-down" onClick={() => act(() => onMove(c, 1))}>{tr("side.pins.moveDown")}</button> : null}
    </div>
  );
}

// The HR direct message goes first. Only a direct message can be pinned.
function pinFirst(items: readonly ConversationView[], id: string | undefined): readonly ConversationView[] {
  if (id === undefined) return items;
  const hit = items.find((c) => c.id === id);
  return hit ? [hit, ...items.filter((c) => c.id !== id)] : items;
}

/** D116: the member's line in their own DM. "owners" once a co-owner can read it too (the view's `coOwners: true`, or `owners` 2 or more). */
export const memberDmOwnersLine = (owners: unknown, coOwners?: unknown): string =>
  coOwners === true || (typeof owners === "number" && Number.isInteger(owners) && owners >= 2) ? t("side.memberDm.owners") : t("side.memberDm.owner");

export function Sidebar({ noPeople = false, agentsLoaded = false, version, onReload, conversations, selectedId, onSelect, onNewAgent, onNewRoom, hrDmId, agents = [], workingIn = new Set<string>(), helpAgents = new Set<string>(), live = true, onSetUpTwoFactor, onOpenPage, page, onSignOut, onOpenOrg, orgOpen, onOpenAudit, auditOpen, onOpenReminders, remindersOpen, onOpenTasks, tasksOpen, onOpenAgents, agentsOpen, onOpenPasswords, passwordsOpen, pauseControl, phoneNotice, onQuickSwitch, pins, onOpenNeeds, needsOpen, needsCount = 0, onAddExternal, onOpenHome, homeOpen, getStarted, memberView = false, me, switcher, onChangePassword, sharedWithMe }: {
  /** #1659 slice 5 [automapal-orcie-fe-2]: the "Shared with me" section (SharedWithMe), after the other sections. */
  sharedWithMe?: ReactNode;
  /** D94: who is signed in, shown at the top of the account menu. */
  me?: AccountView["me"];
  conversations: readonly ConversationView[]; selectedId: string | undefined; onSelect: (c: ConversationView) => void;
  /** A member, not the owner: the empty sections say nothing about hiring. */
  memberView?: boolean;
  /** D109: a member changes their own password (404 for a Google-only member, said in the form). */
  onChangePassword?: ((current: string, next: string) => Promise<void>) | undefined;
  onNewAgent?: () => void; onNewRoom?: () => void; hrDmId?: string | undefined; onSetUpTwoFactor?: (() => void) | undefined;
  /** Owner only: the People and Settings pages. */
  onOpenPage?: ((page: "people" | "settings") => void) | undefined;
  /** D153: a scoped owner opens Settings (Usage) but not People (GET /api/people answers 403 full_owner_only). */
  noPeople?: boolean; page?: "people" | "settings" | undefined;
  switcher?: SwitcherProps | undefined;
  onSignOut?: (() => void) | undefined;
  /** The org chart page (U3). */
  onOpenOrg?: (() => void) | undefined; orgOpen?: boolean;
  /** D122: Passwords is a page of its own in the sidebar (owner), no longer a link in Settings. */
  onOpenPasswords?: (() => void) | undefined; passwordsOpen?: boolean;
  /** Owner only: the audit log page (U11). */
  onOpenAudit?: (() => void) | undefined; auditOpen?: boolean;
  /** Owner only: reminders and promises (U7). */
  onOpenReminders?: (() => void) | undefined; remindersOpen?: boolean;
  /** Owner only: the task queue. */
  onOpenTasks?: (() => void) | undefined; tasksOpen?: boolean;
  onOpenAgents?: (() => void) | undefined; agentsOpen?: boolean;
  /** Owner only: Pause all (U8), first in the footer tools. */
  pauseControl?: ReactElement | undefined;
  /** A notice for phones, where Home is the sidebar alone (the Claude banner, D59). Hidden on wider screens: the page shows it. */
  phoneNotice?: ReactElement | undefined;
  /** Owner only: the Needs you bell (U6) with the open count. */
  onOpenNeeds?: (() => void) | undefined; needsOpen?: boolean; needsCount?: number;
  /** #1639 [automapal-orcie-frontend]: the signed-in person's pinned rooms, in order, and saving a new order (rejects when it fails). */
  pins?: { readonly ids: readonly string[]; readonly onChange: (ids: readonly string[]) => Promise<void> } | undefined;
  /** U9: Ctrl+K opens the quick switcher instead of focusing the filter box. */
  onQuickSwitch?: (() => void) | undefined;
  /** X (owner): add an agent that runs on another machine. Not a hire, so it is not the Agents "+". */
  onAddExternal?: (() => void) | undefined;
  /** The Home page (Get started and tips): the first row of the page list. */
  onOpenHome?: (() => void) | undefined; homeOpen?: boolean;
  /** Phone only, until every step is done: a "Get started (1/5)" row that opens the checklist (commander on #75: on a phone
   * the sidebar is the home screen, so the checklist had no way in). */
  getStarted?: { done: number; total: number; onOpen: () => void } | undefined;
  /** Owner only: which Orcie is running, shown at the bottom of the Account menu. */
  version?: AppVersion | undefined;
  /** Set when this page is older than the server (after an update): the footer says so, also on a phone where the page notice is hidden. */
  onReload?: (() => void) | undefined;
  agents?: readonly SidebarAgent[]; workingIn?: ReadonlySet<string>; live?: boolean;
  /** Agents asking for help in their browser (B4): their chat gets a "Needs you" tag. */
  helpAgents?: ReadonlySet<string>;
  /** The agent list has loaded: only then can a DM with no agent behind it be told apart (a laid-off agent's history). */
  agentsLoaded?: boolean;
}) {
  const tr = useT();
  const narrow = useNarrowScreen();
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(readCollapsed);
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); if (onQuickSwitch) onQuickSwitch(); else search.current?.focus(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onQuickSwitch]);

  // #1639 [automapal-orcie-frontend]: a search matches the room or chat name, the agent behind a DM and the member a member DM
  // belongs to: a case-insensitive substring (飞书 finds 飞书对接), with no pinyin. Only what is in `conversations` (what this
  // person can see) is searched.
  const q = query.trim();
  const byDm = new Map(agents.map((a) => [a.dmId, a]));
  const agentById = new Map(agents.map((a) => [a.id, a.name]));
  const shown = matchConversations(conversations, query, (c) => [
    c.kind === "owner-dm" ? byDm.get(c.id)?.name : undefined, memberName(c),
    ...(c.kind === "agent-pair" ? (c.memberIds ?? []).map((id) => agentById.get(id)) : []),
  ]);
  // #1639: Pinned rooms come first, in the person's order, and only there (not again under Rooms or Archived). A room this person
  // can no longer see drops out, and the next save leaves it out.
  const roomById = new Map(conversations.filter((c) => c.kind === "room").map((c) => [c.id, c]));
  const pinIds = (pins?.ids ?? []).filter((id) => roomById.has(id));
  const pinSet = new Set(pinIds);
  const shownIds = new Set(shown.map((c) => c.id));
  const pinnedShown = pinIds.flatMap((id) => (shownIds.has(id) ? [roomById.get(id)!] : []));
  const [pinSaid, setPinSaid] = useState("");
  const [menuFor, setMenuFor] = useState<{ id: string; row: HTMLElement } | undefined>(undefined);
  const [dragId, setDragId] = useState<string | undefined>(undefined);
  const [overId, setOverId] = useState<string | undefined>(undefined);
  // The row to focus once the pins have moved it: a pinned or unpinned room changes section (a new element), so wait until it
  // is in the right one before focusing it, then let go.
  const refocus = useRef<{ id: string; pinned: boolean } | undefined>(undefined);
  useEffect(() => {
    const want = refocus.current;
    if (want === undefined || pinSet.has(want.id) !== want.pinned) return;
    refocus.current = undefined;
    document.querySelector<HTMLElement>(`[data-testid="conversation-item"][data-id="${CSS.escape(want.id)}"]`)?.focus();
  });
  const savePins = (next: readonly string[], said: string, focusId?: string) => {
    if (!pins) return;
    setPinSaid(said);
    if (focusId !== undefined) refocus.current = { id: focusId, pinned: next.includes(focusId) };
    pins.onChange(next).catch(() => { refocus.current = undefined; setPinSaid(tr("side.pins.failed")); });
  };
  const setPinned = (c: ConversationView, on: boolean) => {
    if (on && !pinSet.has(c.id) && pinIds.length >= PINS_MAX) { setPinSaid(tr("side.pins.full", { max: PINS_MAX })); return; }
    savePins(on ? [...pinIds.filter((id) => id !== c.id), c.id] : pinIds.filter((id) => id !== c.id), tr(on ? "side.pins.pinned" : "side.pins.unpinned", { title: c.title }), c.id);
  };
  const movedSaid = (c: ConversationView, next: readonly string[]) => tr("side.pins.moved", { title: c.title, pos: next.indexOf(c.id) + 1, count: next.length });
  const moveBy = (c: ConversationView, delta: number) => {
    const next = movePin(pinIds, c.id, delta);
    if (next.join() === pinIds.join()) { setPinSaid(movedSaid(c, next)); return; }
    savePins(next, movedSaid(c, next), c.id);
  };
  // Owner: an archived room isn't listed with the others. The owner alone gets one folded "Archived (N)" link under Rooms;
  // it opens by itself while an archived room is the one open, so the open room is always in the list.
  // #1537 [automapal-orcie-fe-2]: a room that has ended is listed there too, and a search opens the list so it still finds them.
  const archivedRooms = memberView ? [] : shown.filter((c) => inArchivedList(c) && !pinSet.has(c.id));
  const [archivedOpen, setArchivedOpen] = useState(false);
  const archivedShown = archivedOpen || q !== "" || (selectedId !== undefined && archivedRooms.some((c) => c.id === selectedId));
  // "Former agents" starts collapsed, unless one of them has unread messages (so the badges still add up to the title's count);
  // every other section starts open.
  const formerUnread = conversations.some((c) => c.unread > 0 && agentsLoaded && agents.length > 0 && c.kind === "owner-dm" && !byDm.has(c.id));
  const isCollapsed = (c: Record<string, boolean>, id: string) => (id === "section-former" ? (c[id] ?? !formerUnread) : !!c[id]);
  const toggle = (id: string) => setCollapsed((c) => { const next = { ...c, [id]: !isCollapsed(c, id) }; writeCollapsed(next); return next; });
  const total = conversations.filter((c) => countsTowardOwnerUnread(c.kind) && !isEndedRoom(c)).reduce((n, c) => n + c.unread, 0);
  const row = (c: ConversationView, extra: Partial<RowProps> = {}) => (
    <Row key={c.id} c={c} selected={c.id === selectedId} pinned={c.kind === "owner-dm" && c.id === hrDmId} working={workingIn.has(c.id)}
      agent={c.kind === "owner-dm" ? byDm.get(c.id) : undefined} help={c.kind === "owner-dm" && helpAgents.has(byDm.get(c.id)?.id ?? "")} onSelect={onSelect}
      tree={treeOf.get(c.id)} archivedTag={q !== "" && inArchivedList(c)}
      onMenu={pins && c.kind === "room" ? (el) => setMenuFor({ id: c.id, row: el }) : undefined} {...extra} />
  );
  const pinnedRow = (c: ConversationView) => row(c, {
    archivedTag: inArchivedList(c), onMove: (d) => moveBy(c, d),
    drag: { over: overId === c.id && dragId !== c.id, onStart: () => setDragId(c.id), onOver: () => setOverId(c.id), onEnd: () => { setDragId(undefined); setOverId(undefined); },
      onDrop: () => {
        const from = dragId; setDragId(undefined); setOverId(undefined);
        const moving = from === undefined ? undefined : roomById.get(from);
        if (!moving || from === c.id || !pinSet.has(from!)) return;
        const next = movePinTo(pinIds, from!, pinIds.indexOf(c.id));
        savePins(next, movedSaid(moving, next));
      } },
  });
  // A laid-off agent's DM keeps its history (spec 02.4) but is no longer an agent you work with: once the agent list has
  // loaded, a DM with no agent behind it moves to "Former agents", collapsed until opened (commander: the footer said 1 agent
  // while Agents listed 3).
  // An empty list moves nothing: there is always HR once there are agents, so an empty one means not known yet.
  // An agent chat goes there too once either of its agents is gone (commander: "Asker & Teller" stayed under Agent chats).
  const agentIds = new Set(agents.map((a) => a.id));
  const isFormer = (c: ConversationView) => agentsLoaded && agents.length > 0 && (
    (c.kind === "owner-dm" && !byDm.has(c.id)) || (c.kind === "agent-pair" && (c.memberIds ?? []).some((id) => !agentIds.has(id))));
  const former = shown.filter(isFormer);
  // Owner request (2026-12-16): Agents follows the org chart, with a collapse toggle per manager kept in this browser.
  const directAll = pinFirst(shown.filter((c) => c.kind === "owner-dm" && !isFormer(c)), hrDmId);
  const treeAgents = directAll.flatMap((c) => { const a = byDm.get(c.id); return a ? [a] : []; });
  const tree = sidebarTree(treeAgents, hrDmId ? byDm.get(hrDmId)?.id : undefined);
  const anyManager = tree.some((t) => t.under > 0);
  const convOf = new Map(directAll.map((c) => [byDm.get(c.id)?.id ?? "", c]));
  const unreadOf = (id: string) => convOf.get(id)?.unread ?? 0;
  const selectedRow = tree.find((t) => convOf.get(t.agent.id)?.id === selectedId);
  const onPath = new Set(selectedRow ? [selectedRow.agent.id, ...selectedRow.above] : []);
  const treeOf = new Map<string, NonNullable<RowProps["tree"]>>();
  const directShown: ConversationView[] = [];
  for (const t of tree) {
    const c = convOf.get(t.agent.id);
    // QA: a fold never hides a search match, nor the open conversation or the managers above it.
    if (!c || (!q && !onPath.has(t.agent.id) && t.above.some((id) => collapsed[orgCollapseKey(id)]))) continue;
    const key = orgCollapseKey(t.agent.id);
    const unreadUnder = tree.filter((u) => u.above.includes(t.agent.id)).reduce((n, u) => n + unreadOf(u.agent.id), 0);
    treeOf.set(c.id, { depth: t.depth, spacer: anyManager, toggle: t.under > 0
      ? { open: !collapsed[key], under: t.under, unreadUnder, onToggle: () => setCollapsed((x) => { const next = { ...x, [key]: !x[key] }; writeCollapsed(next); return next; }) } : undefined });
    directShown.push(c);
  }
  // A DM whose agent isn't known yet (the agent list still loading) stays listed, after the tree.
  for (const c of directAll) if (!byDm.has(c.id)) directShown.push(c);
  const sections: [string, string, readonly ConversationView[], { label: string; testId: string; onClick: () => void } | undefined][] = [
    ["section-rooms", tr("side.rooms"), shown.filter((c) => c.kind === "room" && !pinSet.has(c.id) && !(memberView ? isArchivedRoom(c) : inArchivedList(c))), onNewRoom ? { label: tr("gs.room.action"), testId: "new-room", onClick: onNewRoom } : undefined],
    // A member's DMs are their own section ("Agents", below); the owner's empty one would be a second "Agents" heading.
    ...(memberView && shown.some((c) => c.kind === "member-dm") ? [] : [["section-direct", tr("side.agents"), directShown, onNewAgent ? { label: tr("side.hireAgent"), testId: "new-agent", onClick: onNewAgent } : undefined] as [string, string, readonly ConversationView[], { label: string; testId: string; onClick: () => void } | undefined]]),
    // #194 [automapal-orcie-frontend]: a member has no empty "Agent chats" (a heading and toggle over an empty list, with nothing to say).
    ...(memberView && !shown.some((c) => c.kind === "agent-pair" && !isFormer(c)) ? [] : [["section-agent-chats", tr("side.agentChats"), shown.filter((c) => c.kind === "agent-pair" && !isFormer(c)), undefined] as [string, string, readonly ConversationView[], undefined]]),
    // D116: a member's own DMs with the agents they were let message; the owners see every member's, apart from their own DMs.
    ...(shown.some((c) => c.kind === "member-dm") ? [[memberView ? "section-member-direct" : "section-member-chats", memberView ? tr("side.agents") : tr("side.memberChats"), shown.filter((c) => c.kind === "member-dm"), undefined] as [string, string, readonly ConversationView[], undefined]] : []),
    ...(former.length > 0 ? [["section-former", tr("side.former"), former, undefined] as [string, string, readonly ConversationView[], undefined]] : []),
  ];
  return (
    <div className="sidebar" data-testid="conversation-list" role={narrow ? "main" : "navigation"} aria-label={narrow ? tr("side.home") : tr("side.aria")}>
      {narrow ? <h1 className="sr-only">{tr("side.home")}</h1> : null}
      <div className="sidebar-head">
        <div className="workspace-row">
          <p className="workspace"><Logo />Orcie{version ? <span className="workspace-version" data-testid="top-version" title={versionText(version)}>{version.version === "dev" ? `dev ${version.build ?? ""}`.trim() : version.version}</span> : null}</p>
          {onNewAgent ? <button type="button" className="ws-btn" data-testid="hire-top" title={tr("side.hire.title")} onClick={onNewAgent}><Icon name="plus" />{tr("side.hire")}</button> : null}
        </div>
        {phoneNotice ? <div className="phone-notice">{phoneNotice}</div> : null}
        <input ref={search} className="search" data-testid="sidebar-search" type="search" placeholder={searchHint()} aria-label={tr("side.search.aria")} value={query} onChange={(e) => setQuery(e.target.value)}
          // #1639 [automapal-orcie-frontend]: Enter opens the first match (in the order listed: Pinned, then each open section, then
          // Archived); Esc clears the box.
          onKeyDown={(e) => {
            if (e.key === "Escape" && query !== "") { e.preventDefault(); e.stopPropagation(); setQuery(""); }
            else if (e.key === "Enter" && q !== "") {
              const first = [isCollapsed(collapsed, "section-pinned") ? [] : pinnedShown, ...sections.filter(([id]) => !isCollapsed(collapsed, id)).map(([, , items]) => items), archivedRooms].find((l) => l.length > 0)?.[0];
              if (first) { e.preventDefault(); setQuery(""); onSelect(first); }
            }
          }}
          onFocus={(e) => { if (onQuickSwitch && touchFirst()) { e.currentTarget.blur(); onQuickSwitch(); } }} />
        {/* #194 [automapal-orcie-frontend]: a search that finds nothing is said, not only shown under each heading. */}
        <p className="sr-only" role="status" data-testid="sidebar-search-status">{q && archivedRooms.length === 0 && pinnedShown.length === 0 && sections.every(([, , items]) => items.length === 0) ? tr("side.noMatches") : ""}</p>
        <p className="sr-only" role="status" data-testid="sidebar-pins-status">{pinSaid}</p>
      </div>
      <div className="sidebar-sections">
        <ul className="side-nav" aria-label={tr("side.pages")}>
          {onOpenHome ? <NavRow icon="home" label={tr("side.home")} testId="open-home" current={!!homeOpen} onClick={onOpenHome} hint={tr("side.home.hint")} /> : null}
          {getStarted && getStarted.done < getStarted.total ? <NavRow icon="home" label={tr("side.getStarted", { done: getStarted.done, total: getStarted.total })} testId="gs-phone" className="phone-only" attention onClick={getStarted.onOpen} /> : null}
          {onOpenNeeds ? (
            <NavRow icon="bell" label={tr("gs.tip.needs.name")} testId="open-needs" current={!!needsOpen} onClick={onOpenNeeds} alert={needsCount > 0}
              hint={needsCount > 0 ? tr("side.needs.waiting", { count: needsCount }) : tr("side.needs.hint")}
              // #285 [automapal-orcie-fe-3]: named by its own text, so the visible "Needs you" is in the name (voice control): the
              // badge is hidden from screen readers and the full count is said by hidden text instead ("Needs you, 3 waiting").
              badge={needsCount > 0 ? <><span className="badge alert" data-testid="needs-count" aria-hidden="true">{needsCount > 99 ? "99+" : needsCount}</span><span className="sr-only">{tr("side.needs.waitingSr", { count: needsCount })}</span></> : undefined} />
          ) : null}
          {onOpenReminders ? <NavRow icon="clock" label={tr("side.reminders")} testId="open-reminders" current={!!remindersOpen} onClick={onOpenReminders} ariaLabel={tr("agent.menu.reminders")} hint={tr("side.reminders.hint")} /> : null}
          {onOpenAgents ? <NavRow icon="people" label={tr("side.agents")} testId="open-agents" current={!!agentsOpen} onClick={onOpenAgents} hint={tr("side.agents.hint")} /> : null}
          {onOpenTasks ? <NavRow icon="list" label={tr("side.tasks")} testId="open-tasks" current={!!tasksOpen} onClick={onOpenTasks} hint={tr("side.tasks.hint")} /> : null}
          {onOpenOrg ? <NavRow icon="org" label={tr("side.org")} testId="open-org" current={!!orgOpen} onClick={onOpenOrg} hint={tr("side.org.hint")} /> : null}
          {onOpenPasswords ? <NavRow icon="key" label={tr("side.passwords")} testId="open-passwords" current={!!passwordsOpen} onClick={onOpenPasswords} hint={tr("side.passwords.hint")} /> : null}
          {onOpenPage && !noPeople ? <NavRow icon="people" label={tr("side.people")} testId="open-people" current={page === "people"} onClick={() => onOpenPage("people")} ariaLabel={tr("side.people.aria")} hint={tr("side.people.hint")} /> : null}
          {onOpenAudit ? <NavRow icon="list" label={tr("side.audit")} testId="open-audit" current={!!auditOpen} onClick={onOpenAudit} hint={tr("side.audit.hint")} /> : null}
          {onOpenPage ? <NavRow icon="gear" label={tr("side.settings")} testId="open-settings" current={page === "settings"} onClick={() => onOpenPage("settings")} hint={tr(memberView ? "side.settings.memberHint" : "side.settings.hint")} /> : null}
          {onSetUpTwoFactor ? <NavRow icon="shield" label={tr("gs.twofa.action")} testId="twofa-setup" onClick={onSetUpTwoFactor} attention hint={tr("side.twofa.hint")} /> : null}
        </ul>
        {pinnedShown.length > 0 ? (
          <Section id="section-pinned" label={tr("side.pinned")} items={pinnedShown} collapsed={isCollapsed(collapsed, "section-pinned")} onToggle={() => toggle("section-pinned")} render={pinnedRow} />
        ) : null}
        {sections.map(([id, label, items, add]) => (
          <Section key={id} id={id} label={label} items={items} collapsed={isCollapsed(collapsed, id)} onToggle={() => toggle(id)} render={(c) => row(c)} add={add}
            empty={q ? (items.length === 0 ? tr("side.noMatches") : undefined) : (memberView ? memberEmpty(id) : emptyText(id))}
            extra={id === "section-direct" && onAddExternal ? { label: tr("side.addExternal"), testId: "external-add", onClick: onAddExternal } : undefined}
            after={id === "section-rooms" && archivedRooms.length > 0 ? (
              <div className="archived-rooms" data-testid="archived-rooms">
                <button type="button" className="section-extra" data-testid="archived-toggle" aria-expanded={archivedShown} onClick={() => setArchivedOpen((o) => !o)}>
                  {tr("side.archived", { count: archivedRooms.length })}
                </button>
                {archivedShown ? <ul data-testid="archived-list">{archivedRooms.map((c) => row(c))}</ul> : null}
              </div>
            ) : null} />
        ))}
        {sharedWithMe}
      </div>
      {menuFor && roomById.has(menuFor.id) ? (
        <RowMenu c={roomById.get(menuFor.id)!} row={menuFor.row} pinned={pinSet.has(menuFor.id)} index={pinIds.indexOf(menuFor.id)} count={pinIds.length}
          onClose={() => setMenuFor(undefined)} onPin={(c, on) => setPinned(c, on)} onMove={(c, d) => moveBy(c, d)} />
      ) : null}
      <p className="sidebar-footer" data-testid="sidebar-footer">
        {/* A member gets no agent list, so their line counts the agents shared with them (commander's nit on #166). */}
        <span>{memberView ? memberFooter(shown.filter((c) => c.kind === "member-dm").length, live) : footerStatus(agents, live)}</span>
        {total > 0 ? <span className="unread-total"> · <span data-testid="unread-total">{total}</span>{tr("side.unread")}</span> : <span className="unread-total" hidden><span data-testid="unread-total">0</span></span>}
        {onReload ? <button type="button" className="update-line" data-testid="update-line" title={tr("side.update.title")} onClick={onReload}>{tr("side.update")}</button> : null}
      </p>
      <div className="sidebar-tools" role="toolbar" aria-label={tr("side.tools")}>
        {pauseControl ?? <span />}
        <AccountMenu onSignOut={onSignOut} version={version} me={me} switcher={switcher} onChangePassword={onChangePassword} />
      </div>
    </div>
  );
}

/** A page in the sidebar list: an icon and its name, always visible (no hover needed, so it reads the same on a phone). */
function NavRow({ icon, label, testId, current, onClick, hint, ariaLabel, badge, alert, attention, className }: {
  icon: IconName; label: string; testId: string; current?: boolean; onClick: () => void; hint?: string; ariaLabel?: string; className?: string;
  badge?: ReactElement | undefined; alert?: boolean; attention?: boolean;
}) {
  return (
    <li className={className}>
      <button type="button" className={`row nav-row${alert ? " alert" : ""}${attention ? " attention" : ""}`} data-testid={testId} title={hint} aria-label={ariaLabel}
        aria-current={current ? "page" : undefined} onClick={onClick}>
        {/* #282 [automapal-orcie-fe-2], #285 [automapal-orcie-fe-3]: the only badge (Needs you) has no aria-label: the row is
          named by its own text, the badge is aria-hidden and sr-only text says the count once ("Needs you, 1 waiting"), so the
          visible words are in the name (axe label-content-name-mismatch) without a separating space doubling the count. */}
        <Icon name={icon} /><span className="title">{label}</span>{badge ?? null}
      </button>
    </li>
  );
}

/** The account button at the bottom of the sidebar: the sidebar theme and Sign out, as named rows in a menu. */
function AccountMenu({ onSignOut, version, me, switcher, onChangePassword }: { onSignOut?: (() => void) | undefined; version?: AppVersion | undefined; me?: AccountView["me"]; switcher?: SwitcherProps | undefined; onChangePassword?: ((current: string, next: string) => Promise<void>) | undefined }) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const [pw, setPw] = useState(false);
  const [held, setHeld] = useState<HeldSession[] | undefined>(undefined);
  const [switchNote, setSwitchNote] = useState<string | undefined>(undefined);
  const [switching, setSwitching] = useState<string | undefined>(undefined);
  // #450 [automapal-orcie-fe-4]: a second press before the first switch is back sends nothing, even before the re-render; the
  // buttons stay focusable (aria-disabled) and a status line names the account. The ended account's button goes away, so focus
  // moves to the note that says why instead of being dropped on the page.
  const switchingRef = useRef(false);
  const note = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (switchNote) note.current?.focus(); }, [switchNote]);
  useEffect(() => {
    if (!open || !switcher) return;
    let live = true;
    setSwitchNote(undefined);
    switcher.load().then((h) => { if (live) setHeld(h); }, () => { if (live) setHeld(undefined); });
    return () => { live = false; };
  }, [open, switcher]);
  const switchTo = (h: HeldSession) => {
    const slot = h.slot;
    if (!switcher || switchingRef.current) return;
    switchingRef.current = true;
    setSwitching(heldLabel(h)); setSwitchNote(undefined);
    switcher.onSwitch(slot).catch(() => {
      setSwitchNote(t("side.switch.ended"));
      // Lead (D94): the ended account leaves the held list at once, even if a reread still names it.
      setHeld((h) => h?.filter((x) => x.slot !== slot));
      void switcher.load().then((h) => setHeld(h.filter((x) => x.slot !== slot)), () => undefined);
    }).finally(() => { switchingRef.current = false; setSwitching(undefined); });
  };
  const others = (held ?? []).filter((h) => !h.current);
  // Only the owner adds a second (member) account; the member slot is the only one Google can add to.
  const canAdd = switcher && held !== undefined && me?.role === "owner" && !held.some((h) => h.slot === "member");
  const [current, setCurrent] = useState<ThemeId>(savedTheme);
  const themeHeading = useId();
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) { setPw(false); return; }
    const close = (e: MouseEvent | TouchEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    // Esc closes the menu and puts focus back on the button, so a keyboard user is where they started.
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); button.current?.focus(); } };
    document.addEventListener("mousedown", close); document.addEventListener("touchstart", close); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("touchstart", close); document.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <div className="more-wrap" ref={box}>
      <button ref={button} type="button" className="side-btn account-btn" data-testid="tools-more" aria-label={tr("side.account.aria")}
        aria-controls="tools-more-list" aria-expanded={open} onClick={() => setOpen((o) => !o)}><Icon name="person" /><span>{tr("gs.tip.colours.name")}</span><Icon name="caret" /></button>
      {open ? (
        <div className="more-menu" id="tools-more-list" aria-label={tr("gs.tip.colours.name")} data-testid="tools-more-menu">
          {me ? <div className="more-who" data-testid="signed-in-as">{signedInLine(me)}</div> : null}
          {others.map((h) => (
            <button key={h.slot} type="button" data-testid={`more-switch-${h.slot}`} aria-disabled={switching !== undefined || undefined} onClick={() => switchTo(h)}><Icon name="person" />{tr("side.switchTo", { name: heldLabel(h) })}</button>
          ))}
          {canAdd ? <a className="more-link" data-testid="more-add-account" href={addAccountUrl("member", switcher.returnPath())}><Icon name="person" />{tr("side.addAccount")}</a> : null}
          {switchNote ? <p ref={note} tabIndex={-1} className="more-note error" role="alert" data-testid="more-switch-note">{switchNote}</p> : null}
          {switcher ? <p className="sr-only" role="status" data-testid="more-switch-status">{switching ? tr("side.switching", { name: switching }) : ""}</p> : null}
          <div className="more-heading" id={themeHeading}>{tr("side.colours")}</div>
          <div className="themes-grid" role="group" aria-labelledby={themeHeading} data-testid="more-theme">
            {THEMES.map((t) => (
              <button key={t.id} type="button" className={`sw sw-${t.id}${t.id === current ? " on" : ""}`} title={tr(`side.theme.${t.id}`)} aria-label={tr(`side.theme.${t.id}`)}
                aria-pressed={t.id === current} data-testid="more-theme-option" onClick={() => { applyTheme(t.id, true); setCurrent(t.id); }} />
            ))}
          </div>
          <div className="themes-name">{tr(`side.theme.${current}`)}</div>
          {onChangePassword ? (pw ? <ChangePassword api={{ changePassword: onChangePassword }} />
            : <button type="button" data-testid="more-change-password" onClick={() => setPw(true)}><Icon name="person" />{tr("side.changePassword")}</button>) : null}
          {onSignOut ? <button type="button" data-testid="more-sign-out" onClick={() => { setOpen(false); onSignOut(); }}><Icon name="signout" />{tr("side.signOut")}</button> : null}
          {version ? <div className="more-version" data-testid="app-version">{versionText(version)}</div> : null}
        </div>
      ) : null}
    </div>
  );
}

/** A member's footer line: how many agents they can message (their own DMs), or that the page is reconnecting. */
export function memberFooter(dms: number, live: boolean): string {
  if (!live) return t("side.reconnecting");
  return dms === 0 ? t("side.member.none") : t("side.member.shared", { count: dms });
}

/** What an empty section says, so a new owner knows what will appear there. */
const EMPTY_KEY: Readonly<Record<string, TKey>> = { "section-rooms": "side.empty.rooms", "section-direct": "side.empty.agents", "section-agent-chats": "side.empty.agentChats" };
const emptyText = (id: string): string | undefined => (EMPTY_KEY[id] ? t(EMPTY_KEY[id]!) : undefined);

/** The same for a member: nothing to hire or create, only what the owner has shared. */
const MEMBER_EMPTY_KEY: Readonly<Record<string, TKey>> = { "section-rooms": "side.memberEmpty.rooms", "section-direct": "side.memberEmpty.agents" };
const memberEmpty = (id: string): string | undefined => (MEMBER_EMPTY_KEY[id] ? t(MEMBER_EMPTY_KEY[id]!) : undefined);

/** On a phone there is no Ctrl+K, so tapping the search box opens the quick switcher (U9). */
function touchFirst(): boolean {
  try { return window.matchMedia?.("(pointer: coarse)").matches === true; } catch { return false; }
}
/** No keyboard shortcut hint on a touch screen or a phone-width window. */
function searchHint(): string {
  try { return touchFirst() || window.matchMedia?.("(max-width: 640px)").matches === true ? t("side.search") : t("side.search.ctrlK"); } catch { return t("side.search.ctrlK"); }
}
