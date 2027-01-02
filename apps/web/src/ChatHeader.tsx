import { ApiError } from "./api";
import { browserProblem } from "./browser-status";
import type { AgentBrowserStatus } from "./contract";
import { CLAUDE_MODEL_VERSION } from "./contract"; // the version each Claude alias resolves to
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { HeaderNoteContext, type HeaderNote } from "./headerNote";
import { Avatar, StatusDot } from "./Avatar";
import { Icon } from "./Icons";
import { externalPresence, isBusy, remoteActivityText, uiStatus } from "./status";
import { ago } from "./relativeTime";
import { TRUST_TEXT } from "./RoomControls";
import { roomPurpose } from "./roomPurpose";
import { closeOnEscape } from "./detailsEscape";
import { t, useT } from "./i18n";
import type { AgentStatus, ConversationView } from "./contract";
/** A title this short (in characters) is narrower than the name's 5ch minimum; it keeps its own width (styles.css .short). */
const SHORT_TITLE = 5;

export interface HeaderAgent { readonly name: string; readonly status: AgentStatus | string; readonly model: string; readonly profile?: { readonly role: string }; readonly web?: boolean }


// Conversation header (design §3): title, then a status line that says what the agents are doing.
/** The one thing a member needs from the subtitle: who answers them. */
function answerLine(agents: readonly { name: string; answersYou: boolean }[]): string {
  const a = agents.filter((x) => x.answersYou).map((x) => x.name);
  if (a.length === 0) return t("header.answers.none");
  if (a.length === 1) return t("header.answers.one", { name: a[0]! });
  if (a.length === 2) return t("header.answers.two", { a: a[0]!, b: a[1]! });
  return t("header.answers.many", { count: a.length });
}

