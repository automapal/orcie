import { isAgentBrowserStatus } from "./browser-status";
import type { AgentBrowserStatus } from "./contract";
import { callOutcome, endReason, errorSummaryText } from "./activity-reason";
import { normalizePauseEvent } from "./pause-state";
import { normalizeBrowserState } from "./browser/state";
import { normalizeHirePlan } from "./hire-plan";
import { normalizeProviderSetup, type ProviderSetupStatus } from "./api";
import { normalizeServerDrain, type ServerDrain } from "./drain";
import type { HirePlanView } from "./contract";
import type { BrowserState } from "./contract";
import { assertNever, isValidId, type ActivityEndReason, type AgentStatus, type MessageStep, type MessageView, type StreamEvent, type ThreadSummary } from "./contract";

export interface StreamState {
  /** Messages per conversation, unique by seq and sorted ascending. Thread replies are included. */
  readonly messages: Readonly<Record<string, readonly MessageView[]>>;
  readonly unread: Readonly<Record<string, number>>;
  readonly agents: Readonly<Record<string, AgentStatus>>;
  /** D58(d)/D62: the latest browser status an agent event carried, by agent id. */
  readonly agentBrowser?: Readonly<Record<string, AgentBrowserStatus>>;
  /** Where each agent is working, from `agent` events (live only; the list replaces the old one). */
  readonly agentWorkingIn: Readonly<Record<string, readonly string[]>>;
  /** Agent ids currently typing, per conversation. */
  readonly typing: Readonly<Record<string, readonly string[]>>;
  /** byo-agents §9.7 [automapal-orcie-fe-3]: an external agent's status card, per conversation and agent, from its latest
   *  `typing` event with a claim id; dropped when it stops or posts. Live only, like `typing`. */
  readonly externalCards?: Readonly<Record<string, Readonly<Record<string, ExternalCardView>>>>;
  /** Live tool calls of the running turn, per conversation and agent (owner only; design §6). */
  readonly activity: Readonly<Record<string, Readonly<Record<string, readonly ActivityCall[]>>>>;
  /** Sent as Last-Event-ID when the stream reconnects. */
  readonly lastEventId: number;
  /** The server said the replay window was missed: refetch lists and message tails. */
  readonly needsResync: boolean;
  /** The session was revoked: stop, clear, show the signed-out screen. */
  readonly revoked: boolean;
  /** Pause all (U8), from the owner-only `pause` event; undefined until one arrives (the app reads GET /api/pause first). */
  readonly pause?: { readonly paused: boolean; readonly since?: string } | undefined;
  /** Needs you (U6), from the owner-only `request` event: the bell count, and a counter that pages watch to reload. */
  /** D78: how many access requests are waiting, and a counter that bumps on every `access` event (the page refetches). */
  readonly access?: { readonly waiting: number; readonly changes: number } | undefined;
  readonly needs?: { readonly openCount: number; readonly changes: number } | undefined;
  /** D94: how many security notices are open, and a counter that bumps on every `notices` event (the page refetches). */
  readonly notices?: { readonly open: number; readonly changes: number } | undefined;
  /** D98: incoming Orcie invites showing their code, and a counter that bumps on every `invites` event (the cards refetch). */
  /** C4 r2: rooms waiting on the owner (incoming applies); refetch GET /api/peers/rooms/pending on each change. */
  readonly roomPending?: { readonly waiting: number; readonly changes: number } | undefined;
  readonly invites?: { readonly waiting: number; readonly changes: number } | undefined;
  /** #576: a counter per agent that bumps on every owner-only `proposal` event; that agent's held-proposal list refetches. */
  readonly proposals?: Readonly<Record<string, number>> | undefined;
  /** C3 (D82): a counter per remote DM (`peerId ref`) that bumps on every `remotedm.updated` event; the open DM view refetches. */
  readonly remoteDms?: Readonly<Record<string, number>> | undefined;
  /** Each agent's browser (B3), from the owner-only `browser` event, sent whenever it changes. */
  readonly browsers?: Readonly<Record<string, BrowserState>> | undefined;
  /** HR's latest proposed plan per HR DM (owner only), for the onboarding window. */
  readonly hirePlans?: Readonly<Record<string, HirePlanView>> | undefined;
  /** C4 #359: remote agents' live state per conversation (`room_activity`, owner only, live only) over the fetched room view. */
  readonly roomActivity?: Readonly<Record<string, Readonly<Record<string, RemoteActivity>>>> | undefined;
  /** #385: providers' image build/bootstrap progress from the owner-only `provider-setup` event. */
  readonly providerSetup?: Readonly<Record<string, ProviderSetupStatus>> | undefined;
  /** #453: upgrade drain state from the owner-only `server-drain` event (control state, kept across reconnects like pause). */
  readonly serverDrain?: ServerDrain | undefined;
}

