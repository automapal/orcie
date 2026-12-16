import { ApiError } from "./api";
import { browserProblem } from "./browser-status";
import type { AgentBrowserStatus } from "./contract";
import { useState, type ReactNode } from "react";
import { Avatar, StatusDot } from "./Avatar";
import { Icon } from "./Icons";
import { externalPresence, uiStatus } from "./status";
import { ago } from "./relativeTime";
import { TRUST_TEXT } from "./RoomControls";
import { roomPurpose } from "./roomPurpose";
import type { AgentStatus, ConversationView } from "./contract";

export interface HeaderAgent { readonly name: string; readonly status: AgentStatus | string; readonly model: string; readonly profile?: { readonly role: string }; readonly web?: boolean }

// Conversation header (design §3): title, then a status line that says what the agents are doing.
/** The one thing a member needs from the subtitle: who answers them. */
function answerLine(agents: readonly { name: string; answersYou: boolean }[]): string {
  const a = agents.filter((x) => x.answersYou).map((x) => x.name);
  if (a.length === 0) return "No agent here answers you";
  if (a.length === 1) return `${a[0]} answers you`;
  if (a.length === 2) return `${a[0]} and ${a[1]} answer you`;
  return `${a.length} agents answer you`;
}

export function ChatHeader({ conversation, agent, working, workingNames = [], resources, onBack, onStop, stopping = false, members, onEditProfile, onEditMemberProfile, roomControls, agentMenu, onOpenSettings, browserButton, isOwner = false, roster, managerAdd, providerOff, pairNames }: {
  /** D125: a member who manages agents may add one of them to this room (the server decides; the refusal is shown here). */
  managerAdd?: { readonly agents: readonly { id: string; name: string }[]; readonly onAdd: (agentId: string) => Promise<void> } | undefined;
  conversation: ConversationView; agent?: HeaderAgent | undefined; working: boolean; workingNames?: readonly string[];
  /** Only the owner sees why a browser is off (it describes the host's set-up, and only the owner can act on it); members see the Browser tag. */
  isOwner?: boolean;
  /** A member's view of a room: who is in it (by name only) and which agents answer them. The server filters; this only shows it. */
  roster?: { people: readonly { name: string; you?: true }[]; agents: readonly { name: string; answersYou: boolean; id?: string | undefined }[] };
  resources?: string | undefined; onBack?: () => void; onStop?: () => void; stopping?: boolean;
  members?: readonly { id?: string; name: string; status: AgentStatus | string; role?: string }[];
  /** Owner only: opens a room member's profile editor. */
  onEditMemberProfile?: ((agentId: string) => void) | undefined;
  /** Owner only: opens the agent's profile editor (DMs). */
  onEditProfile?: (() => void) | undefined;
  /** Owner only: the name of the DM agent's AI provider when it isn't signed in here ("OpenAI"), from the providers list,
   * so the header says so before a turn is refused (owner's report: an OpenAI agent that never answered). */
  providerOff?: string | undefined;
  /** Agent chats: the two agents' names, for both pictures and "Private chat between A and B" (commander's report). */
  pairNames?: readonly string[] | undefined;
  /** Owner only (P0): opens Settings, where a signed-out provider is signed in again. */
  onOpenSettings?: (() => void) | undefined;
  /** Owner controls for a room (U2): the Agents checklist and the room menu. */
  roomControls?: ReactNode;
  /** Owner only (B3): the button that opens an agent's browser view. */
  browserButton?: ReactNode;
  /** Owner only: the agent menu for a DM (U4): Restart and Lay off. */
  agentMenu?: ReactNode;
}) {
  const role = !isRoomKind(conversation) ? agent?.profile?.role ?? "" : "";
  const isRoom = conversation.kind === "room";
  const browserStatus = (agent as { browserStatus?: AgentBrowserStatus } | undefined)?.browserStatus;
  const browserNote = isOwner ? browserProblem(browserStatus) : undefined;
  let line: string;
  let dot = uiStatus(agent?.status);
  let signedOut = false;
  const rosterCount = roster ? roster.people.length + roster.agents.length : 0;
  const isPair = conversation.kind === "agent-pair";
  const pair = isPair ? (pairNames && pairNames.length >= 2 ? pairNames : conversation.title.split(" & ")) : [];
  let noDot = false;
  if (isRoom || !agent) {
    const n = members?.length ?? 0;
    line = working && workingNames.length > 0 ? `${workingNames.join(", ")} working` : working ? "Working…"
      : conversation.mirror ? (conversation.mirror.state === "ended" ? `Shared from ${conversation.mirror.hostOrg} (ended)` : conversation.mirror.agents.length > 0 ? `Shared from ${conversation.mirror.hostOrg} · your agents: ${conversation.mirror.agents.map((a) => a.name).join(", ")}` : `Shared from ${conversation.mirror.hostOrg} · none of your agents yet`)
      : isRoom && roster ? (answerLine(roster.agents))
      : isRoom ? (n === 0 ? (isOwner ? "No agents yet" : "No agent in this room for you") : `${n} ${n === 1 ? "member" : "members"}`)
      : isPair && pair.length >= 2 ? `Private chat between ${pair.slice(0, -1).join(", ")} and ${pair[pair.length - 1]}` : "";
    dot = working ? "working" : "idle";
    // (a member's roster has no dot: they are told who answers them, not how each one is doing)
    // No dot for an empty room: green would say "all fine" when nobody is there to answer.
    if (isRoom && n === 0 && !working) noDot = true;
  } else if (dot === "browsing") {
    line = "Browsing…"; // D62: working, out on the web in its browser
  } else if (working) {
    line = "Working…"; dot = "working";
  } else if ((agent as { kind?: string }).kind === "external") {
    ({ line, dot } = externalPresence((agent as { lastSeenAt?: string }).lastSeenAt, Date.now(), (iso) => ago(iso)));
  } else if (agent.status === "provider_signed_out" || providerOff) {
    // P0: the server sends this even while paused; the pause shows first, as it is what the owner did.
    signedOut = !(agent as { paused?: boolean }).paused;
    line = signedOut ? (providerOff ? `${providerOff} isn't signed in, so it can't answer` : "Its AI provider is signed out") : "Paused";
    dot = signedOut ? "unhealthy" : "stopped";
  } else if (dot === "stopped") line = "Stopped";
  else if (dot === "unhealthy") line = "Unavailable";
  else line = "Idle";
  // As the earlier Orcie header: "Idle · Backend engineer · opus-5-5" on one line under the name (L2).
  const model = !isRoom && agent && (agent as { kind?: string }).kind !== "external" && dot !== "stopped" && dot !== "unhealthy" && dot !== "browsing" && !working ? agent.model.replace(/^claude-/, "") : "";
  // D93 Trust: on its own full-width row under the header, so a phone header does not squeeze it beside the buttons.
  const trustedLine = isRoom && isOwner && (conversation as { trusted?: boolean }).trusted === true;
  const purposeLine = isRoom ? roomPurpose(conversation) : undefined;
  return (
    <header className={trustedLine ? "chat-header has-trusted" : "chat-header"}>
      {onBack ? <button type="button" className="back" data-testid="back" onClick={onBack} aria-label="Back to conversations">‹</button> : null}
      {isRoom ? null : isPair && pair.length >= 2
        ? <span className="pair-avatars" data-testid="pair-avatars" aria-hidden="true"><Avatar name={pair[0]!} /><Avatar name={pair[1]!} /></span>
        : <Avatar name={agent?.name ?? conversation.title} />}
      <div className="chat-heading">
        <h1 className="chat-title" data-testid="chat-title"><span className="chat-title-name">{isRoom ? `#${conversation.title}` : conversation.title}</span>
          {isRoom && (conversation as { archived?: boolean }).archived ? <span className="tag archived-tag" data-testid="room-archived">Archived</span> : null}
          {!isRoom && (agent as { kind?: string } | undefined)?.kind === "external" ? <span className="tag external-tag" data-testid="external-tag" title="Runs on another machine and connects with a token. Everything it posts is treated as untrusted.">External</span> : null}
          {!isRoom && agent?.web ? <span className="tag web-tag" data-testid="web-tag" title="Web access is on">Web</span> : null}
          {!isRoom && browserStatus === "running" ? <span className="tag browser-tag" data-testid="browser-running-tag" title="Its browser is running">Browser</span> : null}
          {!isRoom && (agent as { paused?: boolean } | undefined)?.paused ? <span className="tag paused-agent-tag" data-testid="agent-paused-tag" title="You paused this agent: nothing wakes it until you resume it">Paused</span> : null}
          {!isRoom && !(agent as { paused?: boolean } | undefined)?.paused && (agent as { overLimit?: string } | undefined)?.overLimit ? <span className="tag paused-agent-tag" data-testid="agent-limit-tag" title="It reached a daily limit: it continues at 00:00 UTC or when you raise the limit">Daily limit reached</span> : null}</h1>
        <p className="chat-status" data-testid="conversation-status">
          {line ? <>{(isPair && !working) || noDot ? null : <><StatusDot status={dot} /> </>}<span className="subtitle-line" data-testid={signedOut ? "provider-signed-out" : isPair ? "pair-subtitle" : undefined}>{line}</span></> : null}
          {signedOut && onOpenSettings ? <> <button type="button" className="link" data-testid="provider-signed-out-settings" onClick={onOpenSettings}>{providerOff ? `Sign in to ${providerOff} in Settings` : "Sign in again in Settings"}</button></> : null}
          {role ? <><span className="sep" aria-hidden="true"> · </span><span className="agent-role" data-testid="agent-role">{role}</span></> : null}
          {model ? <><span className="sep" aria-hidden="true"> · </span><span className="agent-model" data-testid="agent-model">{model}</span></> : null}
          {resources ? <><span className="sep" aria-hidden="true"> · </span><span className="agent-resources" data-testid="agent-resources">{resources}</span></> : null}
        </p>
        {isRoom && purposeLine ? <PurposeLine key={purposeLine} text={purposeLine} /> : null}
        {!isRoom && browserNote ? <p className="chat-status browser-note" role="status" data-testid="browser-status-note">{browserNote}</p> : null}
      </div>
      {isRoom && roster && rosterCount > 0 ? (
        <details className="members" data-testid="member-menu">
          <summary className="member-stack roster-btn" data-testid="member-stack" aria-label={`${rosterCount} in this room`}>
            <svg className="roster-icon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="9" cy="8" r="3.2" /><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6" /><circle cx="17" cy="9" r="2.4" /><path d="M17 14.2c2.4 0 4 1.8 4 4.3" /></svg>
            <span className="roster-n">{rosterCount}</span>
            <span className="member-count"> in this room</span>
          </summary>
          <ul className="member-list" data-testid="roster">
            {roster.people.map((p, i) => (
              <li key={`p${i}`} data-testid="roster-person">
                <Avatar name={p.name} size="sm" />
                <span className="member-name">{p.name}</span>
                {p.you ? <span className="member-role">you</span> : null}
              </li>
            ))}
            {roster.agents.map((a, i) => (
              <li key={`a${i}`} data-testid="roster-agent" data-answers={a.answersYou ? "yes" : "no"}>
                <Avatar name={a.name} size="sm" />
                <span className="member-name">{a.name}</span>
                <span className="member-role">{a.answersYou ? "agent" : "agent, doesn't answer you"}</span>
              </li>
            ))}
            {managerAdd ? <ManagerAdd add={managerAdd} inRoom={roster.agents} /> : null}
          </ul>
        </details>
      ) : isRoom && !roster && members && members.length > 0 ? (
        <details className="members" data-testid="member-menu">
          <summary className="member-stack" data-testid="member-stack" title={members.map((m) => m.name).join(", ")} aria-label={`${members.length} members`}>
            {members.slice(0, 4).map((m, i) => <Avatar key={i} name={m.name} size="sm" status={uiStatus(m.status)} />)}
            <span className="member-count">{members.length} {members.length === 1 ? "member" : "members"}</span>
          </summary>
          <ul className="member-list">
            {members.map((m, i) => (
              <li key={m.id ?? i} data-testid="member-row">
                <Avatar name={m.name} size="sm" status={uiStatus(m.status)} />
                <span className="member-name">{m.name}</span>
                {m.role ? <span className="member-role">{m.role}</span> : null}
                {onEditMemberProfile && m.id ? (
                  <button type="button" data-testid="member-profile" onClick={(e) => { (e.currentTarget.closest("details") as HTMLDetailsElement | null)?.removeAttribute("open"); onEditMemberProfile(m.id!); }}>Profile</button>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {browserButton ?? null}
      {isRoom && roomControls ? roomControls : null}
      {!isRoom && agent && onEditProfile ? (
        <button type="button" className="edit-profile" data-testid="edit-profile" onClick={onEditProfile} aria-label="Profile" title="Profile">
          <span className="edit-profile-word">Profile</span><Icon name="person" />
        </button>
      ) : null}
      {!isRoom && agent && agentMenu ? agentMenu : null}
      {working && onStop ? (
        <button type="button" className="stop" data-testid="stop" onClick={onStop} disabled={stopping}>{stopping ? "Stopping…" : "Stop"}</button>
      ) : null}
      {trustedLine ? <p className="chat-status room-trusted" data-testid="room-trusted">{TRUST_TEXT.line}</p> : null}
    </header>
  );
}

function isRoomKind(c: ConversationView): boolean { return c.kind === "room"; }

/** D106: the room's purpose under its name. Cut to one line (two on a phone); a tap or click shows all of it (commander's nit). */
function PurposeLine({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <button type="button" className={`chat-status room-purpose-line${open ? " open" : ""}`} data-testid="room-purpose-line" title={text}
      aria-expanded={open} aria-label={open ? `Purpose: ${text}. Show less` : `Purpose: ${text}`} onClick={() => setOpen((o) => !o)}>{text}</button>
  );
}

/** D125: the refusal of a manager's room add, in words written here; the names are the room's own display names, as plain text. */
export function managerAddErrorText(e: unknown, agentName: string): string {
  if (e instanceof ApiError) {
    if (e.code === "room_members_not_granted") {
      const names = e.extra?.members ?? [];
      const shown = names.slice(0, 5), rest = names.length - shown.length;
      const who = shown.length === 0 ? "Someone in this room" : `${shown.join(", ")}${rest > 0 ? ` and ${rest} more` : ""}`;
      return `${who} can't message ${agentName} yet, so only the owner can add it here.`;
    }
    if (e.code === "cannot_send") return "You can only read this room, so you can't add agents to it.";
    if (e.code === "archived") return "This room is archived.";
    if (e.code === "room_shared") return "This room is shared with another Orcie, so only the owner can add agents to it.";
    if (e.status === 404) return `You can't add ${agentName} here.`;
  }
  return "Could not add it. Try again.";
}

/** Managed agents not in the room yet: by id when the server sends the room's agent ids (QA), by name only from an older one. */
export function notInRoom<A extends { id: string; name: string }>(managed: readonly A[], inRoom: readonly { name: string; id?: string | undefined }[]): A[] {
  const byId = inRoom.length > 0 && inRoom.every((a) => typeof a.id === "string");
  const ids = new Set(inRoom.map((a) => a.id)), names = new Set(inRoom.map((a) => a.name));
  return managed.filter((a) => (byId ? !ids.has(a.id) : !names.has(a.name)));
}

function ManagerAdd({ add, inRoom }: { add: NonNullable<Parameters<typeof ChatHeader>[0]["managerAdd"]>; inRoom: readonly { name: string; id?: string | undefined }[] }) {
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const offered = notInRoom(add.agents, inRoom);
  if (offered.length === 0) return null;
  const go = async (a: { id: string; name: string }) => {
    setBusy(a.id); setError(undefined);
    try { await add.onAdd(a.id); } catch (e) { setError(managerAddErrorText(e, a.name)); } finally { setBusy(undefined); }
  };
  return (
    // One item of the room's member list (inside its popover): a heading, a row per agent, then any refusal.
    <li className="manager-add" data-testid="manager-add">
      <p className="member-sub">Agents you manage</p>
      {offered.map((a) => (
        <div key={a.id} className="manager-add-row">
          <Avatar name={a.name} size="sm" />
          <span className="member-name">{a.name}</span>
          <button type="button" className="manager-add-btn" data-testid="manager-add-agent" data-agent={a.id} disabled={busy !== undefined}
            aria-label={`Add ${a.name} to this room`} onClick={() => void go(a)}>{busy === a.id ? "Adding…" : "Add"}</button>
        </div>
      ))}
      {error ? <p className="error" role="alert" data-testid="manager-add-error">{error}</p> : null}
    </li>
  );
}
