import { browserProblem } from "./browser-status";
import type { AgentBrowserStatus } from "./contract";
import { useState, type ReactNode } from "react";
import { Avatar, StatusDot } from "./Avatar";
import { Icon } from "./Icons";
import { externalPresence, uiStatus } from "./status";
import { ago } from "./relativeTime";
import type { AgentStatus, ConversationView } from "./contract";

export interface HeaderAgent { readonly name: string; readonly status: AgentStatus | string; readonly model: string; readonly profile?: { readonly role: string }; readonly web?: boolean }

// Conversation header (design §3): title, then a status line that says what the agents are doing.
/** The one thing a member needs from the subtitle: who answers them. */
export type AgentMode = "answers" | "listens";
/** D88: an agent answers everyone in its room unless the owner set it to listen only. A missing mode means answers. */
const answers = (x: { mode?: AgentMode }) => x.mode !== "listens";
/** The ruled texts (D88): members read the first, the owner's switch carries the second ("you" is the owner). */
export const LISTENS_MEMBER = "Listens only: replies only to the owner's @mention";
export const LISTENS_OWNER = "Listens only: reads this room, replies only when you @mention it";
function answerLine(agents: readonly { name: string; mode?: AgentMode }[]): string {
  const a = agents.filter(answers).map((x) => x.name);
  if (a.length === 0) return "No agent here answers you";
  if (a.length === 1) return `${a[0]} answers you`;
  if (a.length === 2) return `${a[0]} and ${a[1]} answer you`;
  return `${a.length} agents answer you`;
}

export function ChatHeader({ conversation, agent, working, workingNames = [], resources, onBack, onStop, stopping = false, members, onEditProfile, onEditMemberProfile, roomControls, agentMenu, onOpenSettings, browserButton, isOwner = false, roster, providerOff, pairNames, agentModes, onSetMode }: {
  conversation: ConversationView; agent?: HeaderAgent | undefined; working: boolean; workingNames?: readonly string[];
  /** Only the owner sees why a browser is off (it describes the host's set-up, and only the owner can act on it); members see the Browser tag. */
  isOwner?: boolean;
  /** A member's view of a room: who is in it (by name only) and which agents answer them. The server filters; this only shows it. */
  roster?: { people: readonly { name: string; you?: true }[]; agents: readonly { name: string; mode?: AgentMode }[] };
  /** Owner only: each room agent's mode by id, and the switch. */
  agentModes?: Readonly<Record<string, AgentMode>> | undefined;
  onSetMode?: ((agentId: string, mode: AgentMode) => Promise<void>) | undefined;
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
  const [modeBusy, setModeBusy] = useState<string | undefined>(undefined);
  const [modeError, setModeError] = useState(false);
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
  return (
    <header className="chat-header">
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
              <li key={`a${i}`} data-testid="roster-agent" data-mode={answers(a) ? "answers" : "listens"}>
                <Avatar name={a.name} size="sm" />
                <span className="member-name">{a.name}</span>
                <span className={answers(a) ? "member-role" : "member-role mode-note"}>{answers(a) ? "agent" : LISTENS_MEMBER}</span>
              </li>
            ))}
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
                {onSetMode && m.id ? (() => {
                  const id = m.id!; const mode = agentModes?.[id] ?? "answers";
                  return (<>
                    {mode === "listens" ? <span className="member-role mode-note" data-testid="agent-mode">{LISTENS_OWNER}</span> : null}
                    <button type="button" data-testid="agent-mode-toggle" disabled={modeBusy === id} title={mode === "listens" ? "It will answer in this room again" : LISTENS_OWNER}
                      onClick={() => { setModeBusy(id); setModeError(false); onSetMode(id, mode === "listens" ? "answers" : "listens").catch(() => setModeError(true)).finally(() => setModeBusy(undefined)); }}>
                      {mode === "listens" ? "Let it answer" : "Listen only"}</button>
                  </>);
                })() : null}
                {onEditMemberProfile && m.id ? (
                  <button type="button" data-testid="member-profile" onClick={(e) => { (e.currentTarget.closest("details") as HTMLDetailsElement | null)?.removeAttribute("open"); onEditMemberProfile(m.id!); }}>Profile</button>
                ) : null}
              </li>
            ))}
          </ul>
          {modeError ? <p className="error" role="alert" data-testid="agent-mode-error">That didn't save. Try again.</p> : null}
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
    </header>
  );
}

function isRoomKind(c: ConversationView): boolean { return c.kind === "room"; }
