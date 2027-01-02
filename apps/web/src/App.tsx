import { useRoomRequestCount } from "./RoomApply";
import { useFocusAfter } from "./focusAfter";
import { focusLost } from "./focusOnOpen";
import { reloadInto, type SwitcherProps } from "./sessions";
import { isEndedRoom, switcherRooms, unarchived } from "./archived";
import { parseAccount, type AccountView } from "./account";
import { MentionNames } from "./MentionChips";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { setLiveSignedOut } from "./browser/live";
import { usePins } from "./pins";
import { Api, ApiError, SignedOutError, classify, relaxedChatOf, type AppVersion, type ManagedOrgAgent, type ProviderSwitchView } from "./api";
import type { SessionBody, ProviderAccount, AutonomyLevel } from "./contract";
import { pageIsStale, WEB_COMMIT } from "./version";
import { agentRole, formatResources, resourcesOf } from "./agentInfo";
import { ChatHeader } from "./ChatHeader";
import { RoomChannelsBadge } from "./RoomChannelsBadge";
import type { RoomChannel } from "./channelBindings";
import { ActivityRow } from "./ActivityRow";
import { DetailLoader, RelaxedHere } from "./CallDetail";
import { pageTitle, workingByStatus, workingPlaces, type StatusAgent } from "./status";
import { MessageBox } from "./MessageBox";
import { MirrorBar, MirrorControls, type MirrorView } from "./MirrorBar";
import { mirrorHostAgents } from "./roomActivity";
import { NO_SHARED_TEXT } from "./NoSharedRooms";
import { PeoplePage } from "./PeoplePage";
import { AccessTable } from "./AccessTable";
import { holds, useAccessMe } from "./useAccessMe";
import { OrgChart, type OrgChartAgent, type OrgPerson } from "./OrgChart";
import { SharingPanel } from "./SharingPanel";
import { SharedWithMe } from "./SharedWithMe";
import { t, useLocale, useT } from "./i18n";
import { bothNodes } from "./commands";
import { GetStarted, getStartedProgress } from "./GetStarted";
import { AgentMenu } from "./AgentMenu";
import { AuditPage } from "./AuditPage";
import { RemindersPage } from "./RemindersPage";
import { PauseBanner, PauseButton } from "./PauseControls";
import { DrainBanner } from "./DrainBanner";
import type { ServerDrain } from "./drain";
import { VmHomeBanner } from "./VmSection";
import { DoctorHomeBanner } from "./Doctor";
import { useFirstChatStage } from "./firstChat";
import { grantableAgents } from "./GrantsPicker";
import { RelaxedChatBar } from "./RelaxedChat";
import { HostAgentBar } from "./HostAgent";
import { memberDmOwnersLine } from "./Sidebar";
import { ManagedControls } from "./ManagedControls";
import { HireForm, type HostHire, type HostLinkHire } from "./HireForm";
import { AddExternalDialog } from "./ExternalAgent";
import { MEMBER_KINDS, NeedsPage } from "./NeedsPage";
import { AgentsOverview } from "./AgentsOverview";
import { TasksPage } from "./TasksPage";
import { BrowserPanel } from "./browser/BrowserPanel";
import { BrowserHelpNotice, type HelpAsk } from "./browser/HelpNotice";
import { normalizeBrowserState } from "./browser/state";
import { Icon } from "./Icons";
import { ActivityFeed } from "./ActivityFeed";
import { groupByReply } from "./ToolCalls";
import type { ActivityEntry } from "./contract";
import { PROVIDERS } from "./contract";
import type { PermissionKey } from "./contract";
import { parsePerms, samePerms, shellGates } from "./permGates";
import { SettingsPage } from "./SettingsPage";
import { connectorOf } from "./ConnectedAgents";
import { PasswordsPage, vaultAgentOf, type PasswordAsk } from "./PasswordsPage";
import { EnrollScreen } from "./TwoFactor";
import { LoadFailedScreen, NoAccessScreen, noteSignedIn, noteSignedOutByHand, SignedOut, type SigninOutcomeCode, SetupTwoStepFirstScreen } from "./SignedOut";
import { RoomSharing, sharingOf, withRemoteActivity, type PendingInvite, type RemoteMember, type SharedOrg } from "./RoomSharing";
import { clashKeys, nameKey, ownOrgOf, remoteMentionable } from "./dupNames";
import { RoomControls, roomNote, roomPurpose } from "./RoomControls";
import { RoomAdminsPanel } from "./RoomAdmins";
import { RoomPolicySection, type PolicyTarget } from "./RoomPolicy";
import { ExternalAsks } from "./ExternalAsks";
import { agentReport } from "./reportStatus";
import { QuickSwitcher, type SwitchItem } from "./QuickSwitcher";
import { ManagedAgentProfile } from "./ManagedAgentProfile";
import { EditProfileForm, type AgentChange } from "./EditProfileForm";
import { SkillsSection, skillsLoadFor } from "./SkillsSection";
import { ConnectorsSection, connectorsLoadFor } from "./ConnectorsSection";
import { PeerBudgetField } from "./PeerShares";
import { PeerConversations } from "./RemoteAgents";
import { CreateRoomForm } from "./CreateRoomForm";
import { MessagePane } from "./MessagePane";
import { Outbox } from "./outbox";
import { parseLocation, formatLocation, afterTwoFactor, type Location, type SettingsSection } from "./routes";
import { resend, sendMessage } from "./send";
import { Sidebar } from "./Sidebar";
import { ThreadPanel } from "./ThreadPanel";
import { TypingIndicator, liveTyping } from "./TypingIndicator";
import { ExternalCards, lapsedOffCards, newestOffEvent, visibleCards } from "./ExternalCard";
import { unsentReason } from "./unsent";
import { applyEvent, clearLive, dropOffCards, initialState, mergeMessages, resyncDone, type StreamState } from "./stream-state";
import { openStream } from "./stream-client";
import type { SigninOutcome, AgentOrg, PersonView, AgentView, ConversationView, CreateRoomBody, MessageView, StreamEvent, BrowserView, HirePlanView, RoomRosterEntry } from "./contract";
import { FullOwnerCard } from "./FullOwnerCard"; // board 232 [automapal-orcie-fe-4]
import { mountNotEncryptedBanner, tryAgainText, unmountNotEncryptedBanner } from "./notEncrypted";

export interface AppProps {
  api: Api;
  EventSourceImpl?: new (url: string) => never;
  /** Every session the page reads again (the 5-second check, and after a refused post), so the parent can follow canSend. */
  onSession?: (s: SessionBody) => void;
  /** How often to look up which Orcie runs (GET /api/version), to notice an update. 0: only at start. */
  versionPollMs?: number;
  /** How often to recheck the session as a fallback to the stream. 0 turns it off. */
  pollMs?: number;
  /** A typing indicator with no "off" is dropped after this long. */
  typingTimeoutMs?: number;
  /** After a message lands in the open conversation, tell the server it was read after this delay. */
  readDelayMs?: number;
  /** Two-factor state from the session, for the footer link and the low-recovery-codes warning. */
  twoFactor?: { enrolled: boolean; recoveryCodesLeft?: number | undefined };
  /** Opens enrolment; given only while the owner has not enrolled. */
  onSetUpTwoFactor?: (() => void) | undefined;
  /** With this, choosing to set up two-factor opens inside the app (the sidebar stays); called when it is on. */
  onTwoFactorDone?: (() => void) | undefined;
  /** The signed-in person is the owner: shows People and Settings. */
  isOwner?: boolean;
  /** A member whose access has no posting (the session says so). Unknown means the server decides, and a refused post then shows the note. */
  canSend?: boolean;
  /** A fixed `?signin=` outcome from a failed Google callback, shown on the signed-out screen. */
  signinOutcome?: SigninOutcomeCode | undefined;
}

type Action = { type: "clear-live" } | { type: "read"; id: string } | { type: "event"; ev: StreamEvent } | { type: "load"; id: string; messages: readonly MessageView[] } | { type: "remove"; id: string; seq: number } | { type: "resync-done" } | { type: "reset" }
  | { type: "cards-lapse"; which: readonly { conversationId: string; agentId: string }[] }
  | { type: "browser-seed"; agentId: string; state: BrowserView } | { type: "browser-set"; agentId: string; state: BrowserView };

function reducer(s: StreamState, a: Action): StreamState {
  switch (a.type) {
    case "event": return applyEvent(s, a.ev);
    case "resync-done": return resyncDone(s);
    case "clear-live": return clearLive(s);
    case "cards-lapse": return dropOffCards(s, a.which);
    case "read": return { ...s, unread: { ...s.unread, [a.id]: 0 } };
    case "reset": return initialState();
    // A browser state read at load counts only until the stream says something newer.
    case "browser-seed": {
      const b = s.browsers?.[a.agentId] ? undefined : normalizeBrowserState(a.state);
      return b ? { ...s, browsers: { ...(s.browsers ?? {}), [a.agentId]: b } } : s;
    }
    // #955: the owner's own action answered with the browser's state now (the stream's event may come after it).
    case "browser-set": {
      const b = normalizeBrowserState(a.state);
      return b ? { ...s, browsers: { ...(s.browsers ?? {}), [a.agentId]: b } } : s;
    }
    // D128: the owner deleted their failed post to a shared room (a refetch merges, so it would never drop the line).
    case "remove": return { ...s, messages: { ...s.messages, [a.id]: (s.messages[a.id] ?? []).filter((m) => m.seq !== a.seq) } };
    case "load": {
      // Merge fetched messages into what the stream already delivered, unique by seq (D128: and by a delivered post's clientMessageId).
      return { ...s, messages: { ...s.messages, [a.id]: mergeMessages(s.messages[a.id] ?? [], a.messages) } };
    }
    default: return s;
  }
}

/** D128: why a Retry or Delete of a stored post was refused, in words. */
export function deliveryErrorText(e: unknown): string {
  if (!(e instanceof ApiError)) return t("common.tryAgain");
  if (e.code === "not_failed") return t("app.delivery.notFailed");
  if (e.code === "not_retriable" || e.code === "too_many_pending" || e.code === "mirror_ended") return unsentReason(e.code);
  if (e.status === 429) return t("app.delivery.wait");
  return tryAgainText(e);
}

/** The command named in the low-recovery-codes line, the same in every language. */
const RESET_2FA_CMD = "orcie 2fa-reset";

// The request written for HR stays in English (HR reads it), like the Hire form's.
const HIRE_PROMPT = "Please hire an agent named ";
/** The banner's data-provider with nothing signed in (D148): it names no provider. */
const NO_PROVIDER = "none";


/** The message box's hint names the conversation; on a phone it is just "Message" (lead, after commander's check on 28e9f036),
 *  and a long name is cut elsewhere so it stays on one line. */
/** The owner's agent checklist for a room: every agent, plus any room member the agent list no longer has (laid off), so the
 * owner can still untick it. Such a member shows by its name with "(laid off)", or by its id if the name is gone. */
export function roomPickable(room: { memberIds?: readonly string[]; agents?: readonly { id?: string; agentId?: string; name: string }[] } | object, agents: readonly { id: string; name: string; status: string; profile?: { role?: string }; org?: { manager?: unknown } }[], retired: Readonly<Record<string, string>> = {}): { id: string; name: string; status: string; role?: string; org?: { manager?: unknown } }[] {
  const r = room as { memberIds?: readonly string[]; agents?: readonly { id?: string; agentId?: string; name: string }[] };
  const known = new Set(agents.map((a) => a.id));
  const named = new Map((r.agents ?? []).map((a) => [a.id ?? a.agentId ?? "", a.name]));
  // Named by the laid-off agent's own name (commander, Dec 8); the id only if the name can't be found.
  const orphans = (r.memberIds ?? []).filter((id) => !known.has(id)).map((id) => ({ id, name: retired[id] ?? named.get(id) ?? t("app.laidOffAgent", { id }), status: "stopped", role: t("app.laidOffRole") }));
  return [...agents.map((a) => ({ id: a.id, name: a.name, status: a.status, role: a.profile?.role, ...(a.org ? { org: a.org } : {}) })), ...orphans];
}

export function composerPlaceholder(kind: string, title: string, phone = narrowScreen()): string {
  if (phone) return t("composer.placeholder");
  const name = [...title].length > 24 ? `${[...title].slice(0, 23).join("")}…` : title;
  return t("composer.placeholder.to", { name: `${kind === "room" ? "#" : ""}${name}` });
}
function narrowScreen(): boolean {
  try { return window.matchMedia?.("(max-width: 640px)").matches === true; } catch { return false; }
}
/** #344 [automapal-orcie-fe-2]: whether a media query matches now, kept up to date as the window changes. */
function useMatches(query: string): boolean {
  const now = () => { try { return window.matchMedia?.(query).matches === true; } catch { return false; } };
  const [on, setOn] = useState(now);
  useEffect(() => {
    let mq: MediaQueryList | undefined;
    try { mq = window.matchMedia?.(query); } catch { return; }
    if (!mq) return;
    const sync = () => setOn(mq!.matches);
    sync();
    mq.addEventListener?.("change", sync);
    return () => mq?.removeEventListener?.("change", sync);
  }, [query]);
  return on;
}

/** D116: the member a member DM belongs to, as the owners' view names them (absent until the server sends it). */
function memberNameOf(c: ConversationView): string | undefined {
  const m = (c as { member?: { name?: unknown } }).member;
  return typeof m?.name === "string" && m.name.length > 0 && m.name.length <= 60 ? m.name : undefined;
}

/** D125: whether a room's member list offers "Agents you manage": a member's room view, agents they manage, and not read-only. */
/** The pages only the owner has (#265): a member who lands on one is told so, not shown a blank pane. */
const OWNER_PAGES: ReadonlySet<string> = new Set(["people", "settings", "passwords", "org", "audit", "needs", "tasks", "agents", "reminders"]);
/** #1324 [automapal-orcie-fe-2]: D125, the managed agent a member's DM is with (undefined for any other chat). A member-dm
 *  carries no member ids (the server keeps its agent apart) and is titled with the agent's name, so that is the fallback match. */
export function managedAgentOf<A extends { id: string; name: string }>(c: { kind: string; title: string; memberIds?: readonly string[] } | undefined, managed: readonly A[]): A | undefined {
  if (c?.kind !== "member-dm") return undefined;
  return managed.find((a) => (c.memberIds ?? []).includes(a.id)) ?? managed.find((a) => a.name === c.title);
}
/** #279 [automapal-orcie-frontend]: a member's own DM with this agent (the server names it dm-<agent>-m-<12 hex>). */
function isMemberDmOf(c: { readonly kind: string; readonly id: string; readonly memberIds?: readonly string[] }, agentId: string): boolean {
  return c.kind === "member-dm" && ((c.memberIds ?? []).includes(agentId) || (c.id.startsWith(`dm-${agentId}-m-`) && /^[0-9a-f]{12}$/.test(c.id.slice(agentId.length + 6))));
}
/**
 * #279 [automapal-orcie-frontend]: the member's agents (GET /api/org, which is exactly whose browser they may open, per the
 * #1780 server contract) that are in this conversation: the agent of their DM, or the agents of a room.
 */
/** #279 [automapal-orcie-frontend]: forget the member browser probes that missed, so they are asked again (the same map if none did). */
function dropMisses(m: Readonly<Record<string, boolean>>): Readonly<Record<string, boolean>> {
  return Object.values(m).includes(false) ? Object.fromEntries(Object.entries(m).filter(([, ok]) => ok)) : m;
}
export function memberBrowserCandidates(managed: readonly ManagedOrgAgent[], selected: { readonly kind: string; readonly id: string; readonly memberIds?: readonly string[]; readonly agents?: readonly { readonly id?: string }[] } | undefined): { id: string; name: string }[] {
  if (!selected) return [];
  const here = (id: string) => selected.kind === "member-dm" ? isMemberDmOf(selected, id)
    : selected.kind === "room" ? (selected.memberIds ?? []).includes(id) || (selected.agents ?? []).some((a) => a.id === id) : false;
  return managed.filter((a) => here(a.id)).map(({ id, name }) => ({ id, name }));
}
/**
 * #279 [automapal-orcie-frontend]: a member's org chart from GET /api/org. An agent with no manager among their agents reports to
 * them (the top of the chart); each card opens the member's own chat with that agent, when they have one.
 */
export function memberOrgAgents(managed: readonly ManagedOrgAgent[], conversations: readonly ConversationView[]): OrgChartAgent[] {
  const dmOf = (id: string) => conversations.find((c) => isMemberDmOf(c, id))?.id ?? "";
  return managed.map((a) => ({ id: a.id, name: a.name, status: "", dmId: dmOf(a.id), profile: { role: a.role }, org: { team: a.team, manager: a.manager } }));
}
/** #467: the managed agent a member's DM is with: by the DM's agent id, or by its title from a server that sends no ids. */
export function managedInDm<A extends { id: string; name: string }>(managed: readonly A[], dm: { title: string; memberIds?: readonly string[] }): A | undefined {
  const ids = dm.memberIds ?? [];
  return ids.length > 0 ? managed.find((a) => ids.includes(a.id)) : managed.find((a) => a.name === dm.title);
}
export function managerAddOffered(memberRoom: boolean, managed: readonly unknown[], canSend: boolean | undefined): boolean {
  return memberRoom && managed.length > 0 && canSend !== false;
}

/** #357: the host's room roster, when the server sends it (every host agent and the host owner). Absent on older servers. */
export function mirrorRosterEntries(mirror: object): readonly RoomRosterEntry[] | undefined {
  const r = (mirror as { roster?: unknown }).roster;
  if (!Array.isArray(r)) return undefined;
  return r.filter((e): e is RoomRosterEntry => !!e && typeof e === "object"
    && typeof (e as RoomRosterEntry).name === "string" && typeof (e as RoomRosterEntry).org === "string"
    && ((e as RoomRosterEntry).kind === "person" || (e as RoomRosterEntry).kind === "agent"));
}

/** #174: set by Continue after two-factor set-up, read once by the App that Root mounts next (see the effect in App). */
let focusHomeAfterTwoFactor = false;