/** C4 #359: what another Orcie's agent is doing in a shared room (or a host agent in a mirror), display only. */
export interface RemoteActivity {
  readonly state: "idle" | "working" | "browsing";
  /** The activity-row tool label only (never arguments or output); travels with working or browsing, never with idle. */
  readonly tool?: string;
  /** The agent's display name when the event carries one (a host agent in a guest's mirror). */
  readonly name?: string;
}
const isRemoteActivityState = (v: unknown): v is RemoteActivity["state"] => v === "idle" || v === "working" || v === "browsing";
const ROOM_ACTIVITY_TOOL = /^[A-Za-z0-9_.-]{1,40}$/;
/** The contract's `room_activity` stream event; spelled locally so this file also builds against an older contract copy. */
type RoomActivityStreamEvent = { readonly id: number; readonly type: "room_activity"; readonly conversationId: unknown; readonly agentId: unknown; readonly state: unknown; readonly tool?: unknown; readonly name?: unknown };
type WebStreamEvent = StreamEvent | RoomActivityStreamEvent;

export interface ActivityCall {
  readonly id: string; readonly tool: string; readonly summary: string; readonly startedAt: string;
  readonly done: boolean; readonly ok?: boolean;
  /** When this page saw the call start (its own clock), so a live "running for" isn't thrown off by a server clock that differs. */
  readonly seenAt?: number;
  /** D77: the owner can fetch this call's input and output; the turn had read untrusted content by then. */
  readonly hasDetail?: boolean;
  readonly tainted?: boolean;
  /** When the call ended, from the update event; absent while it runs. */
  readonly endedAt?: string;
  /** The server's fixed end code for a failed call (#76), shown only through the page's own words. */
  readonly reason?: ActivityEndReason;
  /** D150: a non-zero exit code the tool reported in its result, shown as "exit code N" (dsh's exit pill). */
  readonly exitCode?: number;
  /** D150: the signal that killed the tool call ("SIGKILL", ...), from the tool's own result marker. */
  readonly signal?: string;
  /** D150: the first line of a failed call's own result text, shown in place of the summary like dsh's errorSummary. */
  readonly errorSummary?: string;
}

function setCalls(state: StreamState, cid: string, agentId: string, calls: readonly ActivityCall[]): StreamState["activity"] {
  const here = { ...(state.activity[cid] ?? {}) };
  if (calls.length === 0) delete here[agentId]; else here[agentId] = calls;
  return { ...state.activity, [cid]: here };
}

/** byo-agents §9.7 [automapal-orcie-fe-3]: what the status card shows. The times are the server's; the card only counts from them. */
export interface ExternalCardView {
  readonly claimId: string;
  readonly claimAt?: string;
  readonly step?: string;
  readonly stepAt?: string;
  readonly waiting?: { readonly queued: number };
  /** byo-agents §9.5 stall guard: the claim's last progress, and `stalled` once the server marked it (a step or the reply clears it). */
  readonly progressAt?: string;
  readonly stalled?: true;
  /** #1631 gap 5 [automapal-orcie-fe-2]: the agent asked the owner here (an open ask_owner) and waits for the answer. */
  readonly owner?: true;
  /** #1631 gap 5 [automapal-orcie-fe-2]: the agent's connector lost its heartbeat; the server clears it once it is back. */
  readonly offline?: true;
  /**
   * #1631 gap 6 [automapal-orcie-fe-3]: the claim ended in the agent's message. The card folds to "Done" with the steps it
   * published (their publicNote too), until the next claim or another message in the conversation. `at` is the message's time.
   */
  readonly done?: { readonly steps: readonly MessageStep[]; readonly at: string };
  /** The typing line went off without a message: the server paused the agent, or it went away. Shown only while the agent is blocked; dropped once it is not (dropOffCards). */
  readonly off?: true;
  /** The id of the event that turned it off: the app decides it lapsed only from an agent list read after it (#8502). */
  readonly offEvent?: number;
}

const isTime = (v: unknown): v is string => typeof v === "string" && v.length <= 40 && Number.isFinite(Date.parse(v));

