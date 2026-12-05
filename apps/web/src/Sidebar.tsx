import { useEffect, useRef, useState, type ReactElement } from "react";
import { Avatar } from "./Avatar";
import { countsTowardOwnerUnread, type AgentStatus, type ConversationView } from "./contract";
import { externalPresence, footerStatus, uiStatus } from "./status";
import { Icon, Logo, type IconName } from "./Icons";
import { applyTheme, savedTheme, THEMES, type ThemeId } from "./themes";

export interface SidebarAgent {
  readonly id: string; readonly name: string; readonly status: AgentStatus | string; readonly dmId: string;
  readonly model: string; readonly role: string; readonly profile?: { readonly role: string };
  /** X: "external" agents get an EXTERNAL tag. */
  readonly kind?: string;
  readonly lastSeenAt?: string | undefined;
}

const COLLAPSE_KEY = "orcie.sidebar.collapsed";
function readCollapsed(): Record<string, boolean> {
  try { const v = JSON.parse(window.localStorage.getItem(COLLAPSE_KEY) ?? "{}"); return v && typeof v === "object" ? v : {}; } catch { return {}; }
}
function writeCollapsed(v: Record<string, boolean>) {
  try { window.localStorage.setItem(COLLAPSE_KEY, JSON.stringify(v)); } catch { /* storage may be unavailable */ }
}

interface RowProps {
  c: ConversationView; selected: boolean; pinned: boolean; working: boolean; agent: SidebarAgent | undefined;
  onSelect: (c: ConversationView) => void;
}
function Row({ c, selected, pinned, working, agent, onSelect }: RowProps) {
  const preview = (c as { lastPreview?: unknown }).lastPreview;
  return (
    <li>
      <button type="button" className="row" data-testid="conversation-item" data-id={c.id}
        aria-current={selected ? "page" : undefined} data-pinned={pinned ? "true" : undefined}
        data-unread={c.unread > 0 ? "true" : undefined} data-working={working ? "true" : undefined}
        title={[agent?.profile?.role, typeof preview === "string" ? preview : undefined].filter(Boolean).join(" · ") || undefined} onClick={() => onSelect(c)}>
        {c.kind === "room" ? <span className="room-mark" aria-hidden="true">#</span>
          : <Avatar name={agent?.name ?? c.title} size="sm" status={agent ? (working ? "working" : agent.kind === "external" ? externalPresence(agent.lastSeenAt, Date.now(), () => "").dot : uiStatus(agent.status)) : undefined} />}
        <span className="title">{c.title}</span>
        {pinned ? <span className="tag">HR</span> : null}
        {agent?.kind === "external" ? <span className="tag external-tag" data-testid="external-tag" title="Runs on another machine and connects with a token">External</span> : null}
        {working && c.kind !== "owner-dm" ? <span className="live" aria-label="working" /> : null}
        {c.unread > 0 ? <span className="badge">{c.unread}</span> : null}
      </button>
    </li>
  );
}

function Section({ id, label, items, collapsed, onToggle, render, add, extra }: {
  id: string; label: string; items: readonly ConversationView[]; collapsed: boolean; onToggle: () => void;
  render: (c: ConversationView) => ReactElement;
  /** The small + at the right of the heading (shown on hover, always on touch). */
  add?: { label: string; testId: string; onClick: () => void } | undefined;
  /** A text link under the list, for a second way to add (X: external agents). */
  extra?: { label: string; testId: string; onClick: () => void } | undefined;
}) {
  return (
    <section data-testid={id} aria-label={label} className="side-section">
      <div className="section-head">
        <button type="button" className="section-toggle" data-testid={`toggle-${id}`} aria-expanded={!collapsed} onClick={onToggle}>
          <span className="caret" aria-hidden="true">{collapsed ? "▸" : "▾"}</span>{label}
        </button>
        {add ? <button type="button" className="section-add" data-testid={add.testId} title={add.label} aria-label={add.label} onClick={add.onClick}>+</button> : null}
      </div>
      {collapsed ? null : <ul>{items.map(render)}</ul>}
      {!collapsed && extra ? <button type="button" className="section-extra" data-testid={extra.testId} onClick={extra.onClick}>{extra.label}</button> : null}
    </section>
  );
}