export function ChatHeader({ conversation, agent, working, workingNames = [], resources, onBack, onStop, stopping = false, members, onEditProfile, onManagedProfile, onEditMemberProfile, roomControls, channelBadge, agentMenu, onOpenSettings, browserButton, isOwner = false, roster, managerAdd, providerOff, pairNames, chatRoom }: {
  /** D125: a member who manages agents may add one of them to this room (the server decides; the refusal is shown here). */
  managerAdd?: { readonly agents: readonly { id: string; name: string }[]; readonly onAdd: (agentId: string) => Promise<void> } | undefined;
  conversation: ConversationView; agent?: HeaderAgent | undefined; working: boolean; workingNames?: readonly string[];
  /** Only the owner sees why a browser is off (it describes the host's set-up, and only the owner can act on it); members see the Browser tag. */
  isOwner?: boolean;
  /** A member's view of a room: who is in it (by name only) and which agents answer them. The server filters; this only shows it. */
  roster?: { people: readonly { name: string; you?: true }[]; agents: readonly { name: string; answersYou: boolean; id?: string | undefined }[] };
  resources?: string | undefined; onBack?: () => void; onStop?: () => void; stopping?: boolean;
  /** C3 #359: a remote member (`remote`) may carry the tool label of its shared state; local members never show it. */
  members?: readonly { id?: string; name: string; status: AgentStatus | string; role?: string; remote?: boolean; tool?: string }[];
  /** Owner only: opens a room member's profile editor. */
  onEditMemberProfile?: ((agentId: string) => void) | undefined;
  /** Owner only: opens the agent's profile editor (DMs). */
  onEditProfile?: (() => void) | undefined;
  /** #1324 [automapal-orcie-fe-2]: a member's DM with an agent they manage (D125) opens its history, proposals and runbooks. */
  onManagedProfile?: (() => void) | undefined;
  /** Owner only: the name of the DM agent's AI provider when it isn't signed in here ("OpenAI"), from the providers list,
   * so the header says so before a turn is refused (owner's report: an OpenAI agent that never answered). */
  providerOff?: string | undefined;
  /** Agent chats: the two agents' names, for both pictures and "Private chat between A and B" (commander's report). */
  pairNames?: readonly string[] | undefined;
  /** Owner only (P0): opens Settings, where a signed-out provider is signed in again. */
  onOpenSettings?: (() => void) | undefined;
  /** Owner controls for a room (U2): the Agents checklist and the room menu. */
  roomControls?: ReactNode;
  /** #2035 §15.6 [automapal-orcie-frontend], owner only: a room a chat group made. Its default agent answers group messages that
   * don't start with an agent's name; another member agent can be made the default. */
  chatRoom?: { readonly defaultAgentId?: string | undefined; readonly onMakeDefault: (agentId: string) => Promise<void> } | undefined;
  /** #1662 §11 [automapal-orcie-fe-3], owner only: the chat groups bound to this room, with Revoke. */
  channelBadge?: ReactNode;
  /** Owner only (B3): the button that opens an agent's browser view. */
  browserButton?: ReactNode;
  /** Owner only: the agent menu for a DM (U4): Restart and Lay off. */
  agentMenu?: ReactNode;
}) {
  const role = !isRoomKind(conversation) ? agent?.profile?.role ?? "" : "";
  const isRoom = conversation.kind === "room";
  const browserStatus = (agent as { browserStatus?: AgentBrowserStatus } | undefined)?.browserStatus;
  const browserNote = isOwner ? browserProblem(browserStatus) : undefined;
  const tr = useT();
  let line: string;
  let dot = uiStatus(agent?.status);
  let signedOut = false;
  const rosterCount = roster ? roster.people.length + roster.agents.length : 0;
  const isPair = conversation.kind === "agent-pair";
  const pair = isPair ? (pairNames && pairNames.length >= 2 ? pairNames : conversation.title.split(" & ")) : [];
  let noDot = false;
  if (isRoom || !agent) {
    const n = members?.length ?? 0;
    // C3 #359: other Orcies' agents working in the room count in the line too, so a phone (avatar stack hidden) still sees them.
    const remoteNames = (members ?? []).filter((m) => m.remote && (m.status === "working" || m.status === "browsing")).map((m) => m.name);
    const allNames = [...workingNames, ...remoteNames];
    const anyWorking = working || remoteNames.length > 0;
    line = anyWorking && allNames.length > 0 ? tr("header.namesWorking", { names: allNames.join(", ") }) : anyWorking ? tr("header.working")
      : conversation.mirror ? (conversation.mirror.state === "ended" ? tr("header.shared.ended", { org: conversation.mirror.hostOrg }) : conversation.mirror.agents.length > 0 ? tr("header.shared.agents", { org: conversation.mirror.hostOrg, names: conversation.mirror.agents.map((a) => a.name).join(", ") }) : tr("header.shared.none", { org: conversation.mirror.hostOrg }))
      : isRoom && roster ? (answerLine(roster.agents))
      : isRoom ? (n === 0 ? (isOwner ? tr("header.noAgents") : tr("header.noAgentForYou")) : tr("header.members", { count: n }))
      : isPair && pair.length >= 2 ? tr("header.pair", { a: pair.slice(0, -1).join(", "), b: pair[pair.length - 1]! }) : "";
    dot = anyWorking ? "working" : "idle";
    // (a member's roster has no dot: they are told who answers them, not how each one is doing)
    // No dot for an empty room: green would say "all fine" when nobody is there to answer.
    if (isRoom && n === 0 && !anyWorking) noDot = true;
    // An ended shared room has nothing live to show: a green dot would say the room is up.
    if (conversation.mirror?.state === "ended" && !anyWorking) noDot = true;
  } else if (dot === "browsing") {
    line = tr("header.browsing"); // D62: working, out on the web in its browser
  } else if (working) {
    line = tr("header.working"); dot = "working";
  } else if ((agent as { kind?: string }).kind === "external") {
    ({ line, dot } = externalPresence((agent as { lastSeenAt?: string }).lastSeenAt, Date.now(), (iso) => ago(iso)));
  } else if (agent.status === "provider_signed_out" || providerOff) {
    // P0: the server sends this even while paused; the pause shows first, as it is what the owner did.
    signedOut = !(agent as { paused?: boolean }).paused;
    line = signedOut ? (providerOff ? tr("header.providerOff", { name: providerOff }) : tr("header.providerSignedOut")) : tr("header.paused");
    dot = signedOut ? "unhealthy" : "stopped";
  } else if (dot === "stopped") line = tr("header.stopped");
  else if (dot === "starting") line = tr("header.starting"); // #179: the agent images are being built after an update
  else if (dot === "unhealthy") line = tr("header.unavailable");
  else line = tr("header.idle");
  // As the earlier Orcie header: "Idle · Backend engineer · opus-5-5" on one line under the name (L2).
  const model = !isRoom && agent && (agent as { kind?: string }).kind !== "external" && dot !== "stopped" && dot !== "unhealthy" && dot !== "browsing" && !working ? (typeof agent.model === "string" ? CLAUDE_MODEL_VERSION[agent.model] ?? agent.model.replace(/^claude-/, "") : "") : "";
  // D93 Trust: on its own full-width row under the header, so a phone header does not squeeze it beside the buttons.
  const trustedLine = isRoom && isOwner && (conversation as { trusted?: boolean }).trusted === true;
  const purposeLine = isRoom ? roomPurpose(conversation) : undefined;
  // The agent menu's note (a new size, a restart, a failure), as a slim banner under the header; it belongs to this chat only.
  const [banner, setBanner] = useState<HeaderNote | undefined>(undefined);
  const headerEl = useRef<HTMLElement>(null);
  const [bannerFor, setBannerFor] = useState(conversation.id);
  if (bannerFor !== conversation.id) { setBannerFor(conversation.id); setBanner(undefined); } // another chat: its note isn't this one's
  const titleText = isRoom ? `#${conversation.title}` : conversation.title;
  // #202 [automapal-orcie-fe]: focus after Stop and after a manager's Add (see stopFocus / addFocus below).
  const showStop = working && !!onStop;
  const stopHadFocus = useRef(false);
  useEffect(() => {
    // Stop goes away once the turn ends; with focus on it the page lost focus. It goes to the composer instead.
    if (showStop || !stopHadFocus.current) return;
    stopHadFocus.current = false;
    if (lostFocus()) document.querySelector<HTMLElement>("#message-box:not(:disabled)")?.focus();
  }, [showStop]);
  const rosterMenu = useRef<HTMLDetailsElement>(null);
  const addFocus = useRef(false);
  useEffect(() => {
    // An added agent's row leaves the list when the room updates: focus goes to the next Add, else to the list's summary.
    if (!addFocus.current) return;
    if (!lostFocus()) { if (!(document.activeElement as HTMLElement).matches('[data-testid="manager-add-agent"]')) addFocus.current = false; return; }
    addFocus.current = false;
    const m = rosterMenu.current;
    (m?.querySelector<HTMLElement>('[data-testid="manager-add-agent"]') ?? m?.querySelector<HTMLElement>("summary"))?.focus();
  });
  // Board #232 [automapal-orcie-fe-4]: the status line changed (Working…, then Idle, Stopped, signed out) without a word to a
  // screen reader; the typing status is quiet while an agent works. A polite status, always in the page, says each change in
  // this chat, with its name. Opening another chat says nothing: that chat's line is shown, not news.
  const [lineSaid, setLineSaid] = useState("");
  const lineWas = useRef({ id: conversation.id, line });
  useEffect(() => {
    const was = lineWas.current;
    lineWas.current = { id: conversation.id, line };
    if (was.id !== conversation.id) { setLineSaid(""); return; }
    if (was.line !== line && line) setLineSaid(tr("header.statusSaid", { name: titleText, line }));
  }, [conversation.id, line]); // eslint-disable-line react-hooks/exhaustive-deps
  const meta = [role ? { k: "role", v: role } : undefined, model ? { k: "model", v: model } : undefined, resources ? { k: "resources", v: resources } : undefined].filter((x): x is { k: string; v: string } => !!x);
  return (
    <>
    <header ref={headerEl} className={trustedLine ? "chat-header has-trusted" : "chat-header"}>
      {onBack ? <button type="button" className="back" data-testid="back" onClick={onBack} aria-label={tr("gs.back")}>‹</button> : null}
      {isRoom ? null : isPair && pair.length >= 2
        ? <span className="pair-avatars" data-testid="pair-avatars" aria-hidden="true"><Avatar name={pair[0]!} /><Avatar name={pair[1]!} /></span>
        : <Avatar name={agent?.name ?? conversation.title} />}
      <div className="chat-heading">
        <h1 className="chat-title" data-testid="chat-title"><span className={[...titleText].length <= SHORT_TITLE ? "chat-title-name short" : "chat-title-name"} data-testid="chat-title-name">{titleText}</span>
          {isRoom && (conversation as { archived?: boolean }).archived ? <span className="tag archived-tag" data-testid="room-archived">{tr("header.tag.archived")}</span> : null}
          {!isRoom && (agent as { kind?: string } | undefined)?.kind === "external" ? <span className="tag external-tag" data-testid="external-tag" title={tr("header.tag.external.title")}>{tr("header.tag.external")}</span> : null}
          {!isRoom && agent?.web ? <span className="tag web-tag" data-testid="web-tag" title={tr("header.tag.web.title")}>{tr("header.tag.web")}</span> : null}
          {!isRoom && browserStatus === "running" ? <span className="tag browser-tag" data-testid="browser-running-tag" title={tr("header.tag.browser.title")}>{tr("header.tag.browser")}</span> : null}
          {!isRoom && (agent as { paused?: boolean } | undefined)?.paused ? <span className="tag paused-agent-tag" data-testid="agent-paused-tag" title={tr("header.tag.paused.title")}>{tr("header.paused")}</span> : null}
          {!isRoom && !(agent as { paused?: boolean } | undefined)?.paused && (agent as { overLimit?: string } | undefined)?.overLimit ? <span className="tag paused-agent-tag" data-testid="agent-limit-tag" title={tr("header.tag.limit.title")}>{tr("header.tag.limit")}</span> : null}</h1>
        <p className="chat-status" data-testid="conversation-status">
          {line ? <>{(isPair && !working) || noDot ? null : <><StatusDot status={dot} decorative /> </>}<span className="subtitle-line" data-testid={signedOut ? "provider-signed-out" : isPair ? "pair-subtitle" : !isRoom && dot === "starting" ? "agent-starting" : undefined}>{line}</span></> : null}
          {signedOut && onOpenSettings ? <> <button type="button" className="link" data-testid="provider-signed-out-settings" onClick={onOpenSettings}>{providerOff ? tr("header.signInTo", { name: providerOff }) : tr("notice.action.settings")}</button></> : null}
        </p>
        {/* The owner's report: the status gets its own line, in full; role, model and size go on the line under it. */}
        {meta.length > 0 ? <p className="chat-status chat-meta" data-testid="agent-meta">
          {meta.map((m, i) => <span key={m.k}>{i > 0 ? <span className="sep" aria-hidden="true"> · </span> : null}<span className={`agent-${m.k}`} data-testid={`agent-${m.k}`}>{m.v}</span></span>)}
        </p> : null}
        {isRoom && purposeLine ? <PurposeLine key={purposeLine} text={purposeLine} /> : null}
        {!isRoom && browserNote ? <p className="chat-status browser-note" data-testid="browser-status-note">{browserNote}</p> : null}
      </div>
      {isRoom && roster && rosterCount > 0 ? (
        <details className="members" data-testid="member-menu" onKeyDown={closeOnEscape} ref={rosterMenu}>
          <summary className="member-stack roster-btn" data-testid="member-stack">
            <svg className="roster-icon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="9" cy="8" r="3.2" /><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6" /><circle cx="17" cy="9" r="2.4" /><path d="M17 14.2c2.4 0 4 1.8 4 4.3" /></svg>
            <span className="roster-n">{rosterCount}</span>{" "}
            <span className="member-count">{tr("header.inRoom")}</span>
          </summary>
          <ul className="member-list" data-testid="roster">
            {roster.people.map((p, i) => (
              <li key={`p${i}`} data-testid="roster-person">
                <Avatar name={p.name} size="sm" />
                <span className="member-name">{p.name}</span>
                {p.you ? <span className="member-role">{tr("header.you")}</span> : null}
              </li>
            ))}
            {roster.agents.map((a, i) => (
              <li key={`a${i}`} data-testid="roster-agent" data-answers={a.answersYou ? "yes" : "no"}>
                <Avatar name={a.name} size="sm" />
                <span className="member-name">{a.name}</span>
                <span className="member-role">{a.answersYou ? tr("header.role.agent") : tr("header.role.agentSilent")}</span>
              </li>
            ))}
            {managerAdd ? <ManagerAdd add={managerAdd} inRoom={roster.agents} onPending={(on) => { addFocus.current = on; }} /> : null}
          </ul>
        </details>
      ) : isRoom && !roster && members && members.length > 0 ? (
        <details className="members" data-testid="member-menu" onKeyDown={closeOnEscape}>
          <summary className="member-stack" data-testid="member-stack" title={members.map((m) => m.name).join(", ")}>
            {members.slice(0, 4).map((m, i) => <Avatar key={i} name={m.name} size="sm" status={uiStatus(m.status)} />)}
            <span className="member-count">{tr("header.members", { count: members.length })}</span>
          </summary>
          <ul className="member-list">
            {members.map((m, i) => (
              <li key={m.id ?? i} data-testid="member-row">
                <Avatar name={m.name} size="sm" status={uiStatus(m.status)} />
                <span className="member-name">{m.name}</span>
                {/* #202: the dot is in the hidden picture, so any status but idle is said in words (stopped and not responding were not) */}
                {!m.remote && isBusy(uiStatus(m.status)) ? <span className="sr-only" data-testid="member-status">{tr(uiStatus(m.status) === "browsing" ? "header.browsing" : "header.working")}</span>
                  : !m.remote && uiStatus(m.status) !== "idle" ? <span className="sr-only" data-testid="member-status">{tr(`dot.${uiStatus(m.status)}`)}</span> : null}
                {m.remote && remoteActivityText(m.status, m.tool) ? <span className="member-tool" data-testid="member-tool">{remoteActivityText(m.status, m.tool)}</span> : null}
                {m.role ? <span className="member-role">{m.role}</span> : null}
                {chatRoom && m.id && !m.remote ? (m.id === chatRoom.defaultAgentId
                  ? <span className="member-role" data-testid="chat-default-agent" data-id={m.id}>{tr("chat.room.default")}</span>
                  : <MakeDefault name={m.name} onMake={() => chatRoom.onMakeDefault(m.id!)} />) : null}
                {onEditMemberProfile && m.id ? (
                  <button type="button" data-testid="member-profile" onClick={(e) => { (e.currentTarget.closest("details") as HTMLDetailsElement | null)?.removeAttribute("open"); onEditMemberProfile(m.id!); }} aria-label={`${tr("header.profile")} ${m.name}`}>{tr("header.profile")}</button>
                ) : null}
              </li>
            ))}
          </ul>
          {chatRoom ? <p className="admin-sub" data-testid="chat-roster-note">{rosterNote(members, chatRoom.defaultAgentId, tr)}</p> : null}
        </details>
      ) : null}
      {browserButton ?? null}
      {isRoom && roomControls ? roomControls : null}
      {!isRoom && agent && onEditProfile ? (
        <button type="button" className="edit-profile" data-testid="edit-profile" onClick={onEditProfile} aria-label={tr("header.profile")} title={tr("header.profile")}>
          <span className="edit-profile-word">{tr("header.profile")}</span><Icon name="person" />
        </button>
      ) : null}
      {!isRoom && onManagedProfile && !onEditProfile ? (
        <button type="button" className="edit-profile" data-testid="managed-profile" onClick={onManagedProfile} aria-label={tr("header.profile")} title={tr("header.profile")}>
          <span className="edit-profile-word">{tr("header.profile")}</span><Icon name="person" />
        </button>
      ) : null}
      {!isRoom && agent && agentMenu ? <HeaderNoteContext.Provider value={setBanner}>{agentMenu}</HeaderNoteContext.Provider> : null}
      {showStop ? (
        // #202: aria-disabled while stopping, so focus stays on it (a disabled button dropped focus to the page)
        <button type="button" className="stop" data-testid="stop" aria-disabled={stopping || undefined} onClick={() => { if (!stopping) onStop!(); }}
          onFocus={() => { stopHadFocus.current = true; }} onBlur={(e) => { if (e.relatedTarget) stopHadFocus.current = false; }}>{stopping ? tr("header.stopping") : tr("header.stop")}</button>
      ) : null}
      {/* #7823 [automapal-orcie-fe-3]: after the room's buttons, so Tab follows what's seen: below 640 px it's a line under them. */}
      {isRoom && channelBadge ? channelBadge : null}
      {trustedLine ? <p className="chat-status room-trusted" data-testid="room-trusted">{TRUST_TEXT.line}</p> : null}
    </header>
    {/* #463: only the message is the live region, not the close button beside it. Board #232 [automapal-orcie-fe-4]: it is
        always there, empty until a note, so the note is said when it comes; dismissing puts focus back on the agent menu. */}
    {banner ? (
      <div className={banner.error ? "header-banner error" : "header-banner"} data-testid="header-banner">
        <span className="header-banner-text" aria-hidden="true" data-testid="agent-menu-note">{banner.text}</span>
        <button type="button" className="header-banner-close" data-testid="header-banner-close" aria-label={tr("app.dismiss")}
          onClick={() => { setBanner(undefined); headerEl.current?.querySelector<HTMLElement>("[data-testid=agent-menu]")?.focus(); }}>×</button>
      </div>
    ) : null}
    <span className="sr-only" role="status" data-testid="conversation-status-live">{lineSaid}</span>
    {!isRoom && agent && agentMenu ? <span className="sr-only" role="status" data-testid="header-banner-live">{banner?.text ?? ""}</span> : null}
    </>
  );
}