/** The card from a `typing` event, or undefined when it has no usable claim id. */
export function cardOf(ev: { claimId?: unknown; claimAt?: unknown; step?: unknown; stepAt?: unknown; waiting?: unknown; queued?: unknown; progressAt?: unknown; stalled?: unknown; owner?: unknown; offline?: unknown }): ExternalCardView | undefined {
  if (typeof ev.claimId !== "string" || !/^[0-9a-f]{8,64}$/.test(ev.claimId)) return undefined;
  const q = ev.queued;
  return {
    claimId: ev.claimId,
    ...(isTime(ev.claimAt) ? { claimAt: ev.claimAt } : {}),
    ...(typeof ev.step === "string" && ev.step !== "" ? { step: ev.step.slice(0, 200) } : {}),
    ...(isTime(ev.stepAt) ? { stepAt: ev.stepAt } : {}),
    ...(ev.waiting === "session" ? { waiting: { queued: typeof q === "number" && Number.isInteger(q) && q >= 0 ? q : 0 } } : {}),
    ...(isTime(ev.progressAt) ? { progressAt: ev.progressAt } : {}),
    ...(ev.stalled === true ? { stalled: true as const } : {}),
    ...(ev.owner === true ? { owner: true as const } : {}),
    ...(ev.offline === true ? { offline: true as const } : {}),
  };
}

function setCard(state: StreamState, cid: string, agentId: string, card: ExternalCardView | undefined): StreamState["externalCards"] {
  const all = state.externalCards ?? {};
  if (!card && !all[cid]?.[agentId]) return state.externalCards;
  const here = { ...(all[cid] ?? {}) };
  if (card) here[agentId] = card; else delete here[agentId];
  return { ...all, [cid]: here };
}

/**
 * #1631 gap 6: a message in `cid` folds its sender's card to done (when it had one), and drops the other senders' cards that
 * are no longer live (done, or off): the conversation has moved on.
 */
function cardsAfterMessage(state: StreamState, m: MessageView): StreamState["externalCards"] {
  const all = state.externalCards ?? {};
  const was = all[m.conversationId];
  if (!was) return state.externalCards;
  const here: Record<string, ExternalCardView> = {};
  for (const [id, c] of Object.entries(was)) {
    if (id === m.senderId) here[id] = { claimId: c.claimId, ...(c.claimAt ? { claimAt: c.claimAt } : {}), done: { steps: m.steps ?? [], at: m.createdAt } };
    else if (!c.done && !c.off) here[id] = c;
  }
  return { ...all, [m.conversationId]: here };
}

/** #1631 gap 6 [automapal-orcie-fe-3]: drops these off cards (lapsedOffCards: their agent is not blocked). A live or done card stays. */
export function dropOffCards(state: StreamState, which: readonly { conversationId: string; agentId: string }[]): StreamState {
  let all = state.externalCards;
  for (const { conversationId, agentId } of which) {
    const here = all?.[conversationId];
    if (!here?.[agentId]?.off || here[agentId]!.done) continue;
    const { [agentId]: _gone, ...rest } = here;
    all = { ...all, [conversationId]: rest };
  }
  return all === state.externalCards ? state : { ...state, externalCards: all };
}

/** Live state is not replayed, so after a reconnect it is dropped and rebuilt from fresh events. */
export function clearLive(state: StreamState): StreamState {
  // Agent statuses go too: the app refetches GET /api/agents on reconnect, and a stale status from
  // before the gap must not override the fresh list. The same goes for remote agents' live state (#359): the app
  // refetches GET /api/conversations on reconnect, and the server drops a state older than its 2-minute TTL.
  return { ...state, typing: {}, externalCards: {}, activity: {}, agents: {}, agentWorkingIn: {}, agentBrowser: {}, roomActivity: {} };
}

export function initialState(): StreamState {
  return { messages: {}, unread: {}, agents: {}, agentWorkingIn: {}, typing: {}, activity: {}, lastEventId: 0, needsResync: false, revoked: false };
}

function insertMessage(list: readonly MessageView[], m: MessageView): readonly MessageView[] {
  if (m.delivery !== undefined) return mergeMessages(list, [m]); // D128: a delivery change replaces the line
  if (list.some((x) => x.seq === m.seq)) return list; // delivered twice: harmless
  return [...list, m].sort((a, b) => a.seq - b.seq);
}