// The HR direct message goes first. Only a direct message can be pinned.
function pinFirst(items: readonly ConversationView[], id: string | undefined): readonly ConversationView[] {
  if (id === undefined) return items;
  const hit = items.find((c) => c.id === id);
  return hit ? [hit, ...items.filter((c) => c.id !== id)] : items;
}

export function Sidebar({ conversations, selectedId, onSelect, onNewAgent, onNewRoom, hrDmId, agents = [], workingIn = new Set<string>(), live = true, onSetUpTwoFactor, onOpenPage, page, onSignOut, onOpenOrg, orgOpen, onOpenAudit, auditOpen, onOpenReminders, remindersOpen, pauseControl, onQuickSwitch, onOpenNeeds, needsOpen, needsCount = 0, onAddExternal }: {
  conversations: readonly ConversationView[]; selectedId: string | undefined; onSelect: (c: ConversationView) => void;
  onNewAgent?: () => void; onNewRoom?: () => void; hrDmId?: string | undefined; onSetUpTwoFactor?: (() => void) | undefined;
  /** Owner only: the People and Settings pages. */
  onOpenPage?: ((page: "people" | "settings") => void) | undefined; page?: "people" | "settings" | undefined;
  onSignOut?: (() => void) | undefined;
  /** The org chart page (U3). */
  onOpenOrg?: (() => void) | undefined; orgOpen?: boolean;
  /** Owner only: the audit log page (U11). */
  onOpenAudit?: (() => void) | undefined; auditOpen?: boolean;
  /** Owner only: reminders and promises (U7). */
  onOpenReminders?: (() => void) | undefined; remindersOpen?: boolean;
  /** Owner only: Pause all (U8), first in the footer tools. */
  pauseControl?: ReactElement | undefined;
  /** Owner only: the Needs you bell (U6) with the open count. */
  onOpenNeeds?: (() => void) | undefined; needsOpen?: boolean; needsCount?: number;
  /** U9: Ctrl+K opens the quick switcher instead of focusing the filter box. */
  onQuickSwitch?: (() => void) | undefined;
  /** X (owner): add an agent that runs on another machine. Not a hire, so it is not the Agents "+". */
  onAddExternal?: (() => void) | undefined;
  agents?: readonly SidebarAgent[]; workingIn?: ReadonlySet<string>; live?: boolean;
}) {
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
  const toggle = (id: string) => setCollapsed((c) => { const next = { ...c, [id]: !c[id] }; writeCollapsed(next); return next; });

  const q = query.trim().toLowerCase();
  const shown = q ? conversations.filter((c) => c.title.toLowerCase().includes(q)) : conversations;
  const byDm = new Map(agents.map((a) => [a.dmId, a]));
  const total = conversations.filter((c) => countsTowardOwnerUnread(c.kind)).reduce((n, c) => n + c.unread, 0);
  const row = (c: ConversationView) => (
    <Row key={c.id} c={c} selected={c.id === selectedId} pinned={c.kind === "owner-dm" && c.id === hrDmId} working={workingIn.has(c.id)}
      agent={c.kind === "owner-dm" ? byDm.get(c.id) : undefined} onSelect={onSelect} />
  );
  const sections: [string, string, readonly ConversationView[], { label: string; testId: string; onClick: () => void } | undefined][] = [
    ["section-rooms", "Rooms", shown.filter((c) => c.kind === "room"), onNewRoom ? { label: "Create a room", testId: "new-room", onClick: onNewRoom } : undefined],
    ["section-direct", "Agents", pinFirst(shown.filter((c) => c.kind === "owner-dm"), hrDmId), onNewAgent ? { label: "Hire an agent", testId: "new-agent", onClick: onNewAgent } : undefined],
    ["section-agent-chats", "Agent chats", shown.filter((c) => c.kind === "agent-pair"), undefined],
  ];
  return (
    <nav className="sidebar" data-testid="conversation-list" aria-label="Conversations">
      <div className="sidebar-head">
        <div className="workspace-row">
          <p className="workspace"><Logo />Orcie</p>
          {onOpenOrg ? <button type="button" className="ws-btn icon-only org-button" data-testid="open-org" title="Org chart of all agents" aria-label="Org chart" aria-current={orgOpen ? "page" : undefined} onClick={onOpenOrg}><Icon name="org" /></button> : null}
          {onNewAgent ? <button type="button" className="ws-btn" data-testid="hire-top" title="Hire a new agent through HR" onClick={onNewAgent}><Icon name="plus" />Hire</button> : null}
        </div>
        <input ref={search} className="search" data-testid="sidebar-search" type="search" placeholder="Search (Ctrl+K)" aria-label="Search conversations" value={query} onChange={(e) => setQuery(e.target.value)}
          onFocus={(e) => { if (onQuickSwitch && touchFirst()) { e.currentTarget.blur(); onQuickSwitch(); } }} />
      </div>
      <div className="sidebar-sections">
        {sections.map(([id, label, items, add]) => (
          <Section key={id} id={id} label={label} items={items} collapsed={!!collapsed[id]} onToggle={() => toggle(id)} render={row} add={add}
            extra={id === "section-direct" && onAddExternal ? { label: "+ Add an external agent", testId: "external-add", onClick: onAddExternal } : undefined} />
        ))}
      </div>
      <p className="sidebar-footer" data-testid="sidebar-footer">
        <span>{footerStatus(agents, live)}</span>
        {total > 0 ? <span className="unread-total"> · <span data-testid="unread-total">{total}</span> unread</span> : <span className="unread-total" hidden><span data-testid="unread-total">0</span></span>}
      </p>
      <div className="sidebar-tools" role="toolbar" aria-label="Workspace tools">
          {onOpenNeeds ? (
            <button type="button" className={`icon-tool needs-bell${needsCount > 0 ? " alert" : ""}`} data-testid="open-needs" aria-current={needsOpen ? "page" : undefined}
              title={needsCount > 0 ? `${needsCount} ${needsCount === 1 ? "request needs" : "requests need"} you` : "Needs you: requests from agents (nothing waiting)"}
              aria-label={needsCount > 0 ? `Needs you, ${needsCount} waiting` : "Needs you"} onClick={onOpenNeeds}>
              <Icon name="bell" />{needsCount > 0 ? <span className="bell-count" data-testid="needs-count">{needsCount > 99 ? "99+" : needsCount}</span> : null}
            </button>
          ) : null}
          {pauseControl ?? null}
          {onOpenPage ? <IconButton icon="people" label="People and access" testId="open-people" current={page === "people"} onClick={() => onOpenPage("people")} /> : null}
          {onOpenReminders ? <IconButton icon="clock" label="Reminders and promises" testId="open-reminders" extra="tool-extra" current={!!remindersOpen} onClick={onOpenReminders} /> : null}
          {onOpenAudit ? <IconButton icon="list" label="Audit log" testId="open-audit" extra="tool-extra" current={!!auditOpen} onClick={onOpenAudit} /> : null}
          {onOpenPage ? <IconButton icon="gear" label="Settings" testId="open-settings" current={page === "settings"} onClick={() => onOpenPage("settings")} /> : null}
          {onSetUpTwoFactor ? <IconButton icon="shield" label="Set up two-factor" testId="twofa-setup" extra="twofa-setup attention tool-extra" onClick={onSetUpTwoFactor} /> : null}
          <ThemePicker />
          {onSignOut ? <IconButton icon="signout" label="Sign out" testId="sign-out" extra="tool-extra" onClick={onSignOut} /> : null}
          <MoreTools onOpenReminders={onOpenReminders} onOpenAudit={onOpenAudit} onSetUpTwoFactor={onSetUpTwoFactor} onSignOut={onSignOut} />
      </div>
    </nav>
  );
}