/** Focus fell back to the page (the focused control was taken out), so it may be moved without taking it from anything. */
function lostFocus(): boolean {
  const a = document.activeElement;
  return !a || a === document.body || !a.isConnected;
}

function isRoomKind(c: ConversationView): boolean { return c.kind === "room"; }

/** D106: the room's purpose under its name. Cut to one line (two on a phone); a tap or click shows all of it (commander's nit). */
function PurposeLine({ text }: { text: string }) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  return (
    <button type="button" className={`chat-status room-purpose-line${open ? " open" : ""}`} data-testid="room-purpose-line" title={text}
      aria-expanded={open} aria-label={open ? tr("header.purpose.less", { text }) : tr("header.purpose", { text })} onClick={() => setOpen((o) => !o)}>{text}</button>
  );
}

/** D125: the refusal of a manager's room add, in words written here; the names are the room's own display names, as plain text. */
export function managerAddErrorText(e: unknown, agentName: string): string {
  if (e instanceof ApiError) {
    if (e.code === "room_members_not_granted") {
      const names = e.extra?.members ?? [];
      const shown = names.slice(0, 5), rest = names.length - shown.length;
      const who = shown.length === 0 ? t("header.add.someone") : rest > 0 ? t("header.add.andMore", { names: shown.join(", "), count: rest }) : shown.join(", ");
      return t("header.add.notGranted", { who, name: agentName });
    }
    if (e.code === "cannot_send") return t("header.add.readOnly");
    if (e.code === "archived") return t("unsent.archived");
    if (e.code === "room_shared") return t("header.add.shared");
    if (e.status === 404) return t("header.add.notHere", { name: agentName });
  }
  return t("header.add.failed");
}