export function App({ api, EventSourceImpl, onSession, pollMs = 5000, versionPollMs = 60_000, typingTimeoutMs = 10000, readDelayMs = 800, twoFactor, onSetUpTwoFactor: setUpOutside, onTwoFactorDone, isOwner = true, canSend, signinOutcome }: AppProps) {
  const tr = useT();
  const locale = useLocale(); // memos that bake translated labels into rows recompute when it changes
  const [signedOut, setSignedOut] = useState(false);
  const [ready, setReady] = useState(false);
  // The first load's failure, so it never sits on "Loading…": a 403 is "No access" (with Sign out), anything else "Try again".
  const [loadFail, setLoadFail] = useState<{ kind: "noAccess"; code?: string } | { kind: "failed" } | undefined>(undefined);
  const [loadTry, setLoadTry] = useState(0);
  const [conversations, setConversations] = useState<readonly ConversationView[]>([]);
  // #1639 [automapal-orcie-frontend]: the signed-in person's pinned rooms (GET/PUT /api/me/pins; this browser until the server has them).
  const pins = usePins(api, ready ? api.personId : undefined, ready);
  const [state, dispatch] = useReducer(reducer, undefined, initialState);
  const lastEventRef = useRef(0); // #1631 gap 6 (#8502): the newest stream event, for loadAgents
  lastEventRef.current = state.lastEventId;
  const [location, setLocation] = useState(() => parseLocation(window.location.pathname));
  // D125: a member who manages agents may add them to rooms they post in. Read once per session (and after an add); empty for anyone else.
  // #279 [automapal-orcie-frontend]: read again each time a member opens the org chart, which draws the same list.
  const [managed, setManaged] = useState<readonly ManagedOrgAgent[]>([]);
  // #1317 [automapal-orcie-fe-3]: whether that list has been read, so a manager opening /needs isn't told it is the owner's page first.
  const [managedRead, setManagedRead] = useState(false);
  // #1672 slice 5 [automapal-orcie-fe-2]: bumped by policy.changed, so each "who can do what" table and /api/access/me read again.
  // #1672 GAP_ORG [automapal-orcie-be-2]: and GET /api/org below, which lists the agents a member holds agent.configure on by policy.
  const [policyVersion, setPolicyVersion] = useState(0);
  const memberOrgOpen = !isOwner && location.kind === "org";
  useEffect(() => {
    if (isOwner) return;
    let live = true;
    Promise.resolve().then(() => api.managedOrg()).then((l) => { if (live && Array.isArray(l)) setManaged(l); }, () => undefined).finally(() => { if (live) setManagedRead(true); });
    return () => { live = false; };
  }, [api, isOwner, memberOrgOpen, policyVersion]);
  // #1672 (lead #8168): the D125 agents only. Needs (GET /api/requests) and the browser still check managedBy, so an agent reached
  // only by a policy agent.configure (viaPolicy) stays on the org chart, the profile and room adds, but not on those.
  const managedD125 = useMemo(() => managed.filter((a) => !a.viaPolicy), [managed]);
  // #467 [automapal-orcie-fe-4]: a 403 cannot_send on a manager's Stop, Pause or Resume shows every managed agent as read-only,
  // until the session says the member may send again.
  const [managedRefused, setManagedRefused] = useState(false);
  useEffect(() => { if (canSend === true) setManagedRefused(false); }, [canSend]);
  // The People and Settings pages are offered once this server has them (GET /api/people answers).
  const [ownerPages, setOwnerPages] = useState(false);
  // D153: an owner with a scope gets 403 full_owner_only from People; Usage (Settings) and Activity (Agents) still open for them.
  const [scopedOwner, setScopedOwner] = useState(false);
  // QA-1 [automapal-orcie-frontend]: whether that People check has answered (either way). Audit waits for it, so a scoped
  // owner never sees the full owner's page while it is out.
  const [ownerKnown, setOwnerKnown] = useState(false);
  // Whether the scope came from the session's own scopedOwner (newer server), so a later session saying otherwise is followed.
  const scopedBySession = useRef(false);
  // D125: the approved members, for the org chart's "Reports to" and its person cards (owner only, read when the chart opens).
  const [panel, setPanel] = useState<"none" | "room" | "profile" | "hire" | "managed">("none");
  const [orgPeople, setOrgPeople] = useState<readonly OrgPerson[]>([]);
  // D153: every person's name by id, so a scope confirm can say who gains the agents (an owner is not in orgPeople).
  const [ownerNames, setOwnerNames] = useState<ReadonlyMap<string, string>>(new Map());
  // D125: the profile panel names the manager who wrote a field. #1317 [automapal-orcie-fe-3]: so does an answer on Needs you.
  const orgPeopleWanted = (location.kind === "org" || panel === "profile" || location.kind === "needs") && isOwner && ownerPages; // D153: not for a scoped owner (People is refused)
  useEffect(() => { if (orgPeopleWanted) void loadOrgPeople(); }, [orgPeopleWanted]); // eslint-disable-line react-hooks/exhaustive-deps
  const [, bump] = useState(0);
  // The plan window can step aside for HR's chat (on a phone it covers the screen) and come back with its draft intact.
  const [planHidden, setPlanHidden] = useState(false);

  // Two-factor set-up the owner chose opens as a page in the app, sidebar and all; only a required one takes the whole screen.
  // Two-factor set-up is a page with its own address (/settings/two-factor). Once the recovery codes are on screen, `codesUp`
  // keeps that page mounted (covering the window) whatever the address does next, until the owner presses Continue.
  const [codesUp, setCodesUp] = useState(false);
  // D59: whether Claude is signed in (owner only; undefined while unknown or when this Orcie has no Claude), for the banner and
  // the Home step. `claudeOpen` opens the token card on Settings straight away: from the banner, the Home step, or the return
  // from two-step set-up (`/settings?open=claude`, a fixed value; never `?signin=`, which is the Google outcome Root reads first; the address is cleaned at once).
  const [claudeSignedIn, setClaudeSignedIn] = useState<boolean | undefined>(undefined);
  // Every provider's sign-in, so a DM says up front when its agent's provider isn't signed in (owner's report: an OpenAI agent
  // that never answered).
  const [providerList, setProviderList] = useState<readonly { id: string; label: string; signedIn: boolean }[]>([]);
  const takeProviders = useCallback((ps: readonly { id: string; label: string; signedIn: boolean }[]) => { setProviderList(ps); setClaudeSignedIn(ps.find((p) => p.id === "claude")?.signedIn); }, []);
  const [claudeOpen, setClaudeOpen] = useState(() => {
    if (new URLSearchParams(window.location.search).get("open") !== "claude") return false;
    window.history.replaceState({}, "", window.location.pathname);
    return true;
  });
  const onSetUpTwoFactor = setUpOutside && onTwoFactorDone ? () => {
    setPanel("none");
    window.history.pushState({}, "", formatLocation({ kind: "twofa" }));
    setLocation({ kind: "twofa" });
  } : setUpOutside;
  const [profileAgentId, setProfileAgentId] = useState<string | undefined>(undefined);
  const [typingSeen, setTypingSeen] = useState<Readonly<Record<string, number>>>({});
  const [now, setNow] = useState(() => Date.now());
  const [live, setLive] = useState(true);
  const wasDown = useRef(false);
  const loadAgentsRef = useRef<() => Promise<void>>(async () => undefined);
  // #1794 slice 5b: the open room and its message loader, for the stream handler (room_changed refetches that room's messages).
  const openRoomRef = useRef<{ id: string | undefined; load: (id: string) => Promise<void> }>({ id: undefined, load: async () => undefined });
  // Ids the sidebar already knows, for the stream handler below (HR hires an agent or creates a room: its first event names an unknown id).
  const knownIds = useRef<{ agents: Set<string>; conversations: Set<string> }>({ agents: new Set(), conversations: new Set() });
  // D100: agents moving to another provider; their agent events (each stage, the landing, a failure) refetch the list.
  const switchingIds = useRef<Set<string>>(new Set());
  const listsRefreshing = useRef(false);
  // D100: the agent list's own refresh for switch events. An event that comes in while one runs (the final event right after
  // the DM line, QA on 00f2b0ed) is never dropped: it marks the list stale, and one more refresh runs when this one ends.
  const switchRefresh = useRef<{ running: boolean; again: boolean }>({ running: false, again: false });
  const triedIds = useRef(new Set<string>()); // one refetch per unknown id, so an id the list never shows (not granted) can't loop
  const [stopping, setStopping] = useState(false);
  // #2035 §15.6: the open room's chat-group (`room`) binding, from the channel badge's fetch, for the header's default agent.
  const [chatRoomOf, setChatRoomOf] = useState<{ roomId: string; ch: RoomChannel } | undefined>(undefined);
  const [newMarker, setNewMarker] = useState<{ id: string; unread: number; lastSeq: number } | undefined>(undefined);
  const [thread, setThread] = useState<{ seq: number; error?: string; loaded?: boolean } | undefined>(undefined);
  const threadOverlays = useMatches("(max-width: 900px)"); // #344: where the thread panel is drawn over the chat (styles.css)
  const threadOpener = useRef<HTMLElement | null>(null); // the message control that opened the thread
  const threadBack = useRef<number | undefined>(undefined); // set by an explicit close: return focus to that message
  const [agents, setAgents] = useState<readonly AgentView[]>([]);
  const [allAgents, setAllAgents] = useState<readonly AgentView[]>([]);
  // #1631 gap 6 (#8502): the last stream event before the newest finished GET /api/agents started; see lapsedOffCards.
  const [agentsReadFrom, setAgentsReadFrom] = useState(0);
  const [retiredNames, setRetiredNames] = useState<Readonly<Record<string, string>>>({});
  const [agentsLoaded, setAgentsLoaded] = useState(false);
  // U10: Attach shows once this server stores files (the route answers 501 until then).
  const [filesOk, setFilesOk] = useState(false);
  const [requestsOk, setRequestsOk] = useState(false); // GET /api/session features.requests
  const [invitesOk, setInvitesOk] = useState(false); // GET /api/session features.invites (D98: the pairing record is wired)
  const [tailscaleOk, setTailscaleOk] = useState(false); // features.tailscale (D107: GET /api/tailscale)
  const [lanOk, setLanOk] = useState(false); // GET /api/session features.lan (D136: GET /api/lan)
  const [sharedAgentsOk, setSharedAgentsOk] = useState(false); // features.sharedAgents (C3: share screen and peer budget)
  const [exportsOk, setExportsOk] = useState(false); // GET /api/session features.exports (D131: /api/exports, /api/imports)
  const [vmOk, setVmOk] = useState(false); // GET /api/session features.vm (D75: GET/PUT /api/system/vm)
  const [browserOk, setBrowserOk] = useState(false); // GET /api/session features.browser (B3)
  const [vaultOn, setVaultOn] = useState(false); // GET /api/session features.vault: whether agents can use the vault yet (D57)
  // B3: the agent whose browser panel is open, and the sessions the owner closed (they don't open again by themselves).
  const [browserFor, setBrowserFor] = useState<string | undefined>();
  const browserClosed = useRef<Record<string, number>>({});
  // U9: the Ctrl+K quick switcher. People are read when it opens (owner pages only).
  const [switchOpen, setSwitchOpen] = useState(false);
  const [externalOpen, setExternalOpen] = useState(false);
  const [switchPeople, setSwitchPeople] = useState<readonly PersonView[]>([]);
  // Owner's request: the page shows which version is running (Account menu and Settings).
  // undefined while loading; null when the server didn't say (the call failed, or nothing usable came back).
  // Read at start and every minute, so an open tab notices an update and offers a reload. A failed re-read keeps what
  // was known.
  const [version, setVersion] = useState<AppVersion | null | undefined>(undefined);
  useEffect(() => {
    if (!isOwner) return;
    let live = true;
    const look = () => {
      api.version()
        .then((v) => { if (live) setVersion((old) => (v && old && old.version === v.version && old.build === v.build ? old : v ?? old ?? null)); })
        .catch(() => { if (live) setVersion((old) => old ?? null); });
    };
    look();
    const t = versionPollMs > 0 ? setInterval(look, versionPollMs) : undefined;
    return () => { live = false; if (t) clearInterval(t); };
  }, [api, isOwner, versionPollMs]);
  const stale = pageIsStale(version ?? undefined, WEB_COMMIT);
  const openSwitcher = useCallback(() => {
    setSwitchOpen(true);
    if (isOwner && ownerPages) api.people().then(setSwitchPeople).catch(() => undefined);
  }, [api, isOwner, ownerPages]);
  // U6: the Needs you bell. Read at load (owner); the `request` event keeps it current; the page reports what it read.
  const [needsCount, setNeedsCount] = useState(0);
  // #1317 [automapal-orcie-fe-3]: a manager answers their agents' decision, input and fyi requests on Needs you. The stream sends
  // members no `request` events, so the bell is read at load and every minute (and after a resync), and `memberNeedsTick` makes an
  // open Needs you page read its list again on the same beat.
  const memberNeeds = !isOwner && requestsOk && managedD125.length > 0;
  const [memberNeedsTick, setMemberNeedsTick] = useState(0);
  useEffect(() => {
    if (!memberNeeds) return;
    const t = window.setInterval(() => setMemberNeedsTick((n) => n + 1), 60_000);
    return () => window.clearInterval(t);
  }, [memberNeeds]);
  useEffect(() => {
    if (!memberNeeds) return;
    let live = true;
    Promise.resolve().then(() => api.requests({ state: "open" })).then((r) => { if (live) setNeedsCount(r.requests.filter((q) => MEMBER_KINDS.has(q.kind)).length); }).catch(() => undefined);
    return () => { live = false; };
  }, [api, memberNeeds, memberNeedsTick, state.needsResync]);
  // #1669 slice 4 [automapal-orcie-fe-2] (d1669 §7): to-dos an agent handed this person count on the same bell, owner or member.
  // There is no `todos.changed` stream event yet, so the count is read at load, every minute and after a resync; the Needs you
  // page reports what it reads. A member with to-dos (even one who manages no agent) gets Needs you; `todosSeen` keeps the page
  // theirs after they clear the last one. A server (or a fake) without `todos` reads as none.
  // An owner's read waits until the scope check has answered. #1691 opened the to-do routes to a scoped owner, so they read theirs
  // too; with no full owner's pages, a scoped owner with to-dos gets a Needs you that shows only the to-dos [automapal-orcie-fe-2].
  const hasTodos = typeof (api as Partial<Api>).todos === "function" && (!isOwner || ownerKnown);
  const [todosCount, setTodosCount] = useState(0);
  const [todosRead, setTodosRead] = useState(!hasTodos);
  const [todosSeen, setTodosSeen] = useState(false);
  const [todosTick, setTodosTick] = useState(0);
  useEffect(() => { if (todosCount > 0) setTodosSeen(true); }, [todosCount]);
  useEffect(() => {
    if (!hasTodos) return;
    const t = window.setInterval(() => setTodosTick((n) => n + 1), 60_000);
    return () => window.clearInterval(t);
  }, [hasTodos]);
  useEffect(() => {
    if (!hasTodos) { setTodosRead(true); return; }
    let live = true;
    Promise.resolve().then(() => api.todos()).then((r) => { if (live) setTodosCount(r?.length ?? 0); }, () => undefined).finally(() => { if (live) setTodosRead(true); });
    return () => { live = false; };
  }, [api, hasTodos, todosTick]);
  useEffect(() => { if (state.needsResync) setTodosTick((n) => n + 1); }, [state.needsResync]);
  const memberTodos = !isOwner && todosSeen;
  const ownerTodosOnly = isOwner && ownerKnown && scopedOwner && !ownerPages && todosSeen;
  // D78: people waiting to be let in. They count on the same bell. The Needs you page reads and reports the list.
  const [accessCount, setAccessCount] = useState(0);
  useEffect(() => { if (state.access) setAccessCount(state.access.waiting); }, [state.access]);
  useEffect(() => {
    if (!isOwner || !ownerPages) return;
    let live = true;
    Promise.resolve().then(() => api.accessRequests()).then((r) => { if (live) setAccessCount(r.requests.length); }).catch(() => undefined);
    return () => { live = false; };
  }, [api, isOwner, ownerPages, state.needsResync]);
  useEffect(() => { if (state.needs) setNeedsCount(state.needs.openCount); }, [state.needs]);
  // D94: open security notices count on the same bell; read at load (owner), kept current by the `notices` event.
  const [noticesCount, setNoticesCount] = useState(0);
  useEffect(() => { if (state.notices) setNoticesCount(state.notices.open); }, [state.notices]);
  useEffect(() => {
    if (!isOwner || !ownerPages) return;
    let live = true;
    Promise.resolve().then(() => api.notices()).then((n) => { if (live) setNoticesCount(n.length); }).catch(() => undefined);
    return () => { live = false; };
  }, [api, isOwner, ownerPages, state.needsResync]);
  // D98: incoming Orcie invites showing their code count on the same bell; read at load (owner), kept current by the `invites` event.
  const [invitesCount, setInvitesCount] = useState(0);
  useEffect(() => { if (state.invites) setInvitesCount(state.invites.waiting); }, [state.invites]);
  useEffect(() => {
    if (!isOwner || !ownerPages || !invitesOk) return;
    let live = true;
    Promise.resolve().then(() => api.peerInvites()).then((r) => { if (live) setInvitesCount((r ?? []).filter((i) => i.direction === "in" && i.state === "code" && i.code !== undefined).length); }).catch(() => undefined);
    return () => { live = false; };
  }, [api, isOwner, ownerPages, invitesOk, state.needsResync]);
  const [roomReqCount, setRoomReqCount] = useRoomRequestCount(api, isOwner && ownerPages && invitesOk, state.roomPending?.changes ?? 0);
  // X: an external agent's presence comes from `lastSeenAt`; refresh the agents every 30 s while one exists so it stays current.
  const hasExternal = allAgents.some((a) => a.kind === "external");
  useEffect(() => {
    if (!hasExternal) return;
    const t = window.setInterval(() => { void loadAgentsRef.current(); }, 30_000);
    return () => window.clearInterval(t);
  }, [hasExternal]);
  useEffect(() => {
    if (!isOwner || !ownerPages || !requestsOk) return;
    let live = true;
    Promise.resolve().then(() => api.requests({ state: "open" })).then((r) => { if (live) setNeedsCount(r.openCount); }).catch(() => undefined);
    return () => { live = false; };
  }, [api, isOwner, ownerPages, requestsOk, state.needsResync]);

  // U8: Pause all. Read once at load and after a resync; the owner-only `pause` event keeps it current.
  const [pause, setPause] = useState<{ paused: boolean; since?: string }>({ paused: false });
  // #453: upgrade drain state (owner only), read at load and after a resync; the owner-only `server-drain` event keeps it live.
  const [drain, setDrain] = useState<ServerDrain | undefined>(undefined);
  // #453: GET /api/drain is an optional route; call it only when GET /api/session says features.drain (no 404 console errors on older servers).
  const drainOk = useRef(false);
  const drainKnown = useRef(false);
  // U4: a short note on the home screen after a lay-off.
  const [flash, setFlash] = useState<string | undefined>(undefined);
  // #1660 §6 [automapal-orcie-fe-2]: the sign-in service or the network is down. The member stays signed in and the poll keeps retrying.
  const [connProblem, setConnProblem] = useState<"network" | "signin_unavailable" | undefined>(undefined);
  const outbox = useRef(new Outbox());
  const onSessionRef = useRef(onSession);
  onSessionRef.current = onSession;
  const followScopeRef = useRef((_s: SessionBody): void => undefined);
  const [goneSeen, setGoneSeen] = useState(""); // the room whose 'owner no longer shares it' notice a member dismissed
  const refusedToPost = useRef(false); // the server said this member may not post; cleared by Try again or when the session says canSend again
  useEffect(() => { if (canSend === true || isOwner) refusedToPost.current = false; }, [canSend, isOwner]);
  const goSignedOut = useCallback(() => { outbox.current.freeze(); dispatch({ type: "reset" }); setConversations([]); setSignedOut(true); }, []);
  // #1660 §5 [automapal-orcie-fe-2]: a live view closed 1008 "signed_out" goes to the sign-in page, like a session-ended 401.
  useEffect(() => setLiveSignedOut(goSignedOut), [goSignedOut]);

  // #474 slice 2: the account label of each agent that has one, so a signed-out-account notice can name the account.
  // Parameters are the #474 accounts route (ProviderAccounts) and the agent's providerAccountId; a missing route or a
  // failed read just leaves the notice's generic sentence. [automapal-orcie-fe-4]
  const [agentAccounts, setAgentAccounts] = useState<Readonly<Record<string, string>>>({});
  // Keyed on which agents have a signed-out notice (a sorted id string), not on state.messages, so a new message does not reload accounts.
  const signedOutKey = useMemo(() => {
    const ids = new Set<string>();
    for (const list of Object.values(state.messages)) for (const m of list) {
      const mm = m as { noticeCode?: unknown; noticeReason?: unknown; noticeAgentId?: unknown };
      if ((mm.noticeCode === "provider_signed_out" || mm.noticeReason === "turn.provider_signed_out") && typeof mm.noticeAgentId === "string") ids.add(mm.noticeAgentId);
    }
    return [...ids].sort().join("\n");
  }, [state.messages]);
  useEffect(() => {
    if (!isOwner) { setAgentAccounts((cur) => (Object.keys(cur).length === 0 ? cur : {})); return; }
    // Only fetch accounts for agents that actually have a signed-out-account notice: every agent now carries a default
    // providerAccountId, so fetching for all of them would call the accounts route for providers (e.g. fake) needlessly.
    const noticeIds = new Set<string>(signedOutKey ? signedOutKey.split("\n") : []);
    const list = allAgents.filter((a) => noticeIds.has(a.id) && a.providerId && typeof (a as { providerAccountId?: unknown }).providerAccountId === "string");
    const loadAccounts = (api as { providerAccounts?: (providerId: string) => Promise<readonly ProviderAccount[]> }).providerAccounts;
    if (list.length === 0 || typeof loadAccounts !== "function") { setAgentAccounts((cur) => (Object.keys(cur).length === 0 ? cur : {})); return; }
    const pids = [...new Set(list.map((a) => a.providerId))];
    let live = true;
    Promise.all(pids.map(async (pid) => [pid, await loadAccounts.call(api, pid).catch((e: unknown) => {
      if (live && e instanceof SignedOutError) goSignedOut();
      return [] as readonly ProviderAccount[];
    })] as const)).then((entries) => {
      if (!live) return;
      const byProvider = new Map(entries.map(([pid, accounts]) => [pid, new Map(accounts.map((x) => [x.id, x.label]))]));
      const next: Record<string, string> = {};
      for (const a of list) {
        const id = (a as { providerAccountId?: string }).providerAccountId;
        const label = id ? byProvider.get(a.providerId)?.get(id) : undefined;
        if (label) next[a.id] = label;
      }
      setAgentAccounts(next);
    });
    return () => { live = false; };
  }, [allAgents, api, goSignedOut, isOwner, signedOutKey]);

  const selectedId = location.kind === "conversation" ? location.id : undefined;
  const selected = conversations.find((c) => c.id === selectedId);
  // L3: the tool calls behind each agent reply in the open conversation (owner). Read on open and again shortly after an agent
  // reply lands, since a turn's calls get their reply's seq when it posts.
  const [calls, setCalls] = useState<{ id: string; byReply: ReadonlyMap<number, readonly ActivityEntry[]> } | undefined>(undefined);
  const agentReplies = selectedId ? (state.messages[selectedId] ?? []).filter((m) => m.senderRole === "agent").length : 0;
  useEffect(() => {
    if (!isOwner || !ownerPages || !selectedId) return;
    let live = true;
    const t = setTimeout(() => {
      Promise.resolve().then(() => api.activity({ conversationId: selectedId, limit: 500 }))
        .then((list) => { if (live) setCalls({ id: selectedId, byReply: groupByReply(list) }); })
        .catch(() => undefined);
    }, agentReplies === 0 ? 0 : 400);
    return () => { live = false; clearTimeout(t); };
  }, [api, isOwner, ownerPages, selectedId, agentReplies]);


  // D94: who is signed in (everyone) and, for the owner only, who owns this Orcie and its cloud connection.
  const [account, setAccount] = useState<AccountView>({});
  // D94 switcher: the held sessions are read when the account menu opens; a switch reloads into the other account.
  const switcher = useMemo<SwitcherProps>(() => ({
    load: () => api.heldSessions(),
    onSwitch: async (slot) => { await api.switchSession(slot); reloadInto(); },
    returnPath: () => window.location.pathname,
  }), [api]);
  // D84 step 3 [automapal-orcie-be]: dismissed here, so a session poll that lands before the server has it can't bring it back.
  const [linkNoticeSeen, setLinkNoticeSeen] = useState(false);
  const dismissLinkNotice = (): void => { setLinkNoticeSeen(true); void api.cloudLinkNoticeSeen().catch(() => setLinkNoticeSeen(false)); };
  // #1633 [automapal-orcie-fe-3]: the session's permission keys (undefined from an older server: today's view).
  const [perms, setPerms] = useState<readonly PermissionKey[] | undefined>(undefined);
  const gates = shellGates(perms);
  const followAccount = useCallback((s: unknown) => {
    const a = parseAccount(s); setAccount((cur) => (JSON.stringify(cur) === JSON.stringify(a) ? cur : a));
    const p = parsePerms((s as { perms?: unknown } | null)?.perms); setPerms((cur) => (samePerms(cur, p) ? cur : p));
  }, []);

  // Load the session and the conversation list once.
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const session0 = await api.session();
        // D136: the server's word comes first: "lan" shows the banner; "local" or "public" (a plain-http Tailscale address,
        // D107, is encrypted by the tunnel) takes the URL check's banner away. Without `via`, the URL check stands.
        if (api.listener === "lan") mountNotEncryptedBanner(document, window.location, true);
        else if (api.listener !== undefined) unmountNotEncryptedBanner();
        followAccount(session0);
        const features = Api.features(session0);
        const list = await api.conversations();
        if (!live) return;
        outbox.current = new Outbox();
        setConversations(list);
        // Agent details (HR pin, resources) are nice to have; the app works without them.
        void loadAgents();
        // Optional route groups: called only when the server says it serves them (no 501s, so no console errors).
        takeFeatures(features);
        // D153 (#484 follow-up): a session that says it is a scoped owner's needs no People probe, and skips the full-owner reads
        // below (providers, pause, drain) that the server would refuse with 403. An older server doesn't say: the probe decides.
        scopedBySession.current = isOwner && api.scopedOwner;
        if (isOwner && api.scopedOwner) { setScopedOwner(true); setOwnerKnown(true); }
        if (isOwner && !api.scopedOwner) fullOwnerReads(features.drain, () => live);
        setSignedOut(false); noteSignedIn();
        setReady(true);
      } catch (e) {
        if (!live) return;
        if (e instanceof SignedOutError) { goSignedOut(); return; }
        // 2fa_required is the two-step screen's (Root reads the session again); every other refusal or failure is said here.
        if (e instanceof ApiError && e.code === "2fa_required") return;
        setLoadFail(e instanceof ApiError && e.status === 403 ? { kind: "noAccess", ...(e.code ? { code: e.code } : {}) } : { kind: "failed" });
      }
    })();
    return () => { live = false; };
  }, [api, goSignedOut, loadTry]);


  // Optional route groups: called only when the server says it serves them (no 501s, so no console errors).
  function takeFeatures(features: ReturnType<typeof Api.features>): void {
    setFilesOk(features.files); setRequestsOk(features.requests); setBrowserOk(features.browser); setVaultOn(features.vault); setVmOk(features.vm); setInvitesOk(features.invites); setExportsOk(features.exports); setLanOk(features.lan); setTailscaleOk(features.tailscale); setSharedAgentsOk(features.sharedAgents); drainOk.current = features.drain;
  }
  // The People probe (an older server doesn't say scopedOwner: its 403 decides) and the full-owner reads a scoped owner skips.
  function fullOwnerReads(drainOn: boolean, live: () => boolean): void {
    Promise.resolve().then(() => api.people()).then(() => { if (live()) setOwnerPages(true); }).catch((e: unknown) => { if (live() && e instanceof ApiError && e.status === 403 && e.code === "full_owner_only") setScopedOwner(true); }).finally(() => { if (live()) setOwnerKnown(true); });
    Promise.resolve().then(() => api.providers()).then((ps) => { if (live()) takeProviders(ps); }).catch(() => undefined);
    Promise.resolve().then(() => api.pauseState()).then((p) => { if (live() && !pauseEventSeen.current) setPause(p); }).catch(() => undefined);
    if (drainOn) Promise.resolve().then(() => api.drainStatus()).then((d) => { if (live() && !drainEventSeen.current) setDrain(d); }).catch(() => undefined);
  }
  // #484 nit [automapal-orcie-fe-2]: a later session that changes the owner's scope is followed. Only a session's own word is
  // followed: on an older server (no scopedOwner field) the People probe decided, and polls change nothing.
  function followScope(s: SessionBody): void {
    if (!isOwner) return;
    if (api.scopedOwner && !scopedBySession.current) {
      scopedBySession.current = true; takeFeatures(Api.features(s)); setOwnerPages(false); setScopedOwner(true); setOwnerKnown(true);
    } else if (!api.scopedOwner && scopedBySession.current) {
      scopedBySession.current = false; const features = Api.features(s); takeFeatures(features); setScopedOwner(false); setOwnerKnown(false); fullOwnerReads(features.drain, () => true);
    }
  }
  followScopeRef.current = followScope;

  // An event is newer than any GET still in flight, so once one has arrived a slower GET answer is ignored (QA on 0ee6c9b).
  const pauseEventSeen = useRef(false);
  useEffect(() => { if (state.pause) { pauseEventSeen.current = true; setPause(state.pause); } }, [state.pause]);
  useEffect(() => { if (state.needsResync && isOwner && !api.scopedOwner) { pauseEventSeen.current = false; Promise.resolve().then(() => api.pauseState()).then((p) => { if (!pauseEventSeen.current) setPause(p); }).catch(() => undefined); } }, [state.needsResync]); // eslint-disable-line react-hooks/exhaustive-deps
  const drainEventSeen = useRef(false);
  useEffect(() => { if (state.serverDrain) { drainEventSeen.current = true; drainKnown.current = true; setDrain(state.serverDrain); } }, [state.serverDrain]);
  useEffect(() => { if (state.needsResync && isOwner && (drainOk.current || drainKnown.current)) { drainEventSeen.current = false; Promise.resolve().then(() => api.drainStatus()).then((d) => { if (!drainEventSeen.current) setDrain(d); }).catch(() => undefined); } }, [state.needsResync]); // eslint-disable-line react-hooks/exhaustive-deps

  // Live stream. A revoke ends everything; a resync means refetch.
  useEffect(() => {
    if (!ready) return;
    const stream = openStream({ ...(EventSourceImpl ? { EventSourceImpl: EventSourceImpl as never } : {}), onError: () => { setLive(false); wasDown.current = true; }, onOpen: () => {
      setLive(true);
      // Live state (typing, activity, agent status) is not replayed: after a reconnect, drop what we
      // had and take current status from the server.
      if (wasDown.current) {
        wasDown.current = false; dispatch({ type: "clear-live" }); void loadAgentsRef.current();
        // #453: the drain banner is current state, not replayed; read it again after a reconnect when the server serves the route.
        if (drainOk.current || drainKnown.current) {
          drainEventSeen.current = false;
          void Promise.resolve().then(() => api.drainStatus()).then((d) => { if (!drainEventSeen.current) setDrain(d); }).catch(() => undefined);
        }
      }
      // The initial list read happens before this stream opens, and the server does not replay events before it: read the
      // conversations on every open (a first open too) so a reply in that gap still shows its unread count and preview.
      // C4 #359: live remote-agent state isn't replayed either, so a reconnect's rooms show the state the server holds now.
      void api.conversations().then((l) => setConversations(l)).catch((e) => { if (e instanceof SignedOutError) goSignedOut(); });
    }, onEvent: (ev) => {
      setLive(true);
      if (ev.type === "session-revoked") { goSignedOut(); return; }
      // #1633 [automapal-orcie-fe-3]: the owner saved this person's role; its keys replace the session's, with no reload. The server
      // sends it only to streams of people who hold that role now, and an event with no valid list leaves the menus as they are.
      if (ev.type === "perms.changed") { const p = parsePerms(ev.perms); if (p) setPerms((cur) => (samePerms(cur, p) ? cur : p)); return; }
      // #1672 slice 5 [automapal-orcie-fe-2]: a policy was added or removed. The tables and per-resource verbs read again, and so
      // does the session, whose keys may follow the change.
      if (ev.type === "policy.changed") {
        setPolicyVersion((n) => n + 1);
        void api.session().then(followAccount).catch((e: unknown) => { if (e instanceof SignedOutError) goSignedOut(); });
        return;
      }
      // A new agent or room (HR's tool, another tab) shows up without a reload: an event for an id we don't have refetches the lists.
      const k = knownIds.current;
      const unknownAgent = ev.type === "agent" && k.agents.size > 0 && !k.agents.has(ev.agentId);
      const unknownConv = (ev.type === "conversation" && !k.conversations.has(ev.conversationId)) || (ev.type === "message" && !k.conversations.has(ev.message.conversationId));
      const unknownId = ev.type === "agent" ? ev.agentId : ev.type === "conversation" ? ev.conversationId : ev.type === "message" ? ev.message.conversationId : "";
      if ((unknownAgent || unknownConv) && !listsRefreshing.current && !triedIds.current.has(unknownId)) {
        triedIds.current.add(unknownId);
        listsRefreshing.current = true;
        void Promise.all([loadAgentsRef.current(), api.conversations().then((l) => setConversations(l))])
          .catch((e) => { if (e instanceof SignedOutError) goSignedOut(); })
          .finally(() => { listsRefreshing.current = false; });
      }
      else if (ev.type === "agent" && (switchingIds.current.has(ev.agentId) || (ev as { providerSwitch?: unknown }).providerSwitch !== undefined)) {
        const r = switchRefresh.current;
        if (r.running) r.again = true;
        else {
          const run = (): void => {
            r.running = true; r.again = false;
            void loadAgentsRef.current().catch((e) => { if (e instanceof SignedOutError) goSignedOut(); })
              .finally(() => { r.running = false; if (r.again) run(); });
          };
          run();
        }
      }
      // C4: a system line (an agent joined or left, a share ended) can change who is in the room, and a host ending a shared room
      // sends the guest nothing else; refetch the list once so the header, the avatars and the mirror bar follow without a reload.
      // A guest left or the host cut or removed someone (room_changed) says the same without a line in the room.
      else if (((ev.type === "message" && ev.message.senderRole === "system") || ev.type === "room_changed") && !listsRefreshing.current) {
        listsRefreshing.current = true;
        void api.conversations().then((l) => setConversations(l))
          .catch((e) => { if (e instanceof SignedOutError) goSignedOut(); })
          .finally(() => { listsRefreshing.current = false; });
      }
      // #1794 slice 5b: a held file was let in or deleted (or a guest file's mark changed) with no per-message event, so the open
      // room's messages are read again and the merge puts the new attachment state on the card. Other rooms read theirs on open.
      if (ev.type === "room_changed" && ev.conversationId === openRoomRef.current.id) void openRoomRef.current.load(ev.conversationId);
      dispatch({ type: "event", ev });
    } });
    return () => stream.close();
  }, [ready, EventSourceImpl, goSignedOut]);

  // Session recheck every few seconds, as a fallback to the stream.
  useEffect(() => {
    if (!ready || pollMs <= 0) return;
    const t = setInterval(() => {
      api.session().then((s) => { setConnProblem(undefined); followAccount(s); onSessionRef.current?.(s); followScopeRef.current(s); }).catch((e) => {
        if (e instanceof SignedOutError) { goSignedOut(); return; }
        const p = classify(e);
        if (p?.kind === "retry") setConnProblem(p.reason);
      });
      // A member is told nothing when a room is taken away (its events just stop), so look at the list again.
      if (!isOwner) {
        api.conversations().then((list) => { setConversations((cur) => (JSON.stringify(cur) === JSON.stringify(list) ? cur : list)); })
          .catch((e) => { if (e instanceof SignedOutError) goSignedOut(); });
      }
    }, pollMs);
    return () => clearInterval(t);
  }, [api, ready, pollMs, goSignedOut, isOwner]);

  // Messages of the open conversation, and again after a resync.
  const loadMessages = useCallback(async (id: string) => {
    try { dispatch({ type: "load", id, messages: await api.messages(id) }); dispatch({ type: "read", id }); }
    catch (e) { if (e instanceof SignedOutError) goSignedOut(); }
  }, [api, goSignedOut]);
  openRoomRef.current = { id: ready && selected ? selected.id : undefined, load: loadMessages };
  useEffect(() => { if (ready && selected) void loadMessages(selected.id); }, [ready, selected?.id, loadMessages]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!state.needsResync || signedOut) return;
    (async () => {
      try {
        setConversations(await api.conversations());
        void loadAgentsRef.current();
        if (selectedId) await loadMessages(selectedId);
        dispatch({ type: "resync-done" });
      } catch (e) { if (e instanceof SignedOutError) goSignedOut(); }
    })();
  }, [state.needsResync, signedOut, api, selectedId, loadMessages, goSignedOut]);

  useEffect(() => {
    const onPop = () => setLocation(parseLocation(window.location.pathname));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // A live message confirms a pending send when its echoed clientMessageId matches.
  useEffect(() => {
    for (const list of Object.values(state.messages)) {
      for (const m of list) if (m.clientMessageId) outbox.current.confirmByClientMessageId(m.clientMessageId);
    }
  }, [state.messages]);

  // Open a thread: fetch the parent and its replies into state; a failure keeps the panel open with a notice.
  const openThread = useCallback(async (seq: number) => {
    if (!selectedId) return;
    const from = document.activeElement;
    threadOpener.current = from instanceof HTMLElement && from.closest('[data-testid="message"]') ? from : null;
    setThread({ seq });
    try {
      const t = await api.thread(selectedId, seq);
      dispatch({ type: "load", id: selectedId, messages: [t.parent, ...t.replies] });
      setThread((x) => (x?.seq === seq ? { ...x, loaded: true } : x)); // [automapal-orcie-fe-3] the announcer's baseline
    } catch (e) {
      if (e instanceof SignedOutError) { goSignedOut(); return; }
      setThread({ seq, error: "refresh failed", loaded: true });
    }
  }, [api, selectedId, goSignedOut]);
  useEffect(() => { setThread(undefined); }, [selectedId]);
  // Room chat a11y [automapal-orcie-fe]: closing the thread (Close or Esc) put focus on <body>. It goes back to the control
  // that opened the thread, or to the message's own thread button when that control is gone (WCAG 2.4.3).
  const closeThread = () => { threadBack.current = thread?.seq; setThread(undefined); };
  useEffect(() => {
    const seq = threadBack.current;
    if (thread || seq === undefined) return;
    threadBack.current = undefined;
    const opener = threadOpener.current;
    threadOpener.current = null;
    if (!focusLost()) return;
    const row = document.querySelector(`[data-testid="message"][data-seq="${seq}"]`);
    const el = opener?.isConnected && row?.contains(opener) ? opener : row?.querySelector<HTMLElement>('[data-testid="open-thread"], [data-testid="reply-action"]');
    el?.focus();
  }, [thread]);
  // A search hit inside a thread opens that thread once its conversation is open (U9).
  const [threadAfterOpen, setThreadAfterOpen] = useState<{ id: string; seq: number } | undefined>(undefined);
  useEffect(() => {
    if (!threadAfterOpen || threadAfterOpen.id !== selectedId) return;
    setThreadAfterOpen(undefined);
    void openThread(threadAfterOpen.seq);
  }, [threadAfterOpen, selectedId, openThread]);
  // A search hit outside a thread: focus goes to its message once it is shown (the count makes a second hit count again).
  const [hitFocus, setHitFocus] = useState<{ id: string; n: number } | undefined>(undefined);
  // U9: message search through the quick switcher; a hit opens at its message (and its thread for a reply).
  const [searchOk, setSearchOk] = useState(true);
  const searchMessages = useCallback(async (q: string): Promise<readonly SwitchItem[]> => {
    if (!searchOk) return [];
    try {
      const hits = await api.searchMessages(q);
      return hits.map((h) => {
        const conv = conversations.find((c) => c.id === h.conversationId);
        const where = conv ? (conv.kind === "room" ? `#${conv.title}` : conv.title) : "";
        return {
          key: `m-${h.conversationId}-${h.seq}`, kind: "message" as const, label: h.senderName, sub: where, snippet: h.snippet, marks: h.marks,
          run: () => {
            const at = h.parentSeq ?? h.seq;
            window.history.pushState({}, "", formatLocation({ kind: "conversation", id: h.conversationId, seq: at }));
            setPanel("none");
            setLocation({ kind: "conversation", id: h.conversationId, seq: at });
            if (h.parentSeq !== undefined) setThreadAfterOpen({ id: h.conversationId, seq: h.parentSeq });
            else setHitFocus((f) => ({ id: h.conversationId, n: (f?.n ?? 0) + 1 }));
          },
        };
      });
    } catch (e) {
      if (e instanceof SignedOutError) goSignedOut();
      else if (e instanceof ApiError && e.status === 501) setSearchOk(false);
      return [];
    }
  }, [api, conversations, searchOk, goSignedOut]);
  // Remember how many were unread when the conversation opened, for the "New" divider.
  useEffect(() => {
    if (!selectedId) { setNewMarker(undefined); return; }
    const c = conversations.find((x) => x.id === selectedId);
    setNewMarker({ id: selectedId, unread: c ? (state.unread[selectedId] ?? c.unread) : 0, lastSeq: c?.lastSeq ?? 0 });
  }, [selectedId, conversations.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  // Remember when each agent was last reported typing in the open conversation, and tick so stale ones drop.
  const typingHere = selectedId ? state.typing[selectedId] ?? [] : [];
  useEffect(() => {
    if (typingHere.length === 0) return;
    const t = Date.now();
    setTypingSeen((prev) => { const next = { ...prev }; for (const id of typingHere) next[id] = t; return next; });
    setNow(t);
  }, [typingHere.join("|")]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (typingHere.length === 0) return;
    const tick = setInterval(() => setNow(Date.now()), Math.max(50, Math.min(1000, typingTimeoutMs / 2)));
    return () => clearInterval(tick);
  }, [typingHere.length, typingTimeoutMs]);
  const typingNow = liveTyping(typingHere, typingSeen, now, typingTimeoutMs);
  // §9.7 [automapal-orcie-fe-3]: the status cards of external agents working here (a stale one drops with its typing line).
  // #1631 gap 6: also a done card, and one whose agent is blocked or offline, with the reason (visibleCards).
  // #1631 gap 6: an off card stays only while its agent is blocked. Once it is not, by an agent list (and Pause all) read after
  // the off event, the claim has lapsed: drop the card, so a Pause all or a disconnect later cannot bring back its old task and
  // clock. A pause or a limit reaches GET /api/agents after the off, so an off reads the agents again first (#8502). A member
  // has no agent list: nothing can block for them, so their off cards lapse at once.
  const offRead = useRef(0);
  useEffect(() => {
    const need = newestOffEvent(state.externalCards);
    if (!isOwner || need <= agentsReadFrom || need <= offRead.current) return;
    offRead.current = need;
    const from = state.lastEventId;
    void Promise.all([api.agents(), api.scopedOwner ? undefined : api.pauseState().catch(() => undefined)]).then(([list, p]) => {
      setAllAgents(list); setAgentsLoaded(true);
      if (p && !pauseEventSeen.current) setPause(p);
      setAgentsReadFrom((r) => Math.max(r, from));
    }).catch((e) => { if (e instanceof SignedOutError) goSignedOut(); });
  }, [state.externalCards, agentsReadFrom]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const which = lapsedOffCards(state.externalCards, allAgents, pause.paused, isOwner ? agentsReadFrom : Number.MAX_SAFE_INTEGER);
    if (which.length) dispatch({ type: "cards-lapse", which });
  }, [state.externalCards, allAgents, pause.paused, agentsReadFrom, isOwner]);
  const cardsHere = useMemo(() => visibleCards(selectedId ? state.externalCards?.[selectedId] ?? {} : {}, allAgents, pause.paused, typingNow, Date.now()),
    [selectedId, state.externalCards, typingNow.join("|"), allAgents, pause.paused, now]); // eslint-disable-line react-hooks/exhaustive-deps
  // An invited person has no agent list: the agents of their rooms, by name, are the @names shown as chips.
  const mentionAll = useMemo(() => ["user", ...new Set([...allAgents.map((a) => a.name),
    ...conversations.flatMap((c) => (c as { agents?: readonly { name: string }[] }).agents ?? []).map((a) => a.name)])], [allAgents, conversations]); // names shown as @mention chips in message text
  const agentNames = useMemo(() => Object.fromEntries(allAgents.map((a) => [a.id, a.name])), [allAgents]);
  // In a room, only its current agents get a chip: an @name of an agent that left (or never joined) is plain text (owner, Dec 8).
  // A laid-off agent still in the open room has no row in the agent list: look its name up once, for the owner's checklist.
  const retiredAsked = useRef(new Set<string>());
  useEffect(() => {
    if (!isOwner || !agentsLoaded || !selected || selected.kind !== "room" || selected.mirror) return;
    const missing = ((selected as { memberIds?: readonly string[] }).memberIds ?? []).filter((id) => !allAgents.some((x) => x.id === id) && !retiredAsked.current.has(id));
    if (missing.length === 0) return;
    for (const id of missing) retiredAsked.current.add(id);
    void (api.retiredAgents?.() ?? Promise.resolve([])).then((l) => setRetiredNames((m) => ({ ...m, ...Object.fromEntries(l.map((x) => [x.id, x.name])) }))).catch(() => undefined);
  }, [isOwner, agentsLoaded, selected, allAgents, api]);
  // Agents with their live status from the stream, and the conversations where an agent is working.
  // Set during render, not in an effect: an event that arrives after the lists are on screen but before effects have run
  // must already see them, or a just-hired agent's event is taken as known-empty and never refetched (QA, flaky "HR just hired").
  knownIds.current = useMemo(() => ({ agents: new Set(allAgents.map((a) => a.id)), conversations: new Set(conversations.map((x) => x.id)) }), [allAgents, conversations]);
  switchingIds.current = useMemo(() => new Set(allAgents.filter((a) => (a as { providerSwitch?: unknown }).providerSwitch).map((a) => a.id)), [allAgents]);
  const agentsLive = useMemo(() => allAgents.map((a) => ({ ...a, status: state.agents[a.id] ?? a.status, workingIn: state.agentWorkingIn[a.id] ?? a.workingIn, browserStatus: state.agentBrowser?.[a.id] ?? a.browserStatus })), [allAgents, state.agents, state.agentWorkingIn, state.agentBrowser]);
  // D119: in a room another Orcie shares, agents set to "Don't add to shared rooms" aren't offered (members stay listed so they
  // can be taken out); the server refuses such an add anyway.
  const sharedPick = (room: ConversationView) => {
    const all = roomPickable(room, agentsLive, retiredNames);
    const s = sharingOf(room);
    const members = (room as { memberIds?: readonly string[] }).memberIds ?? [];
    if (s.sharedWith.length === 0 && s.remoteMembers.length === 0) return { agents: all, hiddenNote: undefined };
    const off = new Set(allAgents.filter((a) => a.sharedRooms === false && !members.includes(a.id)).map((a) => a.id));
    return { agents: all.filter((a) => !off.has(a.id)), hiddenNote: off.size ? NO_SHARED_TEXT.pickerHidden(off.size) : undefined };
  };
  const workingIn = useMemo(() => {
    const set = new Set(Object.entries(state.typing).filter(([, ids]) => ids.length > 0).map(([cid]) => cid));
    for (const a of agentsLive) for (const at of workingPlaces(a as StatusAgent)) set.add(at);
    return set;
  }, [state.typing, agentsLive]);
  // The server marks a conversation read when its messages are fetched. A message that lands while
  // the conversation is open has been seen, so fetch the newest one (debounced) to keep the
  // server's unread count, and so the sidebar badge after leaving, true.
  const openCount = selectedId ? (state.messages[selectedId] ?? []).length : 0;
  const seenCount = useRef<{ id: string | undefined; n: number }>({ id: undefined, n: 0 });
  const currentId = useRef<string | undefined>(undefined);
  currentId.current = selectedId;
  useEffect(() => {
    if (!ready || !selectedId) return;
    const prev = seenCount.current;
    seenCount.current = { id: selectedId, n: openCount };
    if (prev.id !== selectedId || openCount <= prev.n) return;
    const id = selectedId;
    let done = false;
    const markRead = () => { if (done) return; done = true; api.messages(id, { limit: 1 }).then(() => dispatch({ type: "read", id })).catch(() => undefined); };
    const t = setTimeout(markRead, readDelayMs);
    // Leaving the conversation (the cleanup runs after a render with a new selection) flushes the
    // pending "read" instead of dropping it.
    return () => { clearTimeout(t); if (!done && currentId.current !== id) markRead(); };
  }, [openCount, selectedId, ready, api, readDelayMs]);
  // Who can be @-mentioned: the agents in the open room. DMs have one agent and need no mention.
  const baseMentionables = useMemo(() => {
    if (!selected || selected.kind !== "room") return [];
    // An invited person can't read the agent list; the server tells them the room's agents by name. Those that answer them come
    // first, and the others say so, the same words as the room's member list.
    const roomAgents = (selected as { agents?: readonly { name: string; answersYou: boolean; id?: string }[] }).agents;
    if (!isOwner && roomAgents) {
      return [...roomAgents].sort((a, b) => Number(b.answersYou) - Number(a.answersYou))
        .map((a) => ({ id: a.id ?? `name:${a.name}`, name: a.name, role: a.answersYou ? undefined : "doesn't answer you" }));
    }
    const ids = new Set((selected as { memberIds?: readonly string[] }).memberIds ?? []);
    return allAgents.filter((a) => ids.has(a.id)).map((a) => ({ id: a.id, name: a.name, role: a.profile?.role || undefined }));
  }, [selected, allAgents, isOwner]);
  // Working here: typing (live) plus agents whose status says they are working here (survives a reload).
  const statusHere = workingByStatus(agentsLive as readonly StatusAgent[], selectedId);
  const workingNow = [...typingNow, ...statusHere.filter((id) => !typingNow.includes(id))];
  const workingHere = [...new Set([...(selectedId ? state.typing[selectedId] ?? [] : []), ...statusHere])];
  const workingAgents = workingNow.map((id) => ({
    agentId: id, name: agentsLive.find((a) => a.id === id)?.name ?? id, calls: (selectedId ? state.activity[selectedId]?.[id] : undefined) ?? [],
  }));
  // D77: tool-call input and output, owner only; the loader is stable so the calls' buttons don't re-render for it.
  const detailLoader = useMemo(() => (isOwner ? (id: number | string) => api.activityDetail(id) : undefined), [api, isOwner]);
  async function stopWorking() {
    const ids = selected?.kind === "owner-dm" && openAgent ? [openAgent.id] : workingHere;
    if (ids.length === 0) return;
    setStopping(true);
    try { await Promise.all(ids.map((id) => api.stopAgent(id))); }
    catch (e) { if (e instanceof SignedOutError) goSignedOut(); }
    finally { setStopping(false); }
  }
  // #208: the activity row's Stop, one agent only. A failed stop throws back to the row, which offers Stop again.
  async function stopOne(agentId: string) {
    try { await api.stopAgent(agentId); }
    catch (e) { if (e instanceof SignedOutError) goSignedOut(); throw e; }
  }
  // C4 #359, host side: the remote agents of the open room, with the live `room_activity` state (owner stream) over the
  // state fetched with the room view. Only the state and tool label travel; never a call's arguments or output.
  // The live map is kept by stream-state once the #359 contract is on main; read through a local shape so this branch also
  // builds against the contract copy on main today.
  const roomSharing = useMemo((): { sharedWith: readonly SharedOrg[]; remoteMembers: readonly RemoteMember[]; invitesPending: readonly PendingInvite[] } => {
    if (!selected || selected.kind !== "room" || !isOwner || selected.mirror) return { sharedWith: [], remoteMembers: [], invitesPending: [] };
    const s = sharingOf(selected);
    const live = (state as { roomActivity?: Readonly<Record<string, Readonly<Record<string, { readonly state: "idle" | "working" | "browsing"; readonly tool?: string }>>>> }).roomActivity?.[selected.id];
    return { ...s, remoteMembers: withRemoteActivity(s.remoteMembers, live) };
  }, [selected, isOwner, state]);
  const roomMembers = selected?.kind === "room"
    ? ((selected as { memberIds?: readonly string[] }).memberIds ?? []).map((id) => agentsLive.find((a) => a.id === id)).filter((a): a is NonNullable<typeof a> => !!a)
        .map((a) => ({ id: a.id, name: a.name, role: a.profile?.role ?? "", status: workingHere.includes(a.id) && a.status !== "browsing" ? "working" : a.status }))
    : undefined;
  // #357: in a guest's mirror the roster lists the host's agents and the host owner, so the header shows everyone in the room
  // before any of them has posted (as the host's header already does with its remote members).
  const mirrorRoster = useMemo(() => (selected?.mirror ? mirrorRosterEntries(selected.mirror) : undefined), [selected]);
  // C4, host side: the header counts the other Orcies' agents in the room too (named with their org, no profile). C3 #359:
  // each carries its shared live state (idle when the server has none yet) and the tool label only, never its work; they stay
  // without an id so no local profile editor is offered.
  const headerMembers = roomMembers && isOwner && !selected?.mirror
    ? [...roomMembers, ...roomSharing.remoteMembers.map((m) => ({
        name: m.name, remote: true, status: m.state ?? "idle", role: t("header.remoteFrom", { org: m.org }),
        ...(m.tool ? { tool: m.tool } : {}),
      }))] : roomMembers;
  // C4 #359, guest mirror: the host's own agents in the room, from the list's hostActivity overlaid with the live
  // `room_activity` events (owner only, as is the mirror), plus our own agents added to the mirror. Host agents stay
  // `remote` (dot + tool label only, no profile button) and are named by the server; an older server's missing name
  // falls back to a generic line.
  const mirrorLive = selected?.mirror
    ? (state as { roomActivity?: Readonly<Record<string, Readonly<Record<string, { readonly state: "idle" | "working" | "browsing"; readonly tool?: string; readonly name?: string }>>>> }).roomActivity?.[selected.id]
    : undefined;
  const mirrorHost = selected?.mirror && isOwner ? mirrorHostAgents(selected.mirror, mirrorLive) : [];
  const hostRow = (h: (typeof mirrorHost)[number], org: string) => ({
    name: h.name ?? t("mirror.hostAgent", { org }),
    remote: true, status: h.activity.state, role: t("header.remoteFrom", { org }),
    ...(h.activity.tool ? { tool: h.activity.tool } : {}),
  });
  // #357 roster (every host agent + the host owner) when the server sends it; with live #359 state on each host agent
  // by name. An older server without a roster falls back to the host agents carrying hostActivity/room_activity.
  const mirrorMembers = selected?.mirror && isOwner ? (() => {
    const own = selected.mirror.agents.map((a) => {
      const ag = agentsLive.find((x) => x.id === a.agentId);
      return { id: a.agentId, name: a.name, role: tr("mention.yours"), status: workingHere.includes(a.agentId) && ag?.status !== "browsing" ? "working" : (ag?.status ?? "idle") };
    });
    if (!mirrorRoster) return [...own, ...mirrorHost.map((h) => hostRow(h, selected.mirror!.hostOrg))];
    const used = new Set<string>();
    const rosterRows = mirrorRoster.map((r) => {
      if (r.kind === "person") return { name: r.name, role: t("header.remoteFrom", { org: r.org }), status: "idle" };
      const h = mirrorHost.find((x) => x.name === r.name);
      if (h) used.add(h.agentId);
      return {
        name: r.name, remote: true, role: t("header.remoteFrom", { org: r.org }),
        status: h?.activity.state ?? "idle",
        ...(h?.activity.tool ? { tool: h.activity.tool } : {}),
      };
    });
    // A live host agent the last roster didn't name yet (just added, or a roster from before it existed).
    return [...own, ...rosterRows, ...mirrorHost.filter((h) => !used.has(h.agentId)).map((h) => hostRow(h, selected.mirror!.hostOrg))];
  })() : undefined;
  const headerMemberList = selected?.mirror ? mirrorMembers : headerMembers;
  // A member's view of a room: the server says who is in it and which agents answer them. Absent from an older server and for the owner.
  const sel = selected as { people?: readonly { name: string; you?: true }[]; agents?: readonly { name: string; answersYou: boolean; id?: string }[] } | undefined;
  const memberRoster = !isOwner && selected?.kind === "room" && (sel?.people || sel?.agents) ? { people: sel?.people ?? [], agents: sel?.agents ?? [] } : undefined;
  const hrDmId = allAgents.find((a) => agentRole(a) === "hr")?.dmId;
  const openAgent = selected?.kind === "owner-dm" ? agentsLive.find((a) => a.dmId === selected.id) : undefined;
  const managedAgent = isOwner ? undefined : managedAgentOf(selected, managed);
  // #1672 slice 5 [automapal-orcie-fe-2]: what a member may do on the agent or room open now; the buttons follow it, and the
  // session's gates when the server can't say. The owner holds everything and isn't asked.
  const memberDmAgent = !isOwner && selected?.kind === "member-dm" ? managedInDm(managed, selected) : undefined;
  const agentMe = useAccessMe(api, !isOwner && (memberDmAgent ?? managedAgent) ? `agent:${(memberDmAgent ?? managedAgent)!.id}` : undefined, policyVersion, goSignedOut);
  const roomMe = useAccessMe(api, !isOwner && selected?.kind === "room" && !selected.mirror ? `room:${selected.id}` : undefined, policyVersion, goSignedOut);
  // B3: agents here whose browser is on (the DM's agent, or a room's members), and the panel that opens by itself when one of
  // them starts browsing (spec 07.1 inline view). Owner only, and only when the server says the browser exists.
  // #279 [automapal-orcie-frontend]: a member has no agent list (no browser flag), so each of their agents here is asked once
  // for its browser; one that answers gets the same button and panel as the owner's. No browser (409) or no access (404): none.
  const memberCandidates = useMemo(() => (isOwner || !browserOk ? [] : memberBrowserCandidates(managedD125, sel as never)), [isOwner, browserOk, managedD125, sel]);
  const [memberBrowser, setMemberBrowser] = useState<Readonly<Record<string, boolean>>>({});
  const memberProbe = memberCandidates.map((a) => a.id).filter((id) => memberBrowser[id] === undefined).join(",");
  useEffect(() => {
    if (!memberProbe) return;
    let gone = false;
    for (const id of memberProbe.split(",")) {
      api.browserView(id).then((v) => { if (gone) return; dispatch({ type: "browser-seed", agentId: id, state: v }); setMemberBrowser((m) => ({ ...m, [id]: true })); },
        () => { if (!gone) setMemberBrowser((m) => ({ ...m, [id]: false })); });
    }
    return () => { gone = true; };
  }, [memberProbe, api]);
  // #279 nit [automapal-orcie-frontend]: a miss (no browser yet, or no access yet) isn't final: it is asked again when the open
  // conversation changes, and every 30 s (with polling on) while one of this conversation's agents still has none.
  useEffect(() => { setMemberBrowser(dropMisses); }, [selected?.id]);
  const memberMiss = memberCandidates.some((a) => memberBrowser[a.id] === false);
  useEffect(() => {
    if (!memberMiss || pollMs <= 0) return;
    const t = setInterval(() => setMemberBrowser(dropMisses), Math.max(30_000, pollMs));
    return () => clearInterval(t);
  }, [memberMiss, pollMs]);
  const browserAgents: readonly { id: string; name: string }[] = useMemo(() => {
    if (!browserOk || !selected) return [];
    if (!isOwner) return memberCandidates.filter((a) => memberBrowser[a.id] === true);
    const ids = selected.kind === "owner-dm" ? (openAgent ? [openAgent.id] : []) : selected.kind === "room" ? ((selected as { memberIds?: readonly string[] }).memberIds ?? []) : [];
    return ids.map((id) => allAgents.find((a) => a.id === id)).filter((a): a is AgentView => !!a && (a as { browser?: boolean }).browser === true);
  }, [isOwner, browserOk, selected, openAgent, allAgents, memberCandidates, memberBrowser]);
  const browsers = state.browsers;
  useEffect(() => { setBrowserFor(undefined); }, [selectedId]);
  useEffect(() => {
    if (browserFor || !browsers) return;
    const a = browserAgents.find((x) => { const b = browsers[x.id]; return b && (b.active || b.helpPending) && browserClosed.current[x.id] !== b.session; });
    if (a) setBrowserFor(a.id);
  }, [browserAgents, browsers, browserFor]);
  // Help requests from any agent, wherever the owner is (B4). The stream only tells about changes, so read each browser's state
  // once at load: a request made before this page opened still shows (only a request: browsing alone doesn't open views).
  // Only a running browser can hold a request; an idle agent's browser is stopped (D62), and asking it would only get 503s.
  const browserIds = useMemo(() => (isOwner && browserOk ? agentsLive.filter((a) => (a as { browser?: boolean }).browser === true && a.kind !== "external" && a.browserStatus === "running").map((a) => a.id).sort().join(",") : ""), [isOwner, browserOk, agentsLive]);
  useEffect(() => {
    if (!browserIds) return;
    let gone = false;
    for (const id of browserIds.split(",")) {
      api.browserView(id).then((v) => { if (!gone && v.helpPending) dispatch({ type: "browser-seed", agentId: id, state: v }); }).catch(() => undefined);
    }
    return () => { gone = true; };
  }, [browserIds, api]);
  const helpAsks: readonly HelpAsk[] = useMemo(() => (isOwner && browserOk && browsers
    ? allAgents.filter((a) => browsers[a.id]?.helpPending).map((a) => ({ id: a.id, name: a.name, reason: browsers[a.id]?.helpReason }))
    : []), [isOwner, browserOk, browsers, allAgents]);
  const helpAgents = useMemo(() => new Set(helpAsks.map((h) => h.id)), [helpAsks]);
  const openHelp = (agentId: string) => {
    const a = allAgents.find((x) => x.id === agentId);
    if (!a) return;
    delete browserClosed.current[agentId];
    if (browserAgents.some((x) => x.id === agentId)) setBrowserFor(agentId);
    else openDm(a.dmId); // the panel opens by itself there: the request is pending and wasn't closed
    // a11y pass [automapal-orcie-fe]: the notice's Open leaves focus in the view, on the control that helps (Take, or typing once held).
    focusAfter({ testid: browsers?.[agentId]?.holder === "owner" ? "browser-type-text" : "browser-take" });
  };
  // #955 [automapal-orcie-fe-4]: Dismiss on a help notice ends the request; the agent is told the owner declined.
  const dismissHelp = async (agentId: string) => {
    const v = await api.browserDecline(agentId);
    dispatch({ type: "browser-set", agentId, state: v });
  };
  const closeBrowser = () => {
    if (browserFor) {
      browserClosed.current[browserFor] = browsers?.[browserFor]?.session ?? 0;
      // a11y pass [automapal-orcie-fe]: Close (or Escape on the view) returns focus to that agent's browser button, not <body>.
      focusAfter({ testid: "browser-open", row: browserFor, rowTestid: "browser-open", rowAttr: "id" });
    }
    setBrowserFor(undefined);
  };
  const browserAgent = browserFor ? browserAgents.find((a) => a.id === browserFor) : undefined;
  const browserButton = browserAgents.length > 0 ? (
    <span className="browser-buttons">
      {browserAgents.filter((a) => selected?.kind === "owner-dm" || selected?.kind === "member-dm" || browsers?.[a.id]?.active || browsers?.[a.id]?.helpPending).map((a) => {
        const b = browsers?.[a.id];
        const label = b?.helpPending ? tr("app.browser.help", { name: a.name }) : tr(b?.active ? "app.browser.active" : "app.browser.open", { name: a.name });
        return (
          <button key={a.id} type="button" className={`browser-open${b?.active ? " active" : ""}${b?.helpPending ? " help" : ""}`} data-testid="browser-open" data-id={a.id}
            aria-pressed={browserFor === a.id} aria-label={label} title={label}
            onClick={() => (browserFor === a.id ? closeBrowser() : setBrowserFor(a.id))}>
            <Icon name="browser" />{selected?.kind === "room" ? <span className="browser-open-name">{a.name}</span> : null}{b?.active || b?.helpPending ? <span className="browser-dot" aria-hidden="true" /> : null}
          </button>
        );
      })}
    </span>
  ) : undefined;
  const profileAgent = profileAgentId ? agentsLive.find((a) => a.id === profileAgentId) : undefined;
  // No size for an external agent (another machine) or a host agent (no container; D114).
  const openResources = openAgent && openAgent.kind !== "external" && openAgent.kind !== "host" ? resourcesOf(openAgent) : undefined;
  const messages = useMemo(() => (selectedId ? state.messages[selectedId] ?? [] : []), [state.messages, selectedId]);
  // D111, owner only: another Orcie's agents in the room, and the names both sides use. On the host they come from remoteMembers;
  // in a guest's mirror, from the host's roster (#357) and any host agent seen posting on an older server.
  const dup = useMemo(() => {
    const none = { remote: [] as { id: string; name: string; org: string }[], clash: new Set<string>(), selfOrg: undefined as string | undefined };
    if (!isOwner || !selected || selected.kind !== "room") return none;
    const selfOrg = typeof (selected as { selfOrg?: unknown }).selfOrg === "string" && (selected as { selfOrg: string }).selfOrg.trim() ? (selected as { selfOrg: string }).selfOrg : undefined;
    const ours = selected.mirror ? selected.mirror.agents.map((a) => a.name) : baseMentionables.map((m) => m.name);
    const seen = new Map<string, { id: string; name: string; org: string }>();
    if (selected.mirror) {
      // Our own agents' posts come back through the mirror too; only the host's agents are "theirs".
      const mine = new Set(selected.mirror.agents.map((a) => a.agentId));
      for (const r of mirrorRoster ?? []) if (r.kind === "agent") seen.set(`${nameKey(r.name)}@${r.org}`, { id: `remote-roster:${r.org}:${nameKey(r.name)}`, name: r.name, org: r.org });
      for (const m of messages) if (m.senderRole === "agent" && m.senderOrg && !mine.has(m.senderId)) {
        const k = `${nameKey(m.senderName)}@${m.senderOrg}`;
        if (!seen.has(k)) seen.set(k, { id: `remote:${m.senderId}`, name: m.senderName, org: m.senderOrg });
      }
    } else for (const m of sharingOf(selected).remoteMembers) seen.set(m.agentId, { id: `remote:${m.agentId}`, name: m.name, org: m.org });
    const remote = [...seen.values()];
    return { remote, clash: clashKeys(ours, remote.map((r) => r.name)), selfOrg };
  }, [isOwner, selected, baseMentionables, messages, mirrorRoster]);
  const mentionables = useMemo(() => (dup.remote.length === 0 ? baseMentionables
    : [...baseMentionables, ...dup.remote.map((r) => remoteMentionable(r.id, r.name, r.org, dup.clash))]), [baseMentionables, dup, locale]);
  // D111 in the guest's mirror (QA on 6d066491): from here a plain @name means our own agent (the host's `qualifiedOnly`), so ours
  // are offered plain and every host agent (from the roster, #357, or seen posting) is offered as from <host>, as @name@<host> on a clash.
  const mirrorMentionables = useMemo(() => {
    if (!selected?.mirror) return [];
    return [...selected.mirror.agents.map((a) => ({ id: a.agentId, name: a.name, role: tr("mention.yours") })),
      ...dup.remote.map((r) => remoteMentionable(r.id, r.name, r.org, dup.clash))];
  }, [selected, dup, locale]);
  // Names shown as @mention chips in the open room's message text. In a shared room both sides chip the other Orcie's
  // agents too, using the same names and hueOf(name): the host from remoteMembers, the guest from the mirror roster
  // (and a live host agent the roster doesn't name yet). A removed agent's name is still plain text.
  const mentionHere = useMemo(() => {
    if (!selected || selected.kind !== "room") return mentionAll;
    if (selected.mirror) {
      return ["user", ...new Set([
        ...selected.mirror.agents.map((a) => a.name),
        ...(selected.mirror.roster ?? []).filter((r) => r.kind === "agent").map((r) => r.name),
        ...mirrorHost.map((h) => h.name).filter((n): n is string => !!n),
        ...dup.remote.map((r) => r.name),
      ])];
    }
    const ids = (selected as { memberIds?: readonly string[] }).memberIds ?? [];
    const named = (selected as { agents?: readonly { name: string }[] }).agents ?? [];
    return ["user", ...new Set([
      ...ids.map((id) => agentNames[id]).filter((n): n is string => !!n),
      ...named.map((a) => a.name),
      ...sharingOf(selected).remoteMembers.map((m) => m.name),
    ])];
  }, [selected, mentionAll, agentNames, mirrorHost, dup]);
  const ownOrg = useMemo(() => (dup.clash.size > 0 && dup.selfOrg ? (m: MessageView) => ownOrgOf(m, dup.selfOrg, dup.clash) : undefined), [dup]);
  // The "New" divider: counting back from the last message at open, skip the owner's own messages
  // (they never count as unread) and anything that arrived after opening, so it stays put.
  const newFromSeq = useMemo(() => {
    if (!newMarker || newMarker.id !== selectedId || newMarker.unread <= 0) return undefined;
    const tops = messages.filter((x) => x.parentSeq === undefined && (newMarker.lastSeq <= 0 || x.seq <= newMarker.lastSeq));
    let left = newMarker.unread;
    let first: number | undefined;
    for (let i = tops.length - 1; i >= 0 && left > 0; i--) {
      if (tops[i]!.senderRole === "owner") continue;
      first = tops[i]!.seq; left--;
    }
    return first;
  }, [newMarker, selectedId, messages]);
  // The conversation that is open counts as read: the server marks it read when its messages are fetched.
  const unreadFromStream = (c: ConversationView): ConversationView => ({ ...c, unread: c.id === selectedId ? 0 : (state.unread[c.id] ?? c.unread) });
  const shown = useMemo(() => conversations.map(unreadFromStream), [conversations, state.unread, selectedId]); // eslint-disable-line react-hooks/exhaustive-deps

  const unreadTotal = shown.filter((c) => c.kind !== "agent-pair" && !isEndedRoom(c)).reduce((n, c) => n + c.unread, 0);
  useEffect(() => { document.title = pageTitle(unreadTotal, selected); }, [unreadTotal, selected?.id, selected?.title, selected?.kind]); // eslint-disable-line react-hooks/exhaustive-deps
  // Phone only: Home is the sidebar, so the checklist opens over it from the "Get started" row, and Back closes it.
  const [homeOnPhone, setHomeOnPhone] = useState(false);
  // #167: Back from the phone's checklist puts focus on the "Get started" row that opened it, not on <body>.
  const focusAfter = useFocusAfter();
  // #174 [automapal-orcie-frontend]: Get started's chat steps open a DM and the step's button goes away; focus goes to the composer.
  const openFromGs = (run: () => void) => () => { focusAfter({ testid: "composer-input" }); run(); };
  // #174: Continue after the recovery codes restarts the app (Root's restart), so focus fell to <body> on Home; once Home shows,
  // it goes to the phone's "Get started" row or the checklist title (Settings, when `then` leads there, focuses its own title).
  useEffect(() => {
    if (!focusHomeAfterTwoFactor) return;
    if (location.kind !== "home") { focusHomeAfterTwoFactor = false; return; }
    const shown = (id: string) => { const e = document.querySelector<HTMLElement & { checkVisibility?: () => boolean }>(`[data-testid="${id}"]`); return e && (typeof e.checkVisibility !== "function" || e.checkVisibility()) ? e : undefined; };
    const el = shown("gs-phone") ?? shown("gs-title");
    if (!el) return; // not loaded yet: the next render tries again
    focusHomeAfterTwoFactor = false;
    if (focusLost()) el.focus();
  });
  const closeGsPhone = () => {
    setHomeOnPhone(false);
    focusAfter({ testid: "gs-phone" }); // #167: Back on the phone checklist returns focus to its sidebar row
  };
  useEffect(() => { if (location.kind !== "home") setHomeOnPhone(false); }, [location.kind]);
  // Audit log Back (a phone only): the page goes away, so focus returns to the sidebar row that opened it, not the page body.
  const focusAfterBack = useFocusAfter();
  function goHome() {
    setHomeOnPhone(false);
    window.history.pushState({}, "", "/");
    setLocation({ kind: "home" });
    setPanel("none");
  }
  function openById(id: string) {
    window.history.pushState({}, "", formatLocation({ kind: "conversation", id, seq: undefined }));
    setLocation({ kind: "conversation", id, seq: undefined });
  }
  async function loadAgents() {
    if (!isOwner) return; // #492 [automapal-orcie-fe-4]: GET /api/agents is an owner route, a member gets 404
    const from = lastEventRef.current;
    try { setAllAgents(await api.agents()); setAgentsLoaded(true); setAgentsReadFrom((r) => Math.max(r, from)); }
    catch (e) { if (e instanceof SignedOutError) goSignedOut(); }
  }
  loadAgentsRef.current = loadAgents;
  // Hiring goes through HR (the owner asks in HR's DM); the form is only for a setup with no HR agent.
  const [prefill, setPrefill] = useState<{ text: string; nonce: number; id: string } | undefined>(undefined);
  // + Hire opens the hire wizard; it writes a request into HR's message box, and HR does the hiring.
  // The HR onboarding window (legacy parity): HR's chat on the left, the agent plan on the right. The plan is sent to HR as a
  // message, and HR does the hiring as always (no second way to hire).
  // #463: Hire moves focus into the form (by keyboard it was up to 32 Tabs away); HR's own plan opening it doesn't.
  const [hireFocus, setHireFocus] = useState(0);
  // Closed, it forgets the press: a plan from HR that opens it later mounts it with 0 and leaves focus alone.
  useEffect(() => { if (panel !== "hire") { setPlanHidden(false); setHireFocus(0); } }, [panel]);
  // Focus after the Hire window closes, hides or shows again (it dropped to the page body): the chat's message box, or the
  // form's name field. The target can mount a render or two later (a new DM loads first), so it is tried after each render
  // for a few seconds, then forgotten. [automapal-orcie-fe]
  const hireFocusNext = useRef<{ sel: string; until: number } | undefined>(undefined);
  const focusAfterHire = (sel: string) => { hireFocusNext.current = { sel, until: Date.now() + 3000 }; bump((n) => n + 1); };
  useEffect(() => {
    const next = hireFocusNext.current;
    if (!next) return;
    if (Date.now() > next.until) { hireFocusNext.current = undefined; return; }
    const el = document.querySelector<HTMLElement>(next.sel);
    if (!el || el.closest("[hidden]")) return;
    hireFocusNext.current = undefined;
    el.focus();
  });
  function hire() {
    const hr = allAgents.find((a) => agentRole(a) === "hr");
    if (!hr) return;
    openById(hr.dmId);
    setPanel("hire");
    setHireFocus((n) => n + 1);
  }
  // HR's proposed plan (propose_plan): the live event, or the latest one read from the server. It is read when the window
  // opens (after a reload), and in HR's chat each time HR writes, so a plan whose live event was missed (the stream was
  // reconnecting) still arrives. The first plan read in this page is the baseline: one HR made before then doesn't open the
  // window by itself.
  const [readPlan, setReadPlan] = useState<HirePlanView | undefined>(undefined);
  const planBaseline = useRef<string | undefined>(undefined);
  const hrReplies = hrDmId ? (state.messages[hrDmId] ?? []).filter((m) => m.senderRole === "agent").length : 0;
  const inHrChat = selectedId !== undefined && selectedId === hrDmId;
  useEffect(() => {
    if ((panel !== "hire" && !inHrChat) || !hrDmId || !isOwner) return;
    let live = true;
    api.hirePlan(hrDmId).then((p) => {
      if (!live) return;
      if (planBaseline.current === undefined) planBaseline.current = p?.at ?? "";
      setReadPlan(p);
    }, () => undefined);
    return () => { live = false; };
  }, [panel, inHrChat, hrReplies, hrDmId, isOwner, api]);
  const livePlan = hrDmId ? state.hirePlans?.[hrDmId] : undefined;
  // A plan the owner already sent to HR doesn't fill the window again (the server keeps HR's last plan until a restart).
  const [sentPlanAt, setSentPlanAt] = useState<string | undefined>(undefined);
  const newest = livePlan && (!readPlan || Date.parse(livePlan.at) >= Date.parse(readPlan.at)) ? livePlan : readPlan;
  const hirePlan = newest && (!sentPlanAt || Date.parse(newest.at) > Date.parse(sentPlanAt)) ? newest : undefined;
  // A new plan from HR while the owner is in HR's chat opens the plan beside it (once per plan; closing it keeps it closed).
  const shownPlan = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!hirePlan || shownPlan.current === hirePlan.at || planBaseline.current === hirePlan.at) return;
    shownPlan.current = hirePlan.at;
    if (inHrChat && panel === "none") setPanel("hire");
    else if (inHrChat && panel === "hire") setPlanHidden(false);
  }, [hirePlan, inHrChat, panel]);
  // D114: "Run on this Mac" shows in the plan for any owner (a4a1c94b), while host agents are on (read when the plan opens).
  const [hostOn, setHostOn] = useState(false);
  useEffect(() => {
    if (panel !== "hire" || !isOwner) { setHostOn(false); return; }
    let live = true;
    Promise.resolve().then(() => api.hostAgents()).then((v) => { if (live) setHostOn(v?.on === true); }, () => { if (live) setHostOn(false); });
    return () => { live = false; };
  }, [panel, isOwner, api]);
  // The owner hires a host agent directly (HR's hire tool never makes one), then its org place, then opens its DM.
  async function hireHost(h: HostHire) {
    const made = await api.createAgent({ name: h.name, providerId: "claude", ...(h.model ? { model: h.model } : {}), ...(h.providerAccountId ? { providerAccountId: h.providerAccountId } : {}), host: { folder: h.folder },
      profile: { role: h.role, ...(h.skills ? { skills: h.skills } : {}), ...(h.startingMemory ? { startingMemory: h.startingMemory } : {}) } });
    const manager = h.managerName ? allAgents.find((a) => a.name === h.managerName)?.id : undefined;
    if (h.team || h.purpose || manager) {
      // The agent exists by now: a refused org change mustn't read as a failed hire, so it is left for Profile.
      try { await api.updateAgent(made.id, { org: { ...(h.team ? { team: h.team } : {}), ...(manager ? { manager } : {}), ...(h.purpose ? { responsibilities: h.purpose } : {}) } }); }
      catch (e) { if (e instanceof SignedOutError) { goSignedOut(); return; } }
    }
    // Its DM is new: read the agents and the conversations again before opening it, or it opens as "not found".
    await Promise.all([loadAgentsRef.current(), refreshConversations()]);
    setPanel("none");
    openById(made.dmId);
    focusAfterHire("#message-box");
  }
  // #195: link a new host agent to a tmux session already running on the Mac. The session is untouched (Orcie never
  // starts, restarts or stops it); optional profile/org fields are applied after the link, then its DM opens. [automapal-orcie-fe-4]
  async function linkHost(h: HostLinkHire) {
    const made = await api.linkHostAgent({ name: h.name, session: h.session, ...(h.model ? { model: h.model } : {}) });
    const profile = { ...(h.role ? { role: h.role } : {}), ...(h.skills ? { skills: h.skills } : {}), ...(h.startingMemory ? { startingMemory: h.startingMemory } : {}) };
    const manager = h.managerName ? allAgents.find((a) => a.name === h.managerName)?.id : undefined;
    const org = h.team || h.purpose || manager ? { ...(h.team ? { team: h.team } : {}), ...(manager ? { manager } : {}), ...(h.purpose ? { responsibilities: h.purpose } : {}) } : undefined;
    if (Object.keys(profile).length > 0 || org) {
      // The agent exists by now: a refused profile/org change mustn't read as a failed link, so it is left for Profile.
      try { await api.updateAgent(made.id, { ...(Object.keys(profile).length > 0 ? { profile } : {}), ...(org ? { org } : {}) }); }
      catch (e) { if (e instanceof SignedOutError) { goSignedOut(); return; } }
    }
    await Promise.all([loadAgentsRef.current(), refreshConversations()]);
    setPanel("none");
    openById(made.dmId);
    focusAfterHire("#message-box");
  }
  async function sendPlan(text: string) {
    const hr = allAgents.find((a) => agentRole(a) === "hr");
    if (!hr) return;
    if (hirePlan) setSentPlanAt(hirePlan.at);
    await sendMessage(api, outbox.current, hr.dmId, text, undefined, undefined);
    bump((n) => n + 1);
    if (outbox.current.isFrozen()) goSignedOut();
    setPanel("none");
    focusAfterHire("#message-box");
  }
  function toHr(text: string) {
    const hr = allAgents.find((a) => agentRole(a) === "hr");
    if (!hr) return;
    openById(hr.dmId);
    setPanel("none");
    setPrefill({ text, nonce: Date.now(), id: hr.dmId });
  }
  async function showRoomForm() {
    setPanel("room");
    try { setAgents(await api.agents()); } catch (e) { if (e instanceof SignedOutError) goSignedOut(); }
  }
  function editProfile(agentId: string) { setProfileAgentId(agentId); setPanel("profile"); }
  async function saveProfile(agentId: string, change: AgentChange) {
    try {
      let note: string | undefined;
      let updated;
      try { updated = await api.updateAgent(agentId, change); }
      catch (e) {
        // While the browser is held on the server (409 browser_unavailable), save the rest rather than lose it.
        const { browser, ...rest } = change;
        if (!(e instanceof ApiError && e.code === "browser_unavailable" && browser !== undefined && Object.keys(rest).length > 0)) throw e;
        updated = await api.updateAgent(agentId, rest);
        note = t("app.savedNoBrowser");
      }
      setAllAgents((list) => list.map((a) => (a.id === updated.id ? updated : a)));
      setPanel("none");
      if (note) setFlash(note);
    } catch (e) { if (e instanceof SignedOutError) goSignedOut(); throw e; }
  }
  // C4: the Share panel lists active pairings, fetched each time it opens.
  const loadPaired = useCallback(async () => (await api.peers()).peers.filter((p) => p.state === "active").map((p) => ({ id: p.id, name: p.name, connected: p.connected })), [api]);
  // byo-agents §9.6 [automapal-orcie-frontend]: another Orcie's agents waiting to join this room (stable per room, so the panel loads once
  // each time it opens); a room.external_ask notice's button opens that panel.
  // byo-agents §9.5 [automapal-orcie-fe-3]: the people a room policy can list, loaded when the owner opens the list (owner only).
  const loadPolicyPeople = useCallback(async () => (await api.people()).filter((p) => p.state === "approved").map((p) => ({ id: p.id, name: p.displayName, owner: p.role === "owner" })), [api]);
  const loadExternalAsks = useCallback(() => (selectedId ? api.externalAgents(selectedId) : Promise.resolve([])), [api, selectedId]);
  const [membersReq, setMembersReq] = useState<{ id: string; n: number } | undefined>(undefined);
  useEffect(() => { setMembersReq(undefined); }, [selectedId]);
  async function refreshConversations() {
    try { setConversations(await api.conversations()); } catch (e) { if (e instanceof SignedOutError) goSignedOut(); else throw e; }
  }
  async function createRoom(body: CreateRoomBody & { readonly connectorConsent?: readonly string[] }) {
    try {
      const r = await api.createRoom(body);
      setConversations(await api.conversations());
      setPanel("none");
      openById(r.id);
      // #276 [automapal-orcie-frontend]: the form goes with its Create button, so focus goes on to the new room's message box.
      focusAfterHire("#message-box");
    } catch (e) { if (e instanceof SignedOutError) goSignedOut(); throw e; }
  }
  function open(c: ConversationView) {
    setPanel("none");
    window.history.pushState({}, "", formatLocation({ kind: "conversation", id: c.id, seq: undefined }));
    setLocation({ kind: "conversation", id: c.id, seq: undefined });
  }
  /** Older history for the open conversation; resolves to how many messages arrived. */
  async function loadOlder(id: string): Promise<number> {
    const have = (state.messages[id] ?? []).filter((m) => m.parentSeq === undefined);
    const first = have[0]?.seq;
    if (first === undefined || first <= 1) return 0;
    try {
      const got = await api.messages(id, { before: first, topOnly: true });
      if (got.length > 0) dispatch({ type: "load", id, messages: got });
      return got.length;
    } catch (e) { if (e instanceof SignedOutError) goSignedOut(); throw e; }
  }
  /** After a refused post: ask the server again whether this member may post, so the page follows the owner's change. */
  function recheckSession() { api.session().then((s) => { onSessionRef.current?.(s); }).catch(() => undefined); }
  function retryPending(clientId: string) { void resend(api, outbox.current, clientId).then((why) => { if (why === "cannot_send") { refusedToPost.current = true; recheckSession(); } bump((n) => n + 1); }); }
  // D128: Retry repeats the POST with the same clientMessageId (the same post on the host); Delete removes this Orcie's copy of a
  // failed post. Each refetches the conversation afterwards, so a page fetched before the change can't leave the line stale.
  async function retryDelivery(m: MessageView) {
    if (!m.clientMessageId) return;
    try {
      const r = await api.postMessage(m.conversationId, { text: m.text, clientMessageId: m.clientMessageId });
      dispatch({ type: "load", id: m.conversationId, messages: [r.message] });
    } catch (e) {
      if (e instanceof SignedOutError) { goSignedOut(); return; }
      throw new Error(deliveryErrorText(e));
    } finally { void loadMessages(m.conversationId); }
  }
  async function deleteDelivery(m: MessageView) {
    try { await api.deleteMessage(m.conversationId, m.seq); dispatch({ type: "remove", id: m.conversationId, seq: m.seq }); }
    catch (e) {
      if (e instanceof SignedOutError) { goSignedOut(); return; }
      if (e instanceof ApiError && e.status === 404) { dispatch({ type: "remove", id: m.conversationId, seq: m.seq }); return; } // already gone
      throw new Error(deliveryErrorText(e));
    } finally { void loadMessages(m.conversationId); }
  }
  function discardPending(clientId: string) { outbox.current.discard(clientId); bump((n) => n + 1); }
  async function send(text: string, parentSeq?: number, attachmentIds?: readonly string[]) {
    if (!selectedId) return;
    if (parentSeq === undefined) setPrefill(undefined);
    const why = await sendMessage(api, outbox.current, selectedId, text, parentSeq, attachmentIds);
    if (why === "cannot_send") { refusedToPost.current = true; recheckSession(); } // this send only: an older failed message does not count
    bump((n) => n + 1);
    if (outbox.current.isFrozen()) goSignedOut();
  }

  // The test-only "fake" provider (dev and e2e servers) is no AI provider the owner signed in to: leave it out of the provider
  // step and the Claude banner, so a fake-mode server reads like a fresh install (release CI on d65e3ab5).
  const realProviders = providerList.filter((p) => p.id !== "fake");
  // Item 5: the owner's first chat with an agent (not HR), for Get started's first message and answer steps: the worker DM that
  // has gone furthest, else the first hired worker's.
  const workerDms = allAgents.filter((a) => agentRole(a) !== "hr" && a.dmId)
    .map((a) => ({ agent: a, dm: conversations.find((c) => c.id === a.dmId) })).filter((x) => x.dm !== undefined);
  const firstChat = [...workerDms].sort((x, y) => (y.dm!.lastSeq - x.dm!.lastSeq))[0];
  const firstChatStage = useFirstChatStage(api, isOwner && firstChat ? { id: firstChat.dm!.id, lastSeq: firstChat.dm!.lastSeq } : undefined);

  // D122: an agent's password request, carried from Needs you to Passwords (in memory only; it holds no secret). Leaving
  // Passwords drops it (hooks sit above the early returns), so opening the page later starts plain.
  const [passwordAsk, setPasswordAsk] = useState<PasswordAsk | undefined>(undefined);
  useEffect(() => { if (location.kind !== "passwords") setPasswordAsk(undefined); }, [location.kind]);
  if (signedOut) {
    return (
      <SignedOut api={api} outcome={signinOutcome} />
    );
  }
  const signOutNow = () => { noteSignedOutByHand(); void api.logout().catch(() => null).then((next) => (next ? reloadInto() : goSignedOut())); };
  // Owner bug (D136): two-step not set up yet, over an address that needs it: say how, never "No access".
  if (!ready && loadFail?.kind === "noAccess" && loadFail.code === "2fa_setup_required") return <SetupTwoStepFirstScreen lan={api.listener === "lan"} onRetry={() => window.location.reload()} onSignOut={signOutNow} />;
  if (!ready && loadFail?.kind === "noAccess") return <NoAccessScreen onSignOut={signOutNow} code={loadFail.code} />;
  if (!ready && loadFail?.kind === "failed") return <LoadFailedScreen onSignOut={signOutNow} onRetry={() => { setLoadFail(undefined); setLoadTry((n) => n + 1); }} />;
  const threadCovers = threadOverlays && panel === "none" && !!selected && !!thread && messages.some((x) => x.seq === thread.seq);
  if (!ready) return <main className="loading"><p>{tr("common.loading")}</p></main>;

  const unknown = location.kind === "unknown" || (location.kind === "conversation" && !selected);
  // A member whose room was taken away: say so plainly, and offer the first room they still have (members have no Home).
  const firstMemberRoom = !isOwner ? unarchived(conversations).find((c) => c.kind === "room") : undefined;
  const memberGone = !isOwner && ready && location.kind === "conversation" && !selected && goneSeen !== location.id;
  const page = location.kind === "people" || location.kind === "settings" ? location.kind : undefined;
  // #265 [automapal-orcie-frontend]: a member at an owner's page (People, Settings, Passwords, the org chart...) got a blank pane,
  // or an empty org chart; say it is the owner's page and offer the first room they have.
  // #279 [automapal-orcie-frontend]: except the org chart, which shows a member the agents that report to them (GET /api/org).
  // #1317 [automapal-orcie-fe-3]: and Needs you, for a manager (or while it isn't known yet whether they manage any agent).
  // #1456 [automapal-orcie-fe-3]: and Settings, which lists a member's Notifications only.
  const memberOwnerPage = !isOwner && OWNER_PAGES.has(location.kind) && location.kind !== "org" && location.kind !== "settings"
    && !(location.kind === "needs" && ((requestsOk && (memberNeeds || !managedRead)) || memberTodos || !todosRead));
  const linkParam = page === "settings" ? new URLSearchParams(window.location.search).get("link") : null;
  const linkPending = linkParam === "pending";
  const linkFailed = linkParam === "failed";
  const orgOpen = location.kind === "org";
  const passwordsOpen = location.kind === "passwords";
  function openPasswords() {
    setPanel("none");
    window.history.pushState({}, "", formatLocation({ kind: "passwords" }));
    setLocation({ kind: "passwords" });
  }
  const auditOpen = location.kind === "audit";
  const needsOpen = location.kind === "needs";
  function openNeeds() {
    setPanel("none");
    window.history.pushState({}, "", formatLocation({ kind: "needs" }));
    setLocation({ kind: "needs" });
  }
  const tasksOpen = location.kind === "tasks";
  function openTasks() {
    setPanel("none");
    window.history.pushState({}, "", formatLocation({ kind: "tasks" }));
    setLocation({ kind: "tasks" });
  }
  const agentsOpen = location.kind === "agents";
  function openAgents() {
    setPanel("none");
    window.history.pushState({}, "", formatLocation({ kind: "agents" }));
    setLocation({ kind: "agents" });
  }
  const remindersOpen = location.kind === "reminders";
  function openReminders(agentId?: string) {
    setPanel("none");
    const loc = { kind: "reminders" as const, agentId };
    window.history.pushState({}, "", formatLocation(loc));
    setLocation(loc);
  }
  function openAudit() {
    setPanel("none");
    window.history.pushState({}, "", formatLocation({ kind: "audit" }));
    setLocation({ kind: "audit" });
  }
  function openOrg() {
    setPanel("none");
    window.history.pushState({}, "", formatLocation({ kind: "org" }));
    setLocation({ kind: "org" });
  }
  async function loadOrgPeople() {
    if (!isOwner || !ownerPages) return; // D153: People is a full owner's list
    try {
      const all = await api.people();
      setOrgPeople(all.filter((p) => p.role === "member" && p.state === "approved").map((p) => ({ id: p.id, name: p.displayName || "A member" })));
      setOwnerNames(new Map(all.filter((p) => p.displayName).map((p) => [p.id, p.displayName])));
    }
    catch (e) { if (e instanceof SignedOutError) goSignedOut(); }
  }
  async function saveOrg(agentId: string, org: Partial<AgentOrg>, confirmAgents?: readonly string[], confirmScope?: readonly string[]) {
    try {
      const updated = await api.updateAgent(agentId, { org, ...(confirmAgents ? { confirmAgents } : {}), ...(confirmScope ? { confirmScope } : {}) });
      // D125: a person's reach changed, so People's "Manages" line and the chart's person cards are read again.
      if (org.managerPerson !== undefined || org.manager !== undefined) void loadOrgPeople();
      setAllAgents((list) => list.map((a) => (a.id === updated.id ? updated : a)));
    } catch (e) { if (e instanceof SignedOutError) goSignedOut(); throw e; }
  }
  // U12: the first-run checklist on the home screen, from live state only.
  const roomsWithAgents = unarchived(conversations).filter((c) => c.kind === "room" && (c.memberIds ?? []).length > 0);
  const getStarted = {
    twoFactorEnrolled: twoFactor ? twoFactor.enrolled : undefined,
    claudeSignedIn,
    providerSignedIn: realProviders.length > 0 ? realProviders.some((p) => p.signedIn) : undefined,
    firstChat: firstChat && firstChatStage ? { agentName: firstChat.agent.name, stage: firstChatStage } : undefined,
    workers: allAgents.filter((a) => agentRole(a) !== "hr").length,
    hasHr: allAgents.some((a) => agentRole(a) === "hr"),
    roomsWithAgents: roomsWithAgents.length,
    roomsWithMessages: roomsWithAgents.filter((c) => c.lastSeq > 0).length,
  };
  // U4: Restart and Lay off. After a lay-off the agent is gone from the list, so the page goes home and says so.
  async function restartAgent(agentId: string) {
    try { await api.restartAgent(agentId); await loadAgents(); } catch (e) { if (e instanceof SignedOutError) goSignedOut(); throw e; }
  }
  async function layoffAgent(agentId: string, confirm: string, archive: boolean) {
    try { return await api.layoffAgent(agentId, confirm, archive); } catch (e) { if (e instanceof SignedOutError) goSignedOut(); throw e; }
  }
  function laidOff(name: string, archive: string | undefined, kind?: string) {
    // The note is chosen by kind first (lead, QA): an external agent never has an archive; its token was revoked.
    setFlash(kind === "external" ? t("app.laidOff.external", { name })
      : kind === "host" ? t("app.laidOff.host", { name })
      : archive ? t("app.laidOff.archive", { name, path: `archives/${archive}` }) : t("app.laidOff.plain", { name }));
    goHome();
    void loadAgents();
    void refreshConversations().catch(() => undefined);
  }
  async function pauseAll() {
    try { setPause(await api.pauseAll()); } catch (e) { if (e instanceof SignedOutError) goSignedOut(); throw e; }
  }
  async function resumeAll() {
    try { setPause(await api.resumeAll()); } catch (e) { if (e instanceof SignedOutError) goSignedOut(); throw e; }
  }
  // #453: Update now skips the wait; on success the server is about to restart, so the banner goes. A 409 `not_draining`
  // means the drain ended before the click: that is no drain, not a failure; clear the banner and read GET /api/drain again
  // (a newer server-drain event still wins while the read is in flight).
  async function skipDrain() {
    try { await api.skipDrain(); setDrain({ draining: false, running: [] }); }
    catch (e) {
      if (e instanceof SignedOutError) { goSignedOut(); throw e; }
      if (e instanceof ApiError && e.status === 409 && e.code === "not_draining") {
        drainEventSeen.current = false;
        setDrain({ draining: false, running: [] });
        try { const next = await api.drainStatus(); if (!drainEventSeen.current) setDrain(next); }
        catch (err) { if (err instanceof SignedOutError) goSignedOut(); }
        return;
      }
      throw e;
    }
  }
  async function setAutonomy(agentId: string, level: AutonomyLevel) {
    try { await api.setAutonomy(agentId, level); await loadAgents(); } catch (e) { if (e instanceof SignedOutError) goSignedOut(); throw e; }
  }
  async function setResources(agentId: string, change: { cpus?: number; memoryMb?: number; model?: string; providerId?: string; providerAccountId?: string } | { diskGb: number }) {
    try { const r = await api.setResources(agentId, change); await loadAgents(); return r.warning ? { warning: r.warning } : {}; }
    catch (e) { if (e instanceof SignedOutError) goSignedOut(); throw e; }
  }
  // The agent's own provider's models, plus every provider it could move to (D100); an agent with no provider set is Claude.
  const loadResources = async (providerId: string | undefined) => {
    // The limits read needs Docker; when it fails the dialog still offers the model (owner), so it's caught here on its own.
    const [host, providers] = await Promise.all([api.resourceHost().catch((e: unknown) => { if (e instanceof SignedOutError) throw e; return undefined; }), api.modelsByProvider()]);
    const own = providerId ?? "claude";
    const p = providers.find((x) => x.id === own);
    // #474: the accounts of each signed-in provider, for the account picker (a failed read just means no picker).
    const accounts: Record<string, readonly ProviderAccount[]> = {};
    await Promise.all(providers.filter((x) => x.signedIn).map(async (x) => { accounts[x.id] = await api.providerAccounts(x.id).catch((e: unknown) => { if (e instanceof SignedOutError) throw e; return []; }); }));
    return { host, models: p ? [...p.models] : [], unsupported: p?.unsupported, providerName: p?.name, providerId: own, providers, accounts };
  };
  // #474: the chosen provider's accounts for the Hire form's account picker; a failure leaves it unset (the default account). [automapal-orcie-fe-4]
  const listAccounts = async (providerId: string) => api.providerAccounts(providerId);
  // #195: the tmux sessions already running on the Mac, for Hire's "Link an existing tmux session".
  const loadTmuxSessions = async () => api.hostTmuxSessions();
  const sizeOf = (a: { resources?: { cpus: number; memoryMb: number }; model?: string }) => {
    const r = resourcesOf(a as AgentView);
    return r && a.model ? { cpus: r.cpus, memoryMb: r.memoryMb, model: a.model, diskGb: r.diskGb, diskUsedGb: r.diskUsedGb, browserDiskGb: r.browserDiskGb } : undefined;
  };
  const menuActions = { onRestart: restartAgent, onLayoff: layoffAgent, onOpenProviders: ownerPages ? openProviders : undefined,
    // D119: the switch; after it, the agents (its flag) and the rooms (it may have left some) are fetched again.
    onSharedRooms: async (id: string, on: boolean, leave: boolean) => { await api.setAgentSharedRooms(id, on, leave); await loadAgentsRef.current(); await refreshConversations(); }, onReminders: (id: string) => openReminders(id), onAutonomy: setAutonomy, onResources: setResources, loadResources,
    external: {
      rotate: (id: string) => api.rotateExternalToken(id),
      revoke: (id: string) => api.revokeExternalToken(id),
      endpoint: () => api.externalEndpoint(),
      issueLink: (id: string) => api.issueLinkCode(id),
      linkStatus: (id: string) => api.linkStatus(id),
      loadDeny: (id: string) => api.externalDeny(id),
      saveDeny: (id: string, ids: readonly string[]) => api.setExternalDeny(id, ids),
      others: (id: string) => allAgents.filter((a) => a.id !== id).map((a) => ({ id: a.id, name: a.name })),
    },
    limits: {
      load: (id: string) => api.agentLimits(id),
      save: async (id: string, l: { dailyTokens?: number | null; dailyActions?: number | null }) => { const v = await api.setAgentLimits(id, l); void loadAgents(); return v; },
      pause: async (id: string, on: boolean) => { const v = await api.pauseAgent(id, on); void loadAgents(); return v; },
    } };
  function openFirstRoom() {
    const r = roomsWithAgents.find((c) => c.lastSeq === 0) ?? roomsWithAgents[0];
    if (r) open(r);
  }
  function openDm(dmId: string) {
    const c = conversations.find((x) => x.id === dmId);
    if (c) open(c);
  }
  const switchItems: SwitchItem[] = [
    // #1639 [automapal-orcie-be]: archived and ended rooms too, after the live ones and marked; and the member DMs.
    ...switcherRooms(conversations).map(({ room: c, archived }) => ({ key: `c-${c.id}`, kind: "room" as const, label: c.title, sub: archived ? tr("side.archivedTag") : undefined, run: () => open(c) })),
    ...conversations.filter((c) => c.kind === "owner-dm").map((c) => {
      const a = agentsLive.find((x) => x.dmId === c.id);
      return { key: `c-${c.id}`, kind: "agent" as const, label: a?.name ?? c.title, sub: a?.profile?.role || undefined, run: () => open(c) };
    }),
    ...conversations.filter((c) => c.kind === "member-dm").map((c) => ({ key: `c-${c.id}`, kind: "chat" as const, label: c.title, sub: memberNameOf(c), run: () => open(c) })),
    ...conversations.filter((c) => c.kind === "agent-pair").map((c) => ({ key: `c-${c.id}`, kind: "chat" as const, label: c.title, run: () => open(c) })),
    ...(isOwner && ownerPages ? switchPeople.filter((p) => p.role !== "owner").map((p) => ({ key: `p-${p.id}`, kind: "person" as const, label: p.displayName, sub: p.email || undefined, run: () => openPage("people") })) : []),
    { key: "page-org", kind: "page", label: tr("side.org"), run: () => openOrg() },
    ...(isOwner && ownerPages ? [
      { key: "page-people", kind: "page" as const, label: tr("side.people"), run: () => openPage("people") },
      { key: "page-settings", kind: "page" as const, label: tr("side.settings"), run: () => openPage("settings") },
      { key: "page-audit", kind: "page" as const, label: tr("side.audit"), run: () => openAudit() },
      { key: "page-reminders", kind: "page" as const, label: tr("agent.menu.reminders"), run: () => openReminders() },
    ] : isOwner && scopedOwner ? [
      { key: "page-settings", kind: "page" as const, label: tr("side.settings"), run: () => openPage("settings", "usage") },
      { key: "page-audit", kind: "page" as const, label: tr("side.audit"), run: () => openAudit() }, // 1317 decision 6
    ] : !isOwner ? [
      { key: "page-settings", kind: "page" as const, label: tr("side.settings"), run: () => openPage("settings", "notifications") }, // #1456
    ] : []),
  ];
  function openPage(p: "people" | "settings", section?: SettingsSection) {
    setPanel("none");
    const loc: Location = p === "settings" && section ? { kind: "settings", section } : { kind: p };
    window.history.pushState({}, "", formatLocation(loc));
    setLocation(loc);
  }
  // Doctor (item 4): a provider check's button goes to Settings and brings AI providers into view once the page is there.
  function openProviders() {
    openPage("settings", "providers");
    let tries = 0;
    const go = () => { const el = document.querySelector<HTMLElement>("[data-testid=providers-section]"); if (el) el.scrollIntoView({ block: "start" }); else if (++tries < 20) requestAnimationFrame(go); };
    requestAnimationFrame(go);
  }
  function signInClaude() { setClaudeOpen(true); openPage("settings", "providers"); }
  // D59: on every page while Claude is signed out, owner only (Settings has the card itself; the 2FA page covers its own screen).
  // QA on 44743cb9: with another provider signed in, the banner speaks only for the agents on Claude, and goes when none is.
  // Commander on 9b0be359 (the China demo, DeepSeek only): the banner names the signed-out provider that agents actually use,
  // and which agents can't answer; a provider no agent uses never raises it. With no agent on a real provider and none signed
  // in (a fresh install), it names no provider (D148): "Sign in to an AI provider to start." and Sign in opens the provider list.
  // HR isn't counted while nothing is signed in: its provider is then only D148's placeholder (or one it will leave on the next
  // sign-in), so a fresh install's HR never makes the banner ask for Claude [automapal-orcie-be].
  const outIds = new Set([...realProviders.filter((p) => !p.signedIn).map((p) => p.id), ...(claudeSignedIn === false ? ["claude"] : [])]);
  const noneSignedIn = claudeSignedIn === false && !realProviders.some((p) => p.signedIn);
  const providerOf = (a: { providerId?: string | undefined }) => a.providerId ?? "claude";
  const onReal = allAgents.filter((a) => a.kind !== "external" && providerOf(a) !== "fake");
  const stuck = onReal.filter((a) => outIds.has(providerOf(a)) && !(noneSignedIn && (a as { role?: string }).role === "hr"));
  const bannerProvider = stuck.length > 0 ? (stuck.some((a) => providerOf(a) === "claude") ? "claude" : providerOf(stuck[0]!))
    : noneSignedIn ? NO_PROVIDER : undefined;
  const bannerStuck = stuck.filter((a) => providerOf(a) === bannerProvider);
  const bannerLabel = bannerProvider === "claude" ? "Claude" : realProviders.find((p) => p.id === bannerProvider)?.label ?? bannerProvider ?? "";
  const showClaudeBanner = isOwner && bannerProvider !== undefined && !(panel === "none" && page === "settings") && location.kind !== "twofa" && !codesUp;
  // The skip link's #message-box target exists only while the main composer is on screen and focusable (not in a page panel,
  // not an ended mirror, not a read-only member view, not an archived room).
  const showSkipToComposer = selected !== undefined && (panel === "none" || panel === "hire")
    && (selected.mirror
      ? (selected.mirror as MirrorView).state !== "ended"
      : (isOwner || !(canSend === false || (canSend !== true && refusedToPost.current))) && (selected as { archived?: boolean }).archived !== true);
  const claudeBanner = (testId: string) => (
    <p className="notice claude-banner" role="status" data-testid={testId} data-provider={bannerProvider}>
      <span>{bannerProvider === NO_PROVIDER ? t("banner.provider.none") : bannerStuck.length === 0 || bannerStuck.length === onReal.length ? t("banner.provider.all", { provider: bannerLabel })
        : t("banner.provider.some", { provider: bannerLabel, names: bannerStuck.slice(0, 3).map((a) => a.name).join(t("status.listSep")) + (bannerStuck.length > 3 ? t("banner.more", { count: bannerStuck.length - 3 }) : "") })}</span>
      <button type="button" className="gs-action primary" data-testid={`${testId}-signin`} onClick={bannerProvider === "claude" ? signInClaude : () => openPage("settings", "providers")}>{t("banner.signIn")}</button>
    </p>
  );
  // D134: relaxed mode in effect for the open chat hides the outside-content warnings (the server says so; unknown is not relaxed).
  const relaxedHere = selected ? relaxedChatOf(selected)?.effective === true : false;
  const reloadClaude = () => { void api.providers().then(takeProviders).catch(() => undefined); };
  const mirrorMine = allAgents.filter((a) => a.sharedRooms !== false).map((a) => ({ id: a.id, name: a.name, status: a.status }));
  const mirrorHidden = selected?.mirror
    ? (() => { const m = selected.mirror as MirrorView; const n = allAgents.filter((a) => a.sharedRooms === false && !m.agents.some((x) => x.agentId === a.id)).length; return n ? NO_SHARED_TEXT.pickerHidden(n) : undefined; })()
    : undefined;
  return (
    <DetailLoader.Provider value={detailLoader}>
    <MentionNames.Provider value={mentionHere}>
    <div className={`app${selected || page !== undefined || panel !== "none" || (homeOnPhone && location.kind === "home") || location.kind === "twofa" || passwordsOpen || orgOpen || auditOpen || remindersOpen || tasksOpen || agentsOpen || needsOpen ? " has-selection" : ""}`}>
      {/* #463: the first Tab stop on a chat; shown only on focus. By keyboard the message box was ~29 Tabs in at 1280. */}
      {showSkipToComposer ? <nav className="skip-link-nav" aria-label={tr("app.skipToComposer")}>
        <a className="skip-link" href="#message-box" data-testid="skip-to-composer" onClick={(e) => {
          e.preventDefault();
          document.querySelector<HTMLTextAreaElement>("main .mbox-input:not(:disabled)")?.focus();
        }}>{tr("app.skipToComposer")}</a>
      </nav> : null}
      <Sidebar pins={{ ids: pins.ids, onChange: pins.set }} sharedWithMe={!isOwner ? <SharedWithMe api={api} conversations={conversations} onSelect={open} onSignedOut={goSignedOut} /> : undefined} me={account.me} switcher={switcher} agentsLoaded={agentsLoaded} version={version ?? undefined} onReload={stale ? () => window.location.reload() : undefined} conversations={shown} selectedId={selectedId} onSelect={open} hrDmId={hrDmId} agents={agentsLive} workingIn={workingIn} helpAgents={helpAgents} live={live} onSetUpTwoFactor={isOwner ? onSetUpTwoFactor : undefined} onOpenPage={!isOwner || ownerPages || scopedOwner ? openPage : undefined} noPeople={!isOwner || (scopedOwner && !ownerPages) || !gates.people} onSignOut={() => { noteSignedOutByHand(); void api.logout().catch(() => null).then((next) => (next ? reloadInto() : goSignedOut())); }} page={page} memberView={!isOwner} onChangePassword={isOwner ? undefined : (c: string, n: string) => api.changePassword(c, n)} onNewAgent={isOwner && hrDmId && gates.manageAgents ? hire : undefined} onNewRoom={isOwner ? () => void showRoomForm() : undefined} onOpenOrg={gates.agents ? openOrg : undefined} orgOpen={orgOpen} onOpenAudit={isOwner && (ownerPages || scopedOwner) && gates.audit ? openAudit : undefined} auditOpen={auditOpen} onOpenReminders={isOwner && ownerPages ? () => openReminders() : undefined} remindersOpen={remindersOpen} onOpenTasks={isOwner && ownerPages ? openTasks : undefined} tasksOpen={tasksOpen} onOpenAgents={isOwner && (ownerPages || scopedOwner) && gates.agents ? openAgents : undefined} agentsOpen={agentsOpen} onOpenPasswords={isOwner && ownerPages && gates.vault ? openPasswords : undefined} passwordsOpen={passwordsOpen}
        onOpenNeeds={(isOwner && ownerPages && requestsOk) || memberNeeds || memberTodos || ownerTodosOnly ? openNeeds : undefined} needsOpen={needsOpen} needsCount={needsCount + accessCount + noticesCount + invitesCount + roomReqCount + todosCount}
        onQuickSwitch={openSwitcher} onOpenHome={isOwner ? goHome : undefined} homeOpen={location.kind === "home" && panel === "none"}
        onAddExternal={isOwner && ownerPages ? () => setExternalOpen(true) : undefined}
        pauseControl={isOwner && ownerPages ? <PauseButton paused={pause.paused} onPause={pauseAll} /> : undefined}
        phoneNotice={isOwner && drain?.draining ? <DrainBanner state={drain} onSkip={skipDrain} testId="drain-banner-phone" />
          : showClaudeBanner ? claudeBanner("claude-banner-phone")
          : memberGone ? <p className="notice" role="status" data-testid="member-notice">{tr("app.memberGone")} <button type="button" className="link" data-testid="member-notice-dismiss" onClick={() => setGoneSeen(location.kind === "conversation" ? location.id : "")}>{tr("app.dismiss")}</button></p> : undefined}
        getStarted={isOwner ? { ...getStartedProgress(getStarted), onOpen: () => { goHome(); setHomeOnPhone(true); } } : undefined} />
      <RelaxedHere.Provider value={relaxedHere}>
      {/* #344 [automapal-orcie-fe-2]: at 900px and below the thread is drawn over the chat, so the chat is inert while it is
          open: Tab can't reach controls hidden under the panel (WCAG 2.4.11) and a screen reader doesn't read them. */}
      <main className="chat" inert={threadCovers}>
        {connProblem ? <p className="notice warn" role="status" data-testid="conn-problem">{tr(connProblem === "signin_unavailable" ? "session.signinUnavailable" : "session.retry")}</p> : null}
        {isOwner && twoFactor?.enrolled && twoFactor.recoveryCodesLeft !== undefined && twoFactor.recoveryCodesLeft <= 2 ? (
          <p className="notice warn" role="status" data-testid="recovery-low">
            {twoFactor.recoveryCodesLeft === 0 ? tr("app.recovery.none") : tr(twoFactor.recoveryCodesLeft === 1 ? "app.recovery.one" : "app.recovery.few", { count: twoFactor.recoveryCodesLeft })} {tr("app.recovery.lostBefore")}{bothNodes(tr, RESET_2FA_CMD)}{tr("app.recovery.lostAfter")}
          </p>
        ) : null}
        {(location.kind === "twofa" && panel === "none") || codesUp ? (
          twoFactor?.enrolled && !codesUp
            ? <p className="notice">{tr("app.twofaOn")}</p>
            : onTwoFactorDone
              ? <EnrollScreen api={api} required={false} embedded onDone={() => { window.history.replaceState({}, "", afterTwoFactor(new URLSearchParams(window.location.search).get("then"))); focusHomeAfterTwoFactor = true; onTwoFactorDone(); }} onCodes={() => setCodesUp(true)} onCancel={goHome} onSignedOut={goSignedOut} />
              : null
        ) : null}
        {panel === "profile" && profileAgent ? <EditProfileForm key={profileAgent.id} name={profileAgent.name} profile={profileAgent.profile} team={profileAgent.org?.team ?? ""} web={profileAgent.web} browser={profileAgent.browser} browserAllowed={profileAgent.kind !== "external"} hostAgent={profileAgent.kind === "host"}
          agentId={profileAgent.id} api={isOwner ? api : undefined} proposalChanges={state.proposals?.[profileAgent.id] ?? 0} onSignedOut={goSignedOut} onProfileChanged={async () => { await loadAgentsRef.current(); }}
          profileBy={isOwner ? profileAgent.profileBy : undefined} personName={(id) => orgPeople.find((p) => p.id === id)?.name}
          report={isOwner ? agentReport(profileAgent) : undefined}
          onClearReport={isOwner ? async () => { await api.clearAgentReport(profileAgent.id); setAllAgents((list) => list.map((a) => { if (a.id !== profileAgent.id) return a; const { report: _gone, ...rest } = a as typeof a & { report?: unknown }; return rest as typeof a; })); } : undefined}
          rooms={isOwner ? unarchived(conversations).filter((c) => c.kind === "room" && (c.memberIds ?? []).includes(profileAgent.id)).map((c) => ({ id: c.id, title: c.title, purpose: c.purpose })) : undefined}
          onOpenRoom={(id) => { const c = conversations.find((x) => x.id === id); if (c) open(c); }}
          peerBudget={isOwner && sharedAgentsOk ? <PeerBudgetField api={api} agentId={profileAgent.id} onSignedOut={goSignedOut} /> : undefined}
          access={isOwner ? <AccessTable api={api} kind="agent" id={profileAgent.id} isOwner policyVersion={policyVersion} onSignedOut={goSignedOut} /> : undefined}
          peerConversations={isOwner && sharedAgentsOk ? <PeerConversations api={api} agentId={profileAgent.id} name={profileAgent.name} onSignedOut={goSignedOut}
            onOpen={(id) => { const c = conversations.find((x) => x.id === id); if (c) open(c); }} /> : undefined}
          sharing={isOwner ? <SharingPanel key={profileAgent.id} api={api} agentId={profileAgent.id} name={profileAgent.name} external={profileAgent.kind === "external"} people={orgPeople}
            rooms={unarchived(conversations).filter((c) => c.kind === "room").map((c) => ({ id: c.id, name: c.title }))} onSignedOut={goSignedOut} onSetUpTwoFactor={onSetUpTwoFactor} /> : undefined}
          skills={isOwner && (skillsLoadFor(profileAgent) || connectorsLoadFor(profileAgent)) ? <>
            {skillsLoadFor(profileAgent) ? <SkillsSection api={api} agentId={profileAgent.id} name={profileAgent.name} onSignedOut={goSignedOut} onSetUpTwoFactor={onSetUpTwoFactor} /> : null}
            {connectorsLoadFor(profileAgent) ? <ConnectorsSection api={api} agentId={profileAgent.id} name={profileAgent.name} providerId={profileAgent.providerId} onSignedOut={goSignedOut} onSetUpTwoFactor={onSetUpTwoFactor} /> : null}
          </> : undefined}
          onSave={(c) => saveProfile(profileAgent.id, c)} onCancel={() => setPanel("none")} /> : null}
        {panel === "managed" && managedAgent ? <ManagedAgentProfile key={managedAgent.id} api={api} agentId={managedAgent.id} name={managedAgent.name} canSend={canSend} onSignedOut={goSignedOut} onClose={() => setPanel("none")}
          access={holds(agentMe, "agent.configure", true) ? <AccessTable api={api} kind="agent" id={managedAgent.id} isOwner={false} policyVersion={policyVersion} onSignedOut={goSignedOut} /> : undefined} /> : null}
        {panel === "room" ? <CreateRoomForm agents={agents} onCreate={createRoom} onCancel={() => setPanel("none")} /> : null}
        {isOwner ? <PauseBanner state={pause} onResume={resumeAll} /> : null}
        {isOwner ? <DrainBanner state={drain} onSkip={skipDrain} /> : null}
        <BrowserHelpNotice asks={helpAsks.filter((h) => h.id !== browserFor)} onOpen={openHelp} onDismiss={dismissHelp} />
        {/* Board #232 [automapal-orcie-fe-4]: the status is there, empty, before the notice comes, so its words are said when they
            do. Only the words are live; the Reload button sits outside the status. The box takes the notice look only when shown. */}
        <div className={stale ? "notice update-notice" : undefined} data-testid={stale ? "update-available" : undefined}>
          <div role="status" className="update-live" data-testid="update-available-live">
            {stale ? <span data-testid="update-available-text">{version && version.version !== "dev" ? tr("app.updated.to", { version: version.version }) : tr("app.updated")}</span> : null}
          </div>
          {stale ? <button type="button" className="gs-action primary" data-testid="update-reload" onClick={() => window.location.reload()}>{tr("app.reload")}</button> : null}
        </div>
        {showClaudeBanner ? claudeBanner("claude-banner") : null}
        {/* D84 step 3: once a link finishes, the owner sees the whole account it was linked to (a mask hides a look-alike). */}
        {isOwner && account.cloud?.linkNotice && account.cloud.account && !linkNoticeSeen ? (
          <p className="notice" role="status" data-testid="cloud-linked-notice">{tr("app.cloudLinked", { account: account.cloud.account })}{" "}
            {ownerPages ? <button type="button" className="gs-link" data-testid="cloud-linked-notice-disconnect" onClick={() => openPage("settings", "connections")}>{tr("app.cloudLinked.disconnect")}</button> : null}{" "}
            <button type="button" className="gs-link" data-testid="cloud-linked-notice-ok" onClick={dismissLinkNotice}>{tr("app.dismiss")}</button></p>
        ) : null}
        {flash ? <p className="notice flash" role="status" data-testid="flash">{flash} <button type="button" className="gs-link" onClick={() => setFlash(undefined)}>{tr("app.dismiss")}</button></p> : null}
        {panel === "none" && location.kind === "home" && isOwner && vmOk ? <VmHomeBanner api={api} onOpenSettings={ownerPages ? () => openPage("settings") : undefined} /> : null}
        {panel === "none" && location.kind === "home" && !isOwner && ready ? (
          <section className="member-landing" data-testid="member-landing">
            <h1>{tr(conversations.length > 0 ? "app.member.pick" : "app.member.none")}</h1>
          </section>
        ) : null}
        {panel === "none" && location.kind === "home" && isOwner ? <GetStarted state={getStarted} health={scopedOwner ? undefined : <DoctorHomeBanner api={api} onSignedOut={goSignedOut} onOpenProviders={ownerPages ? openProviders : undefined} />} vm={vmOk ? { api, onOpenSettings: ownerPages ? () => openPage("settings", "system") : undefined } : undefined} onBack={homeOnPhone ? closeGsPhone : undefined} tips={{ needs: (isOwner && ownerPages && requestsOk) || memberNeeds || memberTodos || ownerTodosOnly, pause: ownerPages }} actions={{ onSetUpTwoFactor, onSignInClaude: signInClaude, onOpenProviders: ownerPages ? openProviders : undefined, onOpenFirstChat: firstChat ? openFromGs(() => openDm(firstChat.dm!.id)) : undefined, onHire: hrDmId ? hire : undefined, onNewRoom: () => void showRoomForm(), onOpenRoom: openFromGs(openFirstRoom), onOpenOrg: openOrg }} /> : null}
        {panel === "none" && location.kind === "reminders" && isOwner && !scopedOwner ? <RemindersPage api={api} agents={allAgents.map((a) => ({ id: a.id, name: a.name, org: a.org }))} agentId={location.agentId}
          onPickAgent={(id) => { const loc = { kind: "reminders" as const, agentId: id }; window.history.replaceState({}, "", formatLocation(loc)); setLocation(loc); }} onSignedOut={goSignedOut} onBack={goHome} /> : null}
        {panel === "none" && agentsOpen && isOwner ? <AgentsOverview api={api} agents={allAgents} onSet={setResources} onSignedOut={goSignedOut} onBack={goHome} /> : null}
        {/* #484 nit [automapal-orcie-fe-2]: a scoped owner at /tasks or /reminders got an empty pane; say it is a full owner's page. */}
        {panel === "none" && (tasksOpen || location.kind === "reminders") && isOwner && scopedOwner ? (
          <FullOwnerCard label={tr("app.fullOwnerOnly.label")} title={tr("app.fullOwnerPage.title")} why={tr("app.fullOwnerPage.why")} home={tr("app.fullOwnerOnly.home")} onHome={goHome} testid="full-owner-page-only" homeTestid="full-owner-page-home" />
        ) : null}
        {panel === "none" && tasksOpen && isOwner && !scopedOwner ? <TasksPage api={api} agents={allAgents.map((a) => ({ id: a.id, name: a.name, org: a.org }))} onSignedOut={goSignedOut} onBack={goHome} /> : null}
        {/* #484 [automapal-orcie-fe-4]: a scoped owner has no Needs you in the sidebar, and the full page lists People requests
            they can't read (403). Wait for the owner check; then a scoped owner reads that Needs you is a full owner's page. */}
        {panel === "none" && needsOpen && isOwner && requestsOk && !ownerKnown ? <section className="admin needs-page" data-testid="needs-owner-wait" aria-busy="true" aria-label={tr("needs.title")}><p className="admin-note">{tr("common.loading")}</p></section> : null}
        {panel === "none" && needsOpen && isOwner && requestsOk && ownerKnown && scopedOwner && !ownerPages && !ownerTodosOnly ? (
          <FullOwnerCard label={tr("needs.title")} title={tr("app.needsFullOwner.title")} why={tr("app.needsFullOwner.why")} home={tr("app.needsFullOwner.home")} onHome={goHome} testid="needs-full-owner-only" homeTestid="needs-full-owner-home" />
        ) : null}
        {panel === "none" && needsOpen && isOwner && requestsOk && ownerKnown && !(scopedOwner && !ownerPages) ? <NeedsPage api={api} onAddPassword={(r) => { openPasswords(); setPasswordAsk(r); }} agents={allAgents.map((a) => ({ id: a.id, name: a.name, org: a.org }))} changes={state.needs?.changes ?? 0} rooms={unarchived(conversations).filter((c) => c.kind === "room").map((c) => ({ id: c.id, title: c.title, agentIds: ((c as { memberIds?: readonly string[] }).memberIds ?? []).filter((m) => allAgents.some((a) => a.id === m)) }))} accessChanges={state.access?.changes ?? 0} onAccessCount={setAccessCount} noticesChanges={state.notices?.changes ?? 0} onNoticesCount={setNoticesCount} invitesChanges={state.invites?.changes ?? 0} roomPendingChanges={state.roomPending?.changes ?? 0} onInvitesCount={invitesOk ? setInvitesCount : undefined} onRoomRequestsCount={invitesOk ? setRoomReqCount : undefined}
          onTodosCount={setTodosCount} todosChanges={todosTick}
          onOpenConversation={openById} onSignedOut={goSignedOut} onBack={goHome} onCount={setNeedsCount} viewer={{ personName: (id) => ownerNames.get(id) }} /> : null}
        {panel === "none" && needsOpen && memberNeeds ? <NeedsPage api={api} agents={[...managedD125, ...allAgents.filter((a) => !managedD125.some((m) => m.id === a.id))].map((a) => ({ id: a.id, name: a.name }))}
          changes={memberNeedsTick} onOpenConversation={openById} onSignedOut={goSignedOut} onBack={goHome} onCount={setNeedsCount} onTodosCount={setTodosCount} todosChanges={todosTick}
          viewer={{ member: true, meId: api.personId, canOpen: (id) => conversations.some((c) => c.id === id), readOnly: canSend === false }} /> : null}
        {panel === "none" && needsOpen && ownerTodosOnly ? <NeedsPage api={api} agents={allAgents.map((a) => ({ id: a.id, name: a.name }))} requests={false}
          changes={0} onOpenConversation={openById} onSignedOut={goSignedOut} onBack={goHome} onCount={() => undefined} onTodosCount={setTodosCount} todosChanges={todosTick} /> : null}
        {panel === "none" && needsOpen && !memberNeeds && memberTodos ? <NeedsPage api={api} agents={allAgents.map((a) => ({ id: a.id, name: a.name }))} requests={false}
          changes={0} onOpenConversation={openById} onSignedOut={goSignedOut} onBack={goHome} onCount={() => undefined} onTodosCount={setTodosCount} todosChanges={todosTick}
          viewer={{ member: true, meId: api.personId, canOpen: (id) => conversations.some((c) => c.id === id), readOnly: canSend === false }} /> : null}
        {panel === "none" && needsOpen && isOwner && ready && !requestsOk && !ownerTodosOnly ? <section className="admin needs-page" aria-label={tr("needs.title")}>
          {/* #470 [automapal-orcie-fe-4]: Back beside the heading, not in it. */}
          <div className="page-head"><button type="button" className="back" data-testid="back" onClick={goHome} aria-label={tr("gs.back")}>‹</button><h1>{tr("needs.title")}</h1></div>
          <p className="admin-sub" data-testid="needs-off">{tr("app.needsOff")}</p></section> : null}
        {panel === "none" && auditOpen && isOwner && !ownerKnown ? <section className="admin audit-page" data-testid="audit-page" aria-busy="true" aria-label={tr("audit.title")}><p className="admin-note" data-testid="audit-owner-wait">{tr("common.loading")}</p></section> : null}
        {panel === "none" && auditOpen && isOwner && ownerKnown ? <AuditPage api={api} scoped={scopedOwner && !ownerPages} onSignedOut={goSignedOut} onOpenConversation={openById} onBack={() => { goHome(); focusAfterBack({ testid: "open-audit" }); }}
          agentName={(id) => allAgents.find((a) => a.id === id)?.name} conversationTitle={(id) => conversations.find((c) => c.id === id)?.title}
          toolCalls={<ActivityFeed api={api} agents={allAgents.map((a) => ({ id: a.id, name: a.name, org: a.org }))} conversationTitle={(id) => conversations.find((c) => c.id === id)?.title}
            isWorking={(aid, cid) => { const a = agentsLive.find((x) => x.id === aid); return a ? workingPlaces(a as StatusAgent).includes(cid) : false; }}
            onOpenConversation={openById} onSignedOut={goSignedOut} />} /> : null}
        {panel === "none" && orgOpen && isOwner && gates.agents ? <OrgChart agents={agentsLive} people={isOwner ? orgPeople : undefined} ownerNames={ownerNames} onOpen={openDm} onBack={goHome} onSave={isOwner ? saveOrg : undefined}
          menuFor={isOwner ? (a) => <AgentMenu agent={{ id: a.id, name: a.name, role: a.role === "hr" ? "hr" : "worker", autonomy: (a as { autonomy?: "off" | "supervised" | "autonomous" }).autonomy, size: sizeOf(a as { resources?: { cpus: number; memoryMb: number }; model?: string }), kind: (a as { kind?: "container" | "external" | "host" }).kind, providerId: (a as { providerId?: string }).providerId, providerAccountId: (a as { providerAccountId?: string }).providerAccountId, providerSwitch: (a as { providerSwitch?: ProviderSwitchView }).providerSwitch, browser: (a as { browser?: boolean }).browser, noSharedRooms: (a as { sharedRooms?: boolean }).sharedRooms === false }} actions={menuActions} onLaidOff={(ar) => laidOff(a.name, ar, (a as { kind?: string }).kind)} compact /> : undefined} /> : null}
        {/* #484 [automapal-orcie-fe-4]: wait for the owner check, so a scoped owner never sees People's red "not allowed" flash. */}
        {panel === "none" && page === "people" && isOwner && !ownerKnown ? <section className="admin people-page" data-testid="people-owner-wait" aria-busy="true" aria-label={tr("side.people")}><p className="admin-note">{tr("common.loading")}</p></section> : null}
        {panel === "none" && page === "people" && isOwner && ownerKnown && !scopedOwner ? <PeoplePage api={api} onSignedOut={goSignedOut} onBack={goHome} onOpenNeeds={openNeeds} twoFactor={twoFactor?.enrolled} onSetUpTwoFactor={onSetUpTwoFactor} rooms={unarchived(conversations).filter((c) => c.kind === "room").map((c) => ({ id: c.id, title: c.title }))}
          agents={grantableAgents(allAgents)} policyVersion={policyVersion} /> : null}
        {/* #484 [automapal-orcie-fe-4]: wait for the owner check, or a scoped owner's first render loads full-owner routes and shows their 403. */}
        {panel === "none" && page === "settings" && isOwner && !ownerKnown ? <section className="admin settings-page" data-testid="settings-owner-wait" aria-busy="true" aria-label={tr("side.settings")}><p className="admin-note">{tr("common.loading")}</p></section> : null}
        {panel === "none" && page === "settings" && isOwner && ownerKnown ? <SettingsPage account={account} api={api} perms={perms} scoped={scopedOwner && !ownerPages} coOwner={!api.firstOwner} invites={invitesOk} invitesChanges={state.invites?.changes ?? 0} vm={vmOk} version={version} onSignedOut={goSignedOut} onBack={goHome} linkPending={linkPending} linkFailed={linkFailed}
          onProvidersChanged={reloadClaude} claudeOpen={claudeOpen} onClaudeOpened={() => setClaudeOpen(false)} onOpenPasswords={openPasswords}
          section={location.kind === "settings" ? location.section : undefined} onSection={(sec) => openPage("settings", sec)}
          exports={exportsOk} lan={lanOk} tailscale={tailscaleOk} sharedAgents={sharedAgentsOk} remoteDms={state.remoteDms} providerSetup={state.providerSetup} twoFactor={twoFactor?.enrolled} onSetUpTwoFactor={onSetUpTwoFactor} setModels={new Map(allAgents.flatMap((a) => (a.model ? [[a.id, a.model] as const] : [])))} /> : null}
        {/* #1456 [automapal-orcie-fe-3]: a member's Settings lists Notifications only, so they can turn notices off. */}
        {panel === "none" && page === "settings" && !isOwner ? <SettingsPage member api={api} onSignedOut={goSignedOut} onBack={goHome} linkPending={false}
          section={location.kind === "settings" ? location.section : undefined} onSection={(sec) => openPage("settings", sec)} /> : null}
        {panel === "none" && orgOpen && !isOwner && gates.agents ? <OrgChart agents={memberOrgAgents(managed, conversations)} onOpen={openDm} onBack={goHome} member /> : null}
        {panel === "none" && passwordsOpen && isOwner ? <PasswordsPage api={api} agentsUse={vaultOn} onSignedOut={goSignedOut} onBack={goHome} ask={passwordAsk} onAskDone={() => setPasswordAsk(undefined)}
          agents={allAgents.map(vaultAgentOf)} /> : null}
        {panel === "none" && memberOwnerPage ? (
          <section className="admin unknown-page" aria-label={tr("app.ownerOnly.label")}>
            <div className="admin-note unknown-card">
              <h1 data-testid="owner-only-page">{tr("app.ownerOnly.title")}</h1>
              <p className="admin-sub">{tr("app.ownerOnly.why")}</p>
              {firstMemberRoom ? <button type="button" className="primary" data-testid="owner-only-first-room" onClick={() => open(firstMemberRoom)}>{tr("app.openRoom", { title: firstMemberRoom.title })}</button> : null}
            </div>
          </section>
        ) : null}
        {/* #484 [automapal-orcie-fe-4]: a scoped owner at People got a blank pane; say only a full owner manages people. */}
        {panel === "none" && page === "people" && isOwner && scopedOwner ? (
          <FullOwnerCard label={tr("app.fullOwnerOnly.label")} title={tr("app.fullOwnerOnly.title")} why={tr("app.fullOwnerOnly.why")} home={tr("app.fullOwnerOnly.home")} onHome={goHome} testid="full-owner-only-page" homeTestid="full-owner-only-home" />
        ) : null}
        {panel === "none" && unknown ? (
          <section className="admin unknown-page" aria-label={tr("app.unknown.label")}>
            <div className="admin-note unknown-card">
              {isOwner ? (<>
                <h1 data-testid="unknown-conversation">{tr("app.unknown.title")}</h1>
                <p className="admin-sub">{tr("app.unknown.why")}</p>
                <button type="button" className="primary" data-testid="unknown-home" onClick={goHome}>{tr("app.unknown.home")}</button>
              </>) : (<>
                <h1 data-testid="unknown-conversation">{tr(location.kind === "conversation" ? "app.memberGone" : "app.unknown.page")}</h1>
                {firstMemberRoom ? <button type="button" className="primary" data-testid="unknown-first-room" onClick={() => open(firstMemberRoom)}>{tr("app.openRoom", { title: firstMemberRoom.title })}</button> : null}
              </>)}
            </div>
          </section>
        ) : null}
        {(panel === "none" || panel === "hire") && selected ? (
          <>
            <ChatHeader conversation={selected} agent={openAgent} working={workingNow.length > 0} isOwner={isOwner} roster={memberRoster}
              managerAdd={managerAddOffered(!!memberRoster, managed, canSend) && gates.manageAgents ? { agents: managed, onAdd: async (agentId) => {
                try { await api.managerAddAgent(selected.id, agentId); } catch (e) { if (e instanceof SignedOutError) goSignedOut(); throw e; }
                setConversations(await api.conversations());
              } } : undefined}
              pairNames={selected.kind === "agent-pair" ? (selected as { memberIds?: readonly string[] }).memberIds?.map((id) => allAgents.find((a) => a.id === id)?.name).filter((n): n is string => !!n) : undefined}
              providerOff={isOwner && openAgent && openAgent.kind !== "external" ? (() => { const p = providerList.find((x) => x.id === (openAgent.providerId ?? "claude") && !x.signedIn); return p ? PROVIDERS[p.id]?.name ?? p.label : undefined; })() : undefined}
              workingNames={workingNow.map((id) => agentsLive.find((a) => a.id === id)?.name ?? id)}
              resources={openResources ? formatResources(openResources) : undefined} onBack={goHome}
              onStop={() => void stopWorking()} stopping={stopping} members={headerMemberList}
              onEditProfile={openAgent ? () => editProfile(openAgent.id) : undefined}
              onEditMemberProfile={editProfile}
              onManagedProfile={managedAgent && holds(agentMe, "agent.configure", true) ? () => setPanel("managed") : undefined}
              browserButton={browserButton}
              chatRoom={chatRoomOf && chatRoomOf.roomId === selected.id && isOwner ? (() => { const ch = chatRoomOf.ch; return {
                defaultAgentId: ch.agentId,
                onMakeDefault: async (agentId: string) => {
                  try { await api.editChannelBinding(ch.pluginId, ch.bindingId, { agentId }); } catch (e) { if (e instanceof SignedOutError) goSignedOut(); throw e; }
                  setChatRoomOf((c) => c && c.ch.bindingId === ch.bindingId ? { ...c, ch: { ...c.ch, agentId } } : c);
                },
              }; })() : undefined}
              channelBadge={selected.kind === "room" && isOwner && !selected.mirror
                ? <RoomChannelsBadge key={selected.id} load={() => api.roomChannels(selected.id)} onRevoke={(b) => api.revokeRoomChannel(b)}
                  onLoaded={(cs) => { const ch = cs.find((c) => c.mode === "room" && c.state !== "revoked"); const roomId = selected.id;
                    setChatRoomOf((cur) => ch ? { roomId, ch } : cur?.roomId === roomId ? undefined : cur); }} /> : undefined}
              roomControls={selected.kind === "room" && !isOwner && !selected.mirror ? (
                // #1659 slice 5 [automapal-orcie-fe-3]: a member sees the room's admins; a room admin may add their managed agents.
                <RoomAdminsPanel key={selected.id} api={api} roomId={selected.id} title={selected.title} isOwner={false}
                  agents={managed.map((a) => ({ id: a.id, name: a.name, status: "" }))}
                  memberIds={(selected as { memberIds?: readonly string[] }).memberIds ?? []} policyVersion={policyVersion}
                  onChanged={() => { void refreshConversations(); }} />
              ) : selected.kind === "room" && isOwner ? (
                selected.mirror ? (
                  <MirrorControls mirror={selected.mirror as MirrorView} hostAgents={mirrorHost} myAgents={mirrorMine} hiddenNote={mirrorHidden}
                    onAdd={async (id) => { await api.addMirrorAgent(selected.id, id); refreshConversations(); }}
                    onRemove={async (id) => { await api.removeMirrorAgent(selected.id, id); refreshConversations(); }}
                    onLeave={async () => { await api.leaveMirror(selected.id); refreshConversations(); }}
                    archived={(selected as { archived?: boolean }).archived === true}
                    onArchive={async (archived) => { await api.updateRoom(selected.id, { archived }); await refreshConversations(); }}
                    grant={{ isExternal: (id) => allAgents.find((x) => x.id === id)?.kind === "external",
                      load: (id) => api.agentRoomGrant(id, selected.id), save: (id, g) => api.setAgentRoomGrant(id, selected.id, g) }} />
                ) : (
                <>
                <RoomControls pinned={pins.ids.includes(selected.id)}
                  policy={<RoomPolicySection key={`policy-${selected.id}`} policy={selected.policy}
                    agents={((selected as { memberIds?: readonly string[] }).memberIds ?? []).flatMap((id) => { const a = allAgents.find((x) => x.id === id); return a ? [{ id, name: a.name }] : []; })}
                    targets={conversations.flatMap((c): PolicyTarget[] => c.id === selected.id || c.mirror || c.archived ? [] : c.kind === "owner-dm" ? [{ id: c.id, title: c.title, kind: "dm" as const }] : c.kind === "room" ? [{ id: c.id, title: c.title, kind: "room" as const }] : [])}
                    loadPeople={loadPolicyPeople}
                    onSave={async (p) => { await api.updateRoom(selected.id, { policy: p }); await refreshConversations(); }} />}
                  externalAsks={<ExternalAsks load={loadExternalAsks}
                    answer={async (ask, accept) => { await api.answerExternalAgent(selected.id, ask, accept); await refreshConversations(); }} />}
                  openRequest={membersReq?.id === selected.id ? membersReq.n : undefined}
                  onPin={(on) => pins.set(on ? [...pins.ids.filter((x) => x !== selected.id), selected.id] : pins.ids.filter((x) => x !== selected.id))}
                  title={selected.title} purpose={roomPurpose(selected)} note={roomNote(selected)} memberIds={(selected as { memberIds?: readonly string[] }).memberIds ?? []}
                  agents={sharedPick(selected).agents}
                  hiddenNote={sharedPick(selected).hiddenNote}
                  replyMode={(selected as { replyMode?: "parallel" | "sequential" }).replyMode} archived={(selected as { archived?: boolean }).archived === true}
                  onAdd={async (id, opts) => { await api.addRoomMember(selected.id, id, opts); await refreshConversations(); }}
                  connectorService={(id) => connectorOf(allAgents.find((a) => a.id === id))?.service}
                  onRemove={async (id) => { await api.removeRoomMember(selected.id, id); await refreshConversations(); }}
                  onUpdate={async (c) => { await api.updateRoom(selected.id, c); await refreshConversations(); }}
                  trusted={(selected as { trusted?: boolean }).trusted === true}
                  onTrust={async (on) => { await api.setRoomTrust(selected.id, on); await refreshConversations(); }}
                  sharing={<RoomSharing {...roomSharing} loadPaired={loadPaired}
                    notShareable={allAgents.find((a) => a.sharedRooms === false && ((selected as { memberIds?: readonly string[] }).memberIds ?? []).includes(a.id))?.name}
                    onShare={async (peerId) => { await api.shareRoom(selected.id, peerId); await refreshConversations(); }}
                    onInvite={async (identifier) => { const state = await api.inviteOrcie(selected.id, identifier); await refreshConversations(); return state; }}
                    onUnshare={async (peerId) => { await api.unshareRoom(selected.id, peerId); await refreshConversations(); }}
                    onRemoveAgent={async (peerId, agentId) => { await api.removeRemoteAgent(selected.id, peerId, agentId); await refreshConversations(); }} />} />
                <RoomAdminsPanel key={`admins-${selected.id}`} api={api} roomId={selected.id} title={selected.title} isOwner
                  agents={sharedPick(selected).agents} memberIds={(selected as { memberIds?: readonly string[] }).memberIds ?? []}
                  policyVersion={policyVersion} onChanged={() => { void refreshConversations(); }} />
                </>
                )
              ) : undefined}
              onOpenSettings={isOwner && ownerPages ? () => openPage("settings") : undefined}
              agentMenu={openAgent && isOwner ? <AgentMenu key={openAgent.id} agent={{ id: openAgent.id, name: openAgent.name, role: agentRole(openAgent), autonomy: openAgent.autonomy, size: sizeOf(openAgent), kind: openAgent.kind, providerId: openAgent.providerId, providerAccountId: openAgent.providerAccountId, providerSwitch: (openAgent as { providerSwitch?: ProviderSwitchView }).providerSwitch, browser: openAgent.browser, noSharedRooms: openAgent.sharedRooms === false }} actions={menuActions} onLaidOff={(a) => laidOff(openAgent.name, a, openAgent.kind)} showRestart /> : undefined} />
            {browserAgent ? <BrowserPanel key={browserAgent.id} api={api} agentId={browserAgent.id} agentName={browserAgent.name} streamState={browsers?.[browserAgent.id]}
              member={!isOwner} readOnly={!isOwner && (canSend === false || (canSend !== true && refusedToPost.current))}
              onClose={closeBrowser} onSignedOut={goSignedOut} /> : null}
            {isOwner && openAgent?.host ? <HostAgentBar key={`host-${openAgent.id}`} host={openAgent.host} onSignedOut={goSignedOut}
              onRestart={async () => { await api.restartAgent(openAgent.id); await loadAgentsRef.current(); }}
              onUnlink={async () => { await api.unlinkHostAgent(openAgent.id); await loadAgentsRef.current(); }} /> : null}
            {selected.kind === "room" && !selected.mirror && (isOwner || holds(roomMe, "room.manage", false))
              ? <AccessTable key={`access-${selected.id}`} api={api} kind="room" id={selected.id} isOwner={isOwner} policyVersion={policyVersion} onSignedOut={goSignedOut} /> : null}
            {isOwner && selected.kind !== "member-dm" && relaxedChatOf(selected) ? <RelaxedChatBar key={`relaxed-${selected.id}`} relaxed={relaxedChatOf(selected)!} canChange={isOwner}
              onSet={async (mode) => { await api.setConversationRelaxed(selected.id, mode); await refreshConversations(); }} onSignedOut={goSignedOut} /> : null}
            {selected.kind === "member-dm" ? <p className="notice member-dm-note" role="note" data-testid="member-dm-note">{isOwner
              ? (memberNameOf(selected) ? tr("app.memberDm.named", { title: selected.title, member: memberNameOf(selected)! }) : tr("app.memberDm", { title: selected.title }))
              : memberDmOwnersLine((selected as { owners?: unknown }).owners, (selected as { coOwners?: unknown }).coOwners)}</p> : null}
            {!isOwner && selected.kind === "member-dm" ? (() => {
              const a = managedInDm(managed, selected);
              return a && holds(agentMe, "agent.run", gates.manageAgents) ? <ManagedControls key={a.id} agent={a} readOnly={canSend === false || managedRefused} onReadOnly={() => setManagedRefused(true)} onSignedOut={goSignedOut}
                onStop={(id) => api.stopAgent(id)} onPause={async (id, on) => (await api.pauseAgent(id, on)).paused} /> : null;
            })() : null}
            <MessagePane key={selected.id} conversationId={selected.id} messages={messages} historyLoaded={state.messages[selected.id] !== undefined} isOwner={isOwner}
              pending={outbox.current.pending(selected.id).filter((p) => p.parentSeq === undefined)}
              highlightSeq={location.kind === "conversation" ? location.seq : undefined} focusRequest={hitFocus?.id === selected.id ? hitFocus.n : undefined} onOpenThread={(seq) => void openThread(seq)}
              newFromSeq={newFromSeq} onLoadOlder={() => loadOlder(selected.id)} onRetry={retryPending} onDiscard={discardPending} composerTestId={selected.mirror ? "mirror-composer-input" : "composer-input"}
              onDeliveryRetry={isOwner ? retryDelivery : undefined} onDeliveryDelete={isOwner ? deleteDelivery : undefined}
              callsByReply={calls?.id === selected.id ? calls.byReply : undefined} ownOrg={ownOrg} hostOrg={selected.mirror?.hostOrg}
              onNoticeAction={isOwner ? (a) => {
                if (a.kind === "settings") { openPage("settings", "providers"); return; }
                if (a.kind === "members") { if (selected.kind === "room" && !selected.mirror) setMembersReq((r) => ({ id: selected.id, n: (r?.n ?? 0) + 1 })); return; }
                if (a.kind === "restart") { const n = allAgents.find((x) => x.id === a.agentId)?.name; void restartAgent(a.agentId).then(() => setFlash(n ? t("app.restarting", { name: n }) : t("app.restarting.anon")), () => setFlash(n ? t("app.restartFailed", { name: n }) : t("app.restartFailed.anon"))); return; }
                const ag = allAgents.find((x) => x.id === a.agentId); if (ag?.dmId) openDm(ag.dmId); else setFlash(ag ? t("app.noDm", { name: ag.name }) : t("app.agentGone"));
              } : undefined}
              agentName={(id) => allAgents.find((x) => x.id === id)?.name}
              dmAgent={selected.kind === "member-dm" ? selected.title : undefined}
              agentAccount={(id) => agentAccounts[id]}
              connectedSender={(id) => connectorOf(allAgents.find((a) => a.id === id)) !== undefined}
              onBlockGuest={isOwner ? async (bindingId, guestId, label) => { await api.blockChannelSender(bindingId, guestId, label); } : undefined}
              onViewBinding={isOwner ? () => openPage("settings", "connectors") : undefined}
              // #1794 slice 5b [automapal-orcie-fe-3]: there is no per-message event, so on success the room is read again at once
              // (the card shows ready, or blocked "deleted", without waiting for room_changed, which reads it again too).
              onHeldFile={isOwner ? async (bindingId, fileId, action) => { await (action === "let_in" ? api.letInHeldFile(bindingId, fileId) : api.deleteHeldFile(bindingId, fileId)); void loadMessages(selected.id); } : undefined}
              emptyText={selected.kind === "room" ? ((memberRoster ? !memberRoster.agents.some((a) => a.answersYou) : headerMembers && headerMembers.length === 0)
                ? (selected.mirror ? tr("app.empty.mirror") : !isOwner ? tr("app.empty.member", { title: selected.title }) : tr("app.empty.owner", { title: selected.title }))
                : tr("app.empty.room", { title: selected.title })) : tr("app.empty.dm", { name: openAgent?.name ?? selected.title })} />
            {panel === "hire" && planHidden && selected.id === hrDmId ? (
              <div className="plan-bar" data-testid="plan-bar"><span>{tr(hirePlan ? "app.plan.ready" : "app.plan.open")}</span>
                <button type="button" className="primary" data-testid="plan-open" onClick={() => { setPlanHidden(false); focusAfterHire("[data-testid=hire-plan] [data-testid=hire-name]"); }}>{tr("app.plan.show")}</button></div>
            ) : null}
            {/* #399 [automapal-orcie-fe-4]: always in the page, so its live region exists (empty) before an agent starts working. */}
            <ActivityRow working={workingAgents} onStop={isOwner ? stopOne : undefined} />
            {/* #337 [automapal-orcie-fe-2]: the typing status stays mounted so it never re-reads a line it just said. */}
            <TypingIndicator agentIds={workingAgents.length > 0 ? [] : typingNow} names={agentNames} />
            <ExternalCards cards={cardsHere.cards} holds={cardsHere.holds} names={agentNames} />
            {selected.mirror ? <MirrorBar mirror={selected.mirror as MirrorView}
              composer={(selected.mirror as MirrorView).state === "ended" ? undefined : <MessageBox onSend={(t) => void send(t)} draftKey={selected.id} testIdPrefix="mirror-composer" composerId="message-box" mentionables={mirrorMentionables}
                placeholder={composerPlaceholder(selected.kind, selected.title)} />} />
              : !isOwner && (canSend === false || (canSend !== true && refusedToPost.current))
              ? <p className="read-only-note" role="status" data-testid="read-only-note">{tr("app.readOnly")}{canSend !== false ? <> <button type="button" className="link" data-testid="read-only-retry" onClick={() => { refusedToPost.current = false; bump((n) => n + 1); }}>{tr("app.readOnlyRetry")}</button></> : null}</p>
              : <MessageBox onSend={(t, ids) => void send(t, undefined, ids)} composerId="message-box"
              onUpload={filesOk && isOwner ? (f) => api.uploadFile(selected.id, f, f.name) : undefined} mentionables={mentionables} draftKey={selected.id} disabled={(selected as { archived?: boolean }).archived === true} prefill={prefill && prefill.id === selected.id ? prefill : undefined} placeholder={(selected as { archived?: boolean }).archived ? t("composer.archived") : composerPlaceholder(selected.kind, selected.title)} />}
          </>
        ) : null}
      </main>
      </RelaxedHere.Provider>
      {panel === "hire" ? <aside className="thread hire-plan" data-testid="hire-plan" aria-label={t("hire.titleSide")} hidden={planHidden}>
        <div className="hire-plan-top"><button type="button" className="link" data-testid="plan-back" onClick={() => { setPlanHidden(true); focusAfterHire("#message-box"); }}>‹ {t("hire.backToChat")}</button></div><HireForm side agents={allAgents.filter((a) => agentRole(a) !== "hr").map((a) => ({ id: a.id, name: a.name, org: a.org }))} takenNames={allAgents.map((a) => a.name)}
          loadProviders={() => api.modelsByProvider()} loadAccounts={listAccounts} loadTmuxSessions={hostOn ? loadTmuxSessions : undefined} onOpenSettings={openProviders}
          proposal={hirePlan} onDone={(t) => void sendPlan(t)} onHireHost={hostOn ? hireHost : undefined} onLinkHost={hostOn ? linkHost : undefined} onSignedOut={goSignedOut} onSkip={() => toHr(HIRE_PROMPT)} onCancel={() => { setPanel("none"); focusAfterHire("#message-box"); }} focusKey={hireFocus} /></aside> : null}
      {panel === "none" && selected && thread && messages.find((x) => x.seq === thread.seq) ? (
        <RelaxedHere.Provider value={relaxedHere}><ThreadPanel
          parent={messages.find((x) => x.seq === thread.seq)!}
          replies={messages.filter((x) => x.parentSeq === thread.seq)}
          isOwner={isOwner}
          connectedSender={(id) => connectorOf(allAgents.find((a) => a.id === id)) !== undefined}
          pending={outbox.current.pending(selected.id).filter((p) => p.parentSeq === thread.seq)}
          error={thread.error}
          loaded={thread.loaded === true}
          onReply={(t, ids) => void send(t, thread.seq, ids)}
          onUpload={filesOk && isOwner ? (f) => api.uploadFile(selected.id, f, f.name) : undefined}
          onClose={closeThread}
          mentionables={mentionables}
          onRetry={retryPending} onDiscard={discardPending}
        /></RelaxedHere.Provider>
      ) : null}
      {externalOpen ? (
        <AddExternalDialog agents={allAgents.map((a) => ({ id: a.id, name: a.name, org: a.org }))}
          onCreate={async (name, deny) => {
            const r = await api.createExternalAgent(name, deny);
            void loadAgents();
            void refreshConversations().catch(() => undefined);
            return { token: r.token, endpoint: r.endpoint, agentName: r.agent.name, dmId: r.agent.dmId };
          }}
          onClose={() => setExternalOpen(false)}
          onCreated={(dmId) => {
            if (!dmId) return;
            void refreshConversations().catch(() => undefined).then(() => {
              window.history.pushState({}, "", formatLocation({ kind: "conversation", id: dmId, seq: undefined }));
              setPanel("none");
              setLocation({ kind: "conversation", id: dmId, seq: undefined });
            });
          }} />
      ) : null}
      {switchOpen ? <QuickSwitcher items={switchItems} onClose={() => setSwitchOpen(false)} searchMessages={searchOk ? searchMessages : undefined} /> : null}
    </div>
    </MentionNames.Provider>
    </DetailLoader.Provider>
  );
}