/** A footer tool: an icon with its name as tooltip and accessible name (L1, as the earlier Orcie footer). */
export function IconButton({ icon, label, testId, current, extra, onClick }: { icon: IconName; label: string; testId: string; current?: boolean; extra?: string; onClick: () => void }) {
  return (
    <button type="button" className={`icon-tool${extra ? ` ${extra}` : ""}`} data-testid={testId} title={label} aria-label={label} aria-current={current ? "page" : undefined} onClick={onClick}>
      <Icon name={icon} />
    </button>
  );
}

/** The sidebar colour picker in the footer (U1): eight palettes, saved in this browser. */
function ThemePicker() {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState<ThemeId>(savedTheme);
  const [hovered, setHovered] = useState<string | undefined>(undefined);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <div className="theme-picker tool-extra" ref={box}>
      <button type="button" className="icon-tool" data-testid="theme-button" title="Change theme" aria-label="Change theme" aria-expanded={open} onClick={() => setOpen((o) => !o)}><Icon name="palette" /></button>
      {open ? (
        <div className="themes" role="dialog" aria-label="Sidebar theme" data-testid="theme-menu">
          <h4>Sidebar theme</h4>
          <div className="themes-grid">
            {THEMES.map((t) => (
              <button key={t.id} type="button" className={`sw sw-${t.id}${t.id === current ? " on" : ""}`} title={t.name} aria-label={t.name}
                aria-pressed={t.id === current} data-testid="theme-option"
                onMouseEnter={() => setHovered(t.name)} onFocus={() => setHovered(t.name)}
                onClick={() => { applyTheme(t.id, true); setCurrent(t.id); }} />
            ))}
          </div>
          <div className="themes-name">{hovered ?? THEMES.find((t) => t.id === current)?.name}</div>
        </div>
      ) : null}
    </div>
  );
}