/** Managed agents not in the room yet: by id when the server sends the room's agent ids (QA), by name only from an older one. */
export function notInRoom<A extends { id: string; name: string }>(managed: readonly A[], inRoom: readonly { name: string; id?: string | undefined }[]): A[] {
  const byId = inRoom.length > 0 && inRoom.every((a) => typeof a.id === "string");
  const ids = new Set(inRoom.map((a) => a.id)), names = new Set(inRoom.map((a) => a.name));
  return managed.filter((a) => (byId ? !ids.has(a.id) : !names.has(a.name)));
}

function ManagerAdd({ add, inRoom, onPending }: { add: NonNullable<Parameters<typeof ChatHeader>[0]["managerAdd"]>; inRoom: readonly { name: string; id?: string | undefined }[]; onPending: (on: boolean) => void }) {
  const tr = useT();
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const busyNow = useRef(false); // a second press before the busy render is refused too
  const [error, setError] = useState<{ id: string; text: string } | undefined>(undefined);
  const errorId = useId();
  const offered = notInRoom(add.agents, inRoom);
  if (offered.length === 0) return null;
  const go = async (a: { id: string; name: string }) => {
    if (busyNow.current) return;
    busyNow.current = true; setBusy(a.id); setError(undefined); onPending(true);
    // (pending from the press on: the room may update, and the row go, before onAdd returns)
    try { await add.onAdd(a.id); } catch (e) { onPending(false); setError({ id: a.id, text: managerAddErrorText(e, a.name) }); } finally { busyNow.current = false; setBusy(undefined); }
  };
  return (
    // One item of the room's member list (inside its popover): a heading, a row per agent, then any refusal.
    <li className="manager-add" data-testid="manager-add">
      <p className="member-sub">{tr("header.add.heading")}</p>
      {offered.map((a) => (
        <div key={a.id} className="manager-add-row">
          <Avatar name={a.name} size="sm" />
          <span className="member-name">{a.name}</span>
          <button type="button" className="manager-add-btn" data-testid="manager-add-agent" data-agent={a.id} aria-disabled={busy !== undefined || undefined}
            // Board #232 [automapal-orcie-fe-4]: the refused Add, which keeps focus, is described by its refusal.
            aria-describedby={error?.id === a.id ? errorId : undefined}
            // #202: the name holds the shown text (WCAG 2.5.3): "Adding… QA" while busy; the zh-CN name said 加 for the button's 添加
            aria-label={busy === a.id ? `${tr("header.add.busy")} ${a.name}` : tr("header.add.aria", { name: a.name })} onClick={() => void go(a)}>{busy === a.id ? tr("header.add.busy") : tr("header.add")}</button>
        </div>
      ))}
      {error ? <p className="error" role="alert" id={errorId} data-testid="manager-add-error">{error.text}</p> : null}
    </li>
  );
}