/**
 * Merge `incoming` into `list`, unique by seq (a fetched copy updates the stored one). D128: the owner's post to a shared room
 * is stored pending and takes a new seq when the host accepts it, so a line carrying `delivery` also replaces a stored line with
 * the same clientMessageId, and of two such lines the higher seq wins. Only lines that both carry `delivery` match: those are the owner's own posts, so a member's line
 * can't take one over by reusing its clientMessageId.
 */
export function mergeMessages(list: readonly MessageView[], incoming: readonly MessageView[]): readonly MessageView[] {
  const have = new Map(list.map((m) => [m.seq, m]));
  for (const m of incoming) {
    if (m.delivery !== undefined && m.clientMessageId) {
      // The renumbered line is always the newer one: a stale copy at a lower seq (a page fetched before delivery) is skipped.
      const twins = [...have].filter(([seq, x]) => seq !== m.seq && x.delivery !== undefined && x.clientMessageId === m.clientMessageId);
      if (twins.some(([seq]) => seq > m.seq)) continue;
      for (const [seq] of twins) have.delete(seq);
    }
    have.set(m.seq, { ...(have.get(m.seq) ?? {}), ...m });
  }
  return [...have.values()].sort((x, y) => x.seq - y.seq);
}

/** A reply changes its parent's count and latest-reply time, and never lowers a count. */
function applyThread(list: readonly MessageView[], t: ThreadSummary): readonly MessageView[] {
  return list.map((m) => {
    if (m.seq !== t.parentSeq) return m;
    const count = Math.max(m.replyCount ?? 0, t.replyCount);
    const last = t.replyCount >= (m.replyCount ?? 0) ? t.lastReplyAt : (m.lastReplyAt ?? null);
    return { ...m, replyCount: count, lastReplyAt: last };
  });
}

/** The key of one remote DM (a peer's shared agent) in `remoteDms`. */
export const remoteDmKey = (peerId: string, ref: string): string => `${peerId} ${ref}`;

export function applyEvent(state: StreamState, ev: StreamEvent): StreamState {
  return apply(state, ev as WebStreamEvent);
}