/** On a phone (D-phone, QA screen check) the footer keeps the bell and the four most used tools; the rest are here, as 44 px rows
 * with their names. Hidden on wider screens, where every tool has room in the row. */
function MoreTools({ onOpenReminders, onOpenAudit, onSetUpTwoFactor, onSignOut }: { onOpenReminders?: (() => void) | undefined; onOpenAudit?: (() => void) | undefined; onSetUpTwoFactor?: (() => void) | undefined; onSignOut?: (() => void) | undefined }) {
  const [open, setOpen] = useState(false);
  const [themes, setThemes] = useState(false);
  const [current, setCurrent] = useState<ThemeId>(savedTheme);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) { setThemes(false); return; }
    const close = (e: MouseEvent | TouchEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    // Esc closes the menu and puts focus back on ⋯, so a keyboard user is where they started.
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); button.current?.focus(); } };
    document.addEventListener("mousedown", close); document.addEventListener("touchstart", close); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("touchstart", close); document.removeEventListener("keydown", esc); };
  }, [open]);
  const pick = (f?: () => void) => () => { setOpen(false); f?.(); };
  return (
    <div className="more-wrap" ref={box}>
      <button ref={button} type="button" className={`icon-tool tool-more${onSetUpTwoFactor ? " attention" : ""}`} data-testid="tools-more" title="More" aria-label="More tools"
        aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}><Icon name="more" /></button>
      {open ? (
        <div className="more-menu" role="menu" aria-label="More tools" data-testid="tools-more-menu">
          {onOpenReminders ? <button type="button" role="menuitem" data-testid="more-reminders" onClick={pick(onOpenReminders)}><Icon name="clock" />Reminders and promises</button> : null}
          {onOpenAudit ? <button type="button" role="menuitem" data-testid="more-audit" onClick={pick(onOpenAudit)}><Icon name="list" />Audit log</button> : null}
          {onSetUpTwoFactor ? <button type="button" role="menuitem" className="attention" data-testid="more-twofa" onClick={pick(onSetUpTwoFactor)}><Icon name="shield" />Set up two-factor</button> : null}
          <button type="button" role="menuitem" data-testid="more-theme" aria-expanded={themes} onClick={() => setThemes((t) => !t)}><Icon name="palette" />Sidebar theme</button>
          {themes ? (
            <div className="themes-grid" role="group" aria-label="Sidebar theme">
              {THEMES.map((t) => (
                <button key={t.id} type="button" className={`sw sw-${t.id}${t.id === current ? " on" : ""}`} title={t.name} aria-label={t.name}
                  aria-pressed={t.id === current} data-testid="more-theme-option" onClick={() => { applyTheme(t.id, true); setCurrent(t.id); }} />
              ))}
            </div>
          ) : null}
          {onSignOut ? <button type="button" role="menuitem" data-testid="more-sign-out" onClick={pick(onSignOut)}><Icon name="signout" />Sign out</button> : null}
        </div>
      ) : null}
    </div>
  );
}

/** On a phone there is no Ctrl+K, so tapping the search box opens the quick switcher (U9). */
function touchFirst(): boolean {
  try { return window.matchMedia?.("(pointer: coarse)").matches === true; } catch { return false; }
}