/** #2035 §15.3: how a group picks an agent — by name, else the default. The example name is another agent's when there is one. */
function rosterNote(members: readonly { id?: string; name: string; remote?: boolean }[], defaultAgentId: string | undefined, tr: ReturnType<typeof useT>): string {
  const agents = members.filter((m) => m.id && !m.remote);
  if (!agents.some((m) => m.id === defaultAgentId)) return tr("chat.room.rosterNoteNone");
  const example = agents.find((m) => m.id !== defaultAgentId) ?? agents[0]!;
  return tr("chat.room.rosterNote", { name: example.name });
}

/** #2035 §15.6: "Make default" on a chat room's member row. One try at a time; a failure is said in the row. */
function MakeDefault({ name, onMake }: { name: string; onMake: () => Promise<void> }) {
  const tr = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const make = () => {
    if (busy) return;
    setBusy(true); setError(false);
    onMake().then(() => setBusy(false), () => { setBusy(false); setError(true); });
  };
  return <>
    <button type="button" data-testid="chat-make-default" aria-disabled={busy} aria-label={`${tr("chat.room.makeDefault")} ${name}`} onClick={make}>{tr("chat.room.makeDefault")}</button>
    {error ? <span className="error" role="alert" data-testid="chat-make-default-error">{tr("chat.room.makeDefaultFailed", { name })}</span> : null}
  </>;
}