function apply(state: StreamState, ev: WebStreamEvent): StreamState {
  if (state.revoked) return state; // nothing after a revoke is trusted
  // Control events act whatever their id: after a server restart the ids can restart lower, and
  // ignoring a resync or a revoke because of that would leave stale data on screen.
  if (ev.type === "session-revoked") return { ...initialState(), lastEventId: ev.id, revoked: true };
  if (ev.type === "resync") return { ...state, lastEventId: ev.id, needsResync: true };
  if (ev.id <= state.lastEventId) return state; // already seen
  const base = { ...state, lastEventId: ev.id };
  switch (ev.type) {
    case "message": {
      const id = ev.message.conversationId;
      let list = insertMessage(state.messages[id] ?? [], ev.message);
      if (ev.thread) list = applyThread(list, ev.thread); // applies even if the reply was a duplicate
      // An agent's message ends its typing indicator.
      const typingHere = (state.typing[id] ?? []).filter((a) => a !== ev.message.senderId);
      return { ...base, messages: { ...state.messages, [id]: list }, typing: { ...state.typing, [id]: typingHere }, externalCards: cardsAfterMessage(state, ev.message), activity: setCalls(state, id, ev.message.senderId, []) };
    }
    case "conversation":
      return { ...base, unread: { ...state.unread, [ev.conversationId]: ev.unread } };
    case "agent":
    {
      const workingIn = ev.workingIn !== undefined ? ev.workingIn.filter(isValidId) : ev.status === "idle" || ev.status === "stopped" ? [] : undefined;
      const agentWorkingIn = workingIn !== undefined ? { ...state.agentWorkingIn, [ev.agentId]: workingIn } : state.agentWorkingIn;
      const b = (ev as { browserStatus?: unknown }).browserStatus;
      const agentBrowser = isAgentBrowserStatus(b) ? { ...state.agentBrowser, [ev.agentId]: b } : state.agentBrowser;
      return { ...base, agents: { ...state.agents, [ev.agentId]: ev.status }, agentWorkingIn, agentBrowser };
    }
    case "typing": {
      const now = (state.typing[ev.conversationId] ?? []).filter((a) => a !== ev.agentId);
      const typing = { ...state.typing, [ev.conversationId]: ev.on ? [...now, ev.agentId] : now };
      // §9.7: a line with a claim id replaces the agent's card; one without keeps it (a plain renewal). #1631 gap 6: off keeps
      // the card marked `off` (the app shows it only while the agent is blocked or offline); a done card stays done.
      const had = state.externalCards?.[ev.conversationId]?.[ev.agentId];
      const card = ev.on ? cardOf(ev) : had && !had.done && !had.off ? { ...had, off: true as const, offEvent: ev.id } : undefined;
      const externalCards = card ? setCard(state, ev.conversationId, ev.agentId, card) : state.externalCards;
      // A turn that ends clears its live calls; the finished ones are in the message's work log.
      return { ...base, typing, externalCards, activity: ev.on ? state.activity : setCalls(state, ev.conversationId, ev.agentId, []) };
    }
    case "activity": {
      const calls = state.activity[ev.conversationId]?.[ev.agentId] ?? [];
      if ("item" in ev) {
        if (calls.some((c) => c.id === ev.item.id)) return base;
        const next = [...calls, { id: ev.item.id, tool: ev.item.tool, summary: ev.item.summary, startedAt: ev.item.startedAt, seenAt: Date.now(), done: false,
          ...(ev.item.hasDetail === true ? { hasDetail: true } : {}), ...(ev.item.tainted === true ? { tainted: true } : {}) }]; // every call of the turn is kept: the count and the turn's time cover all of it
        return { ...base, activity: setCalls(state, ev.conversationId, ev.agentId, next) };
      }
      const next = calls.map((c) => (c.id === ev.update.id ? { ...c, done: true, ok: ev.update.ok, ...(typeof ev.update.endedAt === "string" ? { endedAt: ev.update.endedAt } : {}), ...(ev.update.tainted === true ? { tainted: true } : {}), ...endReason(ev.update.ok, (ev.update as { reason?: unknown }).reason),
        ...(ev.update.ok === false ? { ...callOutcome((ev.update as { exitCode?: unknown }).exitCode, (ev.update as { signal?: unknown }).signal), ...errorSummaryText((ev.update as { errorSummary?: unknown }).errorSummary) } : {}) } : c));
      return { ...base, activity: setCalls(state, ev.conversationId, ev.agentId, next) };
    }
    case "pause":
      return { ...base, pause: normalizePauseEvent(ev) };
    case "request":
      return { ...base, needs: { openCount: typeof ev.openCount === "number" && Number.isSafeInteger(ev.openCount) && ev.openCount >= 0 ? ev.openCount : (state.needs?.openCount ?? 0), changes: (state.needs?.changes ?? 0) + 1 } };
    case "browser": {
      const b = normalizeBrowserState(ev.state);
      if (!b || typeof ev.agentId !== "string" || !isValidId(ev.agentId)) return base;
      return { ...base, browsers: { ...(state.browsers ?? {}), [ev.agentId]: b } };
    }
    case "hire_plan": {
      // HR's proposed plan (propose_plan): the onboarding window fills its fields from the latest one per HR DM.
      const hp = normalizeHirePlan(ev.plan);
      if (!hp) return base;
      const had = state.hirePlans?.[hp.conversationId];
      if (had && Date.parse(had.at) > Date.parse(hp.at)) return base;
      return { ...base, hirePlans: { ...(state.hirePlans ?? {}), [hp.conversationId]: hp } };
    }
    case "access":
      // D78: the waiting-requests count; the page refetches GET /api/people/requests.
      return { ...base, access: { waiting: typeof ev.waiting === "number" && Number.isSafeInteger(ev.waiting) && ev.waiting >= 0 ? ev.waiting : (state.access?.waiting ?? 0), changes: (state.access?.changes ?? 0) + 1 } };
    case "notices":
      // D94: the owner's security notices changed; the bell takes `open`, the Needs-you page refetches GET /api/notices.
      return { ...base, notices: { open: typeof ev.open === "number" && Number.isSafeInteger(ev.open) && ev.open >= 0 ? ev.open : (state.notices?.open ?? 0), changes: (state.notices?.changes ?? 0) + 1 } };
    case "invites":
      // D98: an invite was added or changed state; the bell takes `waiting`, the invite cards refetch GET /api/peers/invites.
      return { ...base, invites: { waiting: typeof ev.waiting === "number" && Number.isSafeInteger(ev.waiting) && ev.waiting >= 0 ? ev.waiting : (state.invites?.waiting ?? 0), changes: (state.invites?.changes ?? 0) + 1 } };
    case "remotedm.updated": {
      // C3: a reply or refusal for one of the owner's remote DMs; only well-formed ids count.
      if (!isValidId(ev.peerId) || typeof ev.ref !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(ev.ref)) return base;
      const key = remoteDmKey(ev.peerId, ev.ref);
      return { ...base, remoteDms: { ...state.remoteDms, [key]: (state.remoteDms?.[key] ?? 0) + 1 } };
    }
    case "room_activity": {
      // C4 #359: a remote agent's live state in a shared room (host) or a host agent's in a mirror (guest). Display only;
      // a malformed event is dropped, and the tool label travels only with working or browsing.
      const raw = ev as { conversationId?: unknown; agentId?: unknown; state?: unknown; tool?: unknown; name?: unknown };
      const cid = raw.conversationId, aid = raw.agentId, st = raw.state;
      if (typeof cid !== "string" || !isValidId(cid) || typeof aid !== "string" || !isValidId(aid) || !isRemoteActivityState(st)) return base;
      const tool = st !== "idle" && typeof raw.tool === "string" && ROOM_ACTIVITY_TOOL.test(raw.tool) ? raw.tool : undefined;
      const prev = state.roomActivity?.[cid]?.[aid];
      const name = typeof raw.name === "string" && raw.name.trim() !== "" && raw.name.length <= 80 ? raw.name : prev?.name;
      const entry: RemoteActivity = { state: st, ...(tool ? { tool } : {}), ...(name ? { name } : {}) };
      return { ...base, roomActivity: { ...state.roomActivity, [cid]: { ...(state.roomActivity?.[cid] ?? {}), [aid]: entry } } };
    }
    case "room_changed":
      // C4: a shared room changed; App refetches the room list, so the state itself has nothing to keep.
      return base;
    case "room_pending":
      return { ...base, roomPending: { waiting: typeof ev.waiting === "number" && Number.isSafeInteger(ev.waiting) && ev.waiting >= 0 ? ev.waiting : (state.roomPending?.waiting ?? 0), changes: (state.roomPending?.changes ?? 0) + 1 } };
    case "server-drain": {
      // #453: an upgrade started or finished draining, or the set of running turns changed. A malformed event is ignored.
      const drain = normalizeServerDrain(ev);
      if (!drain) return base;
      return { ...base, serverDrain: drain };
    }
    case "provider-setup": {
      // #385: a provider's build progress changed (contract ProviderSetupStatus). The provider id is validated; a malformed event is dropped.
      const raw = ev as unknown as { providerId?: unknown };
      if (typeof raw.providerId !== "string" || !isValidId(raw.providerId)) return base;
      return { ...base, providerSetup: { ...(state.providerSetup ?? {}), [raw.providerId]: normalizeProviderSetup(ev) } };
    }
    case "proposal": {
      // #576: a held self-edit proposal was added or decided (owner only). The profile page's held list refetches on the bump.
      const raw = ev as unknown as { agentId?: unknown };
      if (typeof raw.agentId !== "string" || !isValidId(raw.agentId)) return base;
      return { ...base, proposals: { ...(state.proposals ?? {}), [raw.agentId]: (state.proposals?.[raw.agentId] ?? 0) + 1 } };
    }
    case "notify":
      // #1444: the in-app channel's "look here" notice. Nothing shows it yet (a later web change); the request card it points at
      // still arrives on its own event, so dropping it here changes nothing. [automapal-orcie-be]
      return base;
    case "perms.changed":
      // #1633: this person's role got new keys; App swaps the session's perms, so the state itself has nothing to keep. [automapal-orcie-fe-3]
      return base;
    case "todos.changed":
      // #1669: this person's to-do queue changed (d1669 §6). The to-do list that refetches on it is fe-2's #1676; until it lands
      // the event is known and dropped. [automapal-orcie-be]
      return base;
    case "policy.changed":
      // #1672 slice 3 [automapal-orcie-be-3]: a policy naming this person or their role changed (d1672 §8). Nothing in the
      // stream state follows it: App bumps policyVersion, so /api/access/me and the access tables read again, and refetches the
      // session. [automapal-orcie-fe-2]
      return base;
    default:
      // session-revoked and resync returned above, so only the cases above can reach here.
      return assertNever(ev);
  }
}

/** Call after the lists and message tails have been refetched. */
export function resyncDone(state: StreamState): StreamState {
  // C4 #359: live remote-agent state is never replayed; the refetched room views carry the current snapshot.
  return { ...state, needsResync: false, roomActivity: {} };
}
