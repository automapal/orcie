import type { Ask } from "./domain/requests.js";
import type { AgentReport, NoticeCode, NoticeParams, NoticeReason, ActivityEndReason, ActivityEntry, ActivityDetailBody, AuditEntry, AutonomyLevel, PauseState, PromiseView, ReminderView, RequestAnswer, RequestView, AgentOrg, AgentProfile, ProfileBy, ConversationView, ProviderAccount, ProviderAccountKind, ReplyMode, RoomPolicy, MessageView, ThreadSummary, StreamEvent, SearchHit, DeliveryState, MessageStep, TodoResultMeta } from "@orcie/contract";

export interface LocalEndpointRow { baseUrl: string; hasKey: boolean; models: string[]; toolsOk: Record<string, boolean>; lastCheck: string }
export interface NewMessage {
  readonly conversationId: string;
  readonly senderId: string;
  readonly senderName: string;
  readonly senderRole: MessageView["senderRole"];
  readonly text: string;
  readonly clientMessageId?: string;
  /** D128: set only on the guest owner's own post in a mirror; it starts `pending`. */
  readonly delivery?: "pending";
  readonly parentSeq?: number;
  /** Set by the platform on its own notices only (system messages); clients show their fixed text for it. */
  readonly noticeCode?: NoticeCode;
  /** With a notice only: the agent it is about (owner views only, see MessageView.noticeAgentId). */
  readonly noticeAgentId?: string;
  /** #183: which sentence a notice's text is, and its words (see contract notice-reasons.ts). System messages only. */
  readonly noticeReason?: NoticeReason;
  readonly noticeParams?: NoticeParams;
  /** #1669 [automapal-orcie-be]: a to-do result's id and state. System messages only. */
  readonly meta?: TodoResultMeta;
  /** G5: uploads of this conversation not yet attached anywhere; checked and attached in the same transaction as the post. */
  readonly attachmentIds?: readonly string[];
  /**
   * Set by the platform, never by a client body: the message was written while working on tainted input (spec 04.5). A member's
   * message is always tainted, whatever is passed here.
   */
  readonly tainted?: boolean;
  /**
   * C4: the org label of another Orcie, for a message that came over a pairing; set by the server from the pairing record, never
   * from a client or a frame. Such a message is always stored tainted.
   */
  readonly senderOrg?: string;
  /** C4: the pairing (peer id) a `senderOrg` message came over; set by the server only. Lets the clear rule name our label for it. */
  readonly senderPeer?: string;
  /**
   * #1601 §3.3 [automapal-orcie-be-2]: set by the plugin host only, on a `messages.post`: the plugin's id and its manifest name (cut
   * to 40). Such a post is a member post (`senderRole: "member"`), always stored tainted, and never trusted under request #87.
   */
  readonly viaPlugin?: string;
  readonly viaPluginName?: string;
  /** #1662 §6 [automapal-orcie-be-2]: set by the channel host only, on a guest line (`senderRole: "guest"`) that came through a binding. */
  readonly channel?: { readonly bindingId: string; readonly groupLabel?: string; readonly entryLabel?: string };
  /**
   * byo-agents §9.3 [automapal-orcie-be-2]: the steps an external agent recorded on the claim this reply closes; set by the external
   * API only. Plain text, shown to everyone who sees the message.
   */
  readonly steps?: readonly MessageStep[];
  /**
   * D91 narrow `taint_orgs`: the peer ids whose unreviewed text tainted the turn that wrote this message. Set by the router only,
   * on tainted agent posts. A line with any is a peer line for the clear rule (only the owner's @mention of an agent clears it).
   */
  readonly taintOrgs?: readonly string[];
  /**
   * Trust (request #87): set by the router on a tainted agent post whose taint came only from the unreviewed member lines of this
   * conversation (no peer, web, tool-fetched or pulled-in text, and no other tainted turn of the agent). In a trusted room such a
   * line counts as reviewed when it is shown elsewhere. Absent on every other line, and on rows stored before this existed.
   */
  readonly taintLocal?: boolean;
}

export type AppendResult =
  | { status: "created" | "existing"; message: MessageView; thread?: ThreadSummary }
  | { status: "no-conversation" }
  | { status: "no-parent" }
  /** An attachment id that is unknown, of another conversation, or already attached: nothing was posted. */
  | { status: "bad-attachment" };

/** An uploaded file's row (G5). The bytes are in the data folder under files/<id>, never at a path built from the name. */
export interface StoredFile {
  readonly id: string; readonly conversationId: string; readonly name: string; readonly contentType: string; readonly size: number;
  readonly createdAt: string;
  /** The message it is attached to, once posted. */
  readonly messageSeq: number | null;
  /** #484: a file fetched from another Orcie's post: absent = ready; otherwise its bytes are not (all) here. */
  readonly state?: "fetching" | "unavailable" | "failed";
  /** #484: the host's id for it, the handle `room.file_get` used. */
  readonly remoteId?: string;
}

export type EventInput =
  | Omit<Extract<StreamEvent, { type: "message" }>, "id">
  | Omit<Extract<StreamEvent, { type: "conversation" }>, "id">;

export interface AgentRow {
  readonly id: string;
  readonly name: string;
  readonly providerId: string;
  /** #474: the provider account this agent runs on ("default" until the owner picks another). */
  readonly providerAccountId?: string;
  readonly model: string;
  readonly dmId: string;
  readonly role: "hr" | "worker";
  readonly cpus: number;
  readonly memoryMb: number;
  /** The disk limit: the owner's size for /data; absent means the install's default. */
  readonly diskGb?: number;
  /** Plain text as entered (spec 02.3); framed and neutralised only when it goes into a prompt. */
  readonly profile: AgentProfile;
  /** D125: the profile fields (and org team) last written by a member manager, with their person id. Absent when all are the owner's. */
  readonly profileBy?: ProfileBy;
  /** D125: the member manager who hired it (POST /api/org/agents); absent for the owner's and HR's hires. */
  readonly hiredBy?: string;
  /** Web search and page reading allowed (agent-browser B1). */
  readonly web: boolean;
  /** Its own browser in a sidecar (agent-browser B2); only with `web`. */
  readonly browser: boolean;
  /** D71: passwordless sudo in its own container (off unless the owner turned it on). */
  readonly sudo: boolean;
  /** D119: the owner's "Don't add to shared rooms"; absent or false means it can be added. */
  readonly noSharedRooms?: boolean;
  /** Team, manager (agent id or "" for the owner) and responsibilities, for the org chart (U3). */
  readonly org: AgentOrg;
}

export interface Store {
  agents(): AgentRow[];
  /** Laid-off agents (spec 02.4), for GET /api/agents?include=retired. */
  retiredAgents(): AgentRow[];
  agent(id: string): AgentRow | undefined;
  agentForDm(conversationId: string): AgentRow | undefined;
  /** Derives a unique id from the name and creates the owner DM. */
  createAgent(input: { name: string; providerId: string; model: string; role?: "hr" | "worker"; cpus?: number; memoryMb?: number; profile?: Partial<AgentProfile>; web?: boolean; browser?: boolean; hiredBy?: string; providerAccountId?: string }): AgentRow;
  /** Sets the given profile fields, web and browser; the others stay. Undefined for an unknown or retired agent. */
  /** D125: `by` is a member manager's person id; every profile field (and org.team) given is then theirs. Without it, the owner's. */
  updateProfile(agentId: string, profile: Partial<AgentProfile>, web?: boolean, org?: Partial<AgentOrg>, browser?: boolean, by?: string): AgentRow | undefined;
  /** D71: the owner's sudo switch; undefined for an unknown or laid-off agent. */
  setSudo(agentId: string, on: boolean): AgentRow | undefined;
  /** D119: false turns "Don't add to shared rooms" on; undefined for an unknown or laid-off agent. */
  setSharedRooms(agentId: string, on: boolean): AgentRow | undefined;
  /** byo-agents §9.6: what a bring-your-own agent may do on a turn from this network room (its own owner's local grant; "discuss" when unset). */
  externalGrant(agentId: string, conversationId: string): "discuss" | "execute";
  setExternalGrant(agentId: string, conversationId: string, grant: "discuss" | "execute"): void;
  /** §9.6: leaving a room (or every room, without `conversationId`) drops the grant. */
  dropExternalGrants(agentId: string, conversationId?: string): void;
  /** D62: the active agents the one-time migration switched on whose owner hasn't been told yet (none once d62Told). */
  d62Switched(): AgentRow[];
  /** D62: the owner has been told about these; they are never listed again. */
  d62Told(agentIds: readonly string[]): void;
  /** Sets CPU and memory (checked by the caller). Undefined for an unknown or retired agent. */
  setResources(agentId: string, r: { cpus: number; memoryMb: number; model: string }): AgentRow | undefined;
  /** D100: the owner's provider switch, provider and model together (checked by the caller). Undefined for an unknown or retired agent. */
  setProvider(agentId: string, providerId: string, model: string): AgentRow | undefined;
  /** #474: the agent's provider account (checked by the caller). Undefined for an unknown or retired agent. */
  setProviderAccount(agentId: string, accountId: string): AgentRow | undefined;
  /** #474: the provider's accounts, oldest first. The migration made 'default' for every provider an agent already ran on. */
  providerAccounts(providerId: string): ProviderAccount[];
  providerAccount(providerId: string, accountId: string): ProviderAccount | undefined;
  /** Makes the 'Default' account if the provider has none yet; the existing login is that account. */
  ensureDefaultAccount(providerId: string, kind: ProviderAccountKind): ProviderAccount;
  /** A new account; label is already normalized. `label_taken` when the provider has that label (case-insensitive). */
  addProviderAccount(providerId: string, label: string, kind: ProviderAccountKind): { ok: true; account: ProviderAccount } | { ok: false; code: "label_taken" };
  renameProviderAccount(providerId: string, accountId: string, label: string): { ok: true; account: ProviderAccount } | { ok: false; code: "account_unknown" | "label_taken" };
  removeProviderAccount(providerId: string, accountId: string): boolean;
  /** #558: a local endpoint's address and last probe, by account id. */
  localEndpoint(accountId: string): LocalEndpointRow | undefined;
  setLocalEndpoint(accountId: string, e: LocalEndpointRow): void;
  /** #558: drops the address (the account row stays while agents use it, then every turn fails as unreachable). */
  removeLocalEndpoint(accountId: string): void;
  /** The active agents that run on this account. */
  agentsOnAccount(providerId: string, accountId: string): AgentRow[];
  /** The disk limit: the owner's size for /data. Undefined for an unknown or retired agent. */
  setDiskGb(agentId: string, gb: number): AgentRow | undefined;
  /** Lay-off (spec 02.4): the agent is a member of nothing and is woken nowhere; its rows and history stay. False if unknown or already retired. */
  retire(agentId: string): boolean;
  /** Creates the HR agent (id "hr", DM "dm-hr") once; later calls return it unchanged. */
  ensureHr(providerId: string, model?: string): AgentRow;
  /** Agents created at or after this time (for the hourly hiring cap). */
  /** Hires dated from `since` up to and including `until`; rows dated after `until` (a clock set back) never count. */
  agentsCreatedBetween(since: Date, until: Date): number;
  /** Time of the agent's newest message, if any. */
  lastReplyAt(agentId: string): string | undefined;
  /** #393: messages each agent posted at or after `sinceIso`, per agent (retired agents included). */
  agentPostCounts(sinceIso: string): Map<string, number>;
  /** #393: the text of agents' posts at or after `sinceIso` that contain `needle`, oldest first (Q119: so the first poster is known). */
  agentPostsContaining(sinceIso: string, needle: string): Array<{ agentId: string; text: string; createdAt: string }>;
  /** #1659 slice 3: `createdBy` is the creating person's id (default "owner", as for rooms made before the column). */
  createRoom(input: { title: string; agentIds: readonly string[]; replyMode?: ReplyMode; createdBy?: string }): ConversationView | "no-agent";
  /** The one agent-pair conversation of two agents (spec 01: agents message each other), created on first use. */
  ensurePair(agentId: string, otherId: string): ConversationView | "no-agent" | "self";
  /** PATCH /api/rooms/:id (U2). Undefined when there is no such room (DMs are not rooms). */
  /** `not-member`: ownerFacing names an agent that isn't a current agent member of the room (nothing is changed). */
  /**
   * #85 (b): deletes an archived room outright: the room, its messages (and their search rows), its members and its file rows, in
   * one transaction. Returns the ids of the files whose rows went (the caller removes their bytes); "not-archived" when it isn't
   * archived; undefined when there is no such room.
   */
  deleteRoom?(roomId: string): { fileIds: string[]; messages: number } | "not-archived" | undefined;
  updateRoom(roomId: string, patch: { title?: string; purpose?: string; replyMode?: ReplyMode; archived?: boolean; ownerFacing?: string | null; note?: string; policy?: RoomPolicy }): ConversationView | "not-member" | undefined;
  /** byo-agents §9.5 [automapal-orcie-be-4]: the room's policy as stored ({} when none set, or not a room). */
  roomPolicy?(roomId: string): RoomPolicy;
  /** D91 point 4: the room's note ("" when none or not a room). Local to this Orcie: never put in a C4 frame. */
  roomNote?(roomId: string): string;
  /** #1659 slice 3 (d1659 §6): the person who created the room (a room admin), or undefined (none, removed, or not a room). */
  roomCreator?(roomId: string): string | undefined;
  /** #1659 slice 3: sets or (null) clears the room's creator. */
  setRoomCreator?(roomId: string, by: string | null): void;
  /** Q187 / D3667 §3 [automapal-orcie-fe-2]: every room this person created (is room owner of). */
  roomsCreatedBy?(personId: string): string[];
  /** Q187 / D3667 §3 [automapal-orcie-fe-2]: archives (read-only) this person's own owner-DMs and member-DMs; returns their ids. ownerDmsOf then skips them. */
  closePersonDms?(personId: string): string[];
  /** D91 point 4: adds one line to the room's note (the room_note tool). "full" when the note would pass `max` characters (nothing is changed); undefined when there is no such room. */
  appendRoomNote?(roomId: string, line: string, max: number): "ok" | "full" | undefined;
  /** The agent leaves the room; its messages stay. */
  removeRoomMember(roomId: string, agentId: string): "ok" | "no-room" | "not-member";
  addRoomMember(roomId: string, agentId: string): "ok" | "no-room" | "no-agent";
  /** D115: a co-owner's own direct message with an agent (`dm-<agent>-<person>`), made on first need. Returns its id. */
  ensureCoOwnerDm(agentId: string, personId: string): string | undefined;
  /** D115: every owner-DM of this agent: the first owner's (`agent.dmId`) and each co-owner's, as `{conversationId, personId}`. A removed co-owner's (archived, Q187) is left out. */
  ownerDmsOf(agentId: string): Array<{ conversationId: string; personId: string }>;
  /** D115: whose direct message this is (the first owner is "owner"); undefined for rooms and agent pairs. */
  dmOwnerOf(conversationId: string): string | undefined;
  /** D116: a member's own DM with an agent they were granted, made when first needed. Undefined for an unknown or retired agent. */
  ensureMemberDm(agentId: string, personId: string): string | undefined;
  /** D108: a conversation's own relaxed setting; "default" follows the whole-Orcie switch. Undefined for an unknown conversation. */
  relaxedMode(conversationId: string): "default" | "on" | "off" | undefined;
  setRelaxedMode(conversationId: string, mode: "default" | "on" | "off"): boolean;
  /** D116: who a member DM belongs to and which agent is on the other side; undefined for any other conversation. */
  memberDmOf(conversationId: string): { personId: string; agentId: string } | undefined;
  /** D116: every member DM of one member (all agents). */
  memberDmsOf(personId: string): Array<{ conversationId: string; agentId: string }>;
  /** C3: the one `peerdm` conversation of a pairing with one of our agents, made when first needed. Undefined for an unknown or retired agent. */
  ensurePeerDm(agentId: string, peerId: string): string | undefined;
  /** C3: which pairing and agent a `peerdm` conversation is; undefined for any other conversation. */
  peerDmOf(conversationId: string): { peerId: string; agentId: string } | undefined;
  /** C3: every `peerdm` conversation of one agent, newest last message first. */
  peerDmsOfAgent(agentId: string): Array<{ conversationId: string; peerId: string; lastAt: string }>;
  conversations(): ConversationView[];
  conversation(id: string): ConversationView | undefined;
  messages(conversationId: string, q: { topOnly?: boolean; before?: number; limit?: number }): MessageView[] | undefined;
  /** Message search (U9). `canSee` is the viewer's visibility check, applied to every candidate; `before` is the opaque cursor of the previous page. */
  search(query: string, opts: { limit: number; before?: number; conversationId?: string; /** #157: only these conversations, filtered in the query (a member's readable set). */ within?: readonly string[]; showTaint: boolean; canSee: (conversationId: string) => boolean }): { results: SearchHit[]; nextBefore?: string };
  thread(conversationId: string, seq: number): { parent: MessageView; replies: MessageView[] } | undefined;
  append(m: NewMessage): AppendResult;
  /** D128 (see delivery.ts): the delivery state of the guest owner's posts in mirrors. */
  setDelivery?(conversationId: string, seq: number, st: DeliveryState): MessageView | undefined;
  /** #1662 §9 [automapal-orcie-be-2]: marks a binding's guest lines `channel.removed` (the binding was revoked); returns how many. */
  markChannelRemoved?(bindingId: string): number;
  /** #1662 §7 [automapal-orcie-be]: marks an agent line's channel reply failed or limited (MessageView.channelReply). */
  setChannelReply?(conversationId: string, seq: number, m: { state: "failed" | "limited"; groupLabel?: string }): MessageView | undefined;
  /** #1794 §6.2 [automapal-orcie-be]: marks one file of an agent line "not sent to group" (kept with the line's channel_reply; shown by slice 5). */
  setChannelFileMark?(conversationId: string, seq: number, fileId: string, m: { code: string; groupLabel?: string }): void;
  /** #1794 [automapal-orcie-be]: the ids of the files attached to a message, in order. */
  messageFileIds?(conversationId: string, seq: number): string[];
  deleteFailedPost?(conversationId: string, seq: number): boolean;
  pendingPosts?(): Array<{ conversationId: string; seq: number; text: string; clientMessageId: string; createdAt: string }>;
  pendingCount?(conversationId: string): number;
  messageByClientId?(conversationId: string, senderId: string, clientMessageId: string): MessageView | undefined;
  messageBySeq?(conversationId: string, seq: number): MessageView | undefined;
  /** G5 files: the row only; the caller has already written the bytes. `messageSeq`: #1794 a guest file let in, attached to its posted line. */
  addFile(f: Omit<StoredFile, "messageSeq"> & { readonly messageSeq?: number }): void;
  /** #484: a fetched file's state; "ready" clears it and sets the stored byte count. */
  setFileState?(id: string, state: "ready" | "fetching" | "unavailable" | "failed", size?: number, contentType?: string): void;
  file(id: string): StoredFile | undefined;
  /** Uploads never attached, created before `before`: the 24-hour sweep. */
  unattachedFiles(before: Date): string[];
  deleteFile(id: string): void;
  /** #85: true when any workspace has a row for this file id (the bytes folder is shared by the data folder's workspaces). */
  fileRowExists?(id: string): boolean;
  /** Bytes of every stored file (the instance quota). */
  fileBytes(): number;
  /** D63: who posted the message a file is attached to, and whether it was tainted; undefined while unattached (an owner upload). */
  fileOrigin?(id: string): { senderRole: "owner" | "member" | "agent" | "system" | "guest"; tainted: boolean } | undefined;
  /** D63: bytes of all files agents shared (FILE_LIMITS.agentTotalBytes). */
  agentFileBytes?(): number;
  markRead(conversationId: string): void;
  /** Events with an id above `after`, oldest first. */
  eventsAfter(after: number, limit: number): Array<{ id: number; json: string }>;
  maxEventId(): number;
  minEventId(): number;
  onEvent(listener: (id: number, json: string) => void): () => void;
  /** Puts a platform event (typing, agent status, activity) on the stream, with the next event id. */
  /** Sends a live-only event: it gets the next event id but is not stored, so it is never replayed after Last-Event-ID. */
  publishEvent(event: { type: "typing" | "agent" | "conversation" | "activity" | "room_activity" | "room_changed" | "pause" | "browser" | "request" | "hire_plan" | "access" | "notices" | "invites" | "room_pending" | "provider-setup" | "resync" | "remotedm.updated" | "server-drain" | "proposal" | "notify" | "perms.changed" | "policy.changed" | "todos.changed"; [k: string]: unknown }): void;
  close(): void;
}

/** Pause all and autonomy (spec 06, U8). */
export interface ControlStore {
  pauseState(): PauseState;
  paused(): boolean;
  /** True when it changed (a repeated pause or resume is a no-op). */
  setPaused(on: boolean, now: Date): boolean;
  autonomy(agentId: string): AutonomyLevel;
  /** Returns the level before. */
  setAutonomy(agentId: string, level: AutonomyLevel): AutonomyLevel;
  /** D124: the agent's one stored report, or undefined. Never an expiry: the next report replaces it. */
  report(agentId: string): AgentReport | undefined;
  setReport(agentId: string, r: AgentReport): void;
  /** Deletes the report; returns what was stored (so the caller can audit its time), undefined when there was none. */
  clearReport(agentId: string): AgentReport | undefined;
  /** Per-agent pause (spec 06.2): when it was paused, or undefined. Stored, so it survives a restart. */
  agentPausedSince(agentId: string): string | undefined;
  /** #1317: the member (person id) who paused the agent, or undefined when an owner did (or the agent isn't paused). */
  agentPausedBy?(agentId: string): string | undefined;
  /** True when it changed. byMember: the person id of a report-to member who paused it; leave it out for an owner. */
  setAgentPaused(agentId: string, on: boolean, now: Date, byMember?: string): boolean;
  /** The owner's own daily limits; null means the default. */
  agentLimits(agentId: string): { dailyTokens: number | null; dailyActions: number | null };
  setAgentLimits(agentId: string, l: { dailyTokens: number | null; dailyActions: number | null }): void;
  /**
   * D102 relaxed mode (owner, 2026-12-09, off by default): when it was turned on, or undefined. Stored, so it survives a restart.
   * On: the taint gate's refusals, the post-vault_get lockdown and the Claude-only limits on the browser and the vault are off.
   */
  relaxedSince(): string | undefined;
  /** True when it changed. */
  setRelaxed(on: boolean, now: Date): boolean;
  /** D114: when the host-agents switch was turned on, or undefined while it is off (the default). */
  hostAgentsSince?(): string | undefined;
  /** D114: turns the host-agents switch on or off; false when it was already so. */
  setHostAgents?(on: boolean, now: Date): boolean;
  /** D114: a host agent's folder (absolute, resolved at hire); undefined for every other agent. */
  hostFolder?(agentId: string): string | undefined;
  setHostFolder?(agentId: string, folder: string): void;
  /** #195: the owner's tmux session a host agent is linked to (one Orcie did not start), or undefined. */
  hostLink?(agentId: string): string | undefined;
  /** #195: the agent linked to a session, or undefined. */
  hostLinkedAgent?(session: string): string | undefined;
  /** #195: links (a string) or unlinks (undefined) an agent. The session name is unique per workspace. */
  setHostLink?(agentId: string, session: string | undefined): void;
  /** D105: the owner's "Your name in shared rooms" (a room label), sent with their posts in rooms other Orcies share; unset: the owner's own Orcie name (#358), or "Owner" only when the install has no name at all. */
  roomName(): string | undefined;
  setRoomName(name: string | undefined): void;
  /** Usage on one UTC day ("YYYY-MM-DD"). */
  usage(agentId: string, day: string): { tokens: number; actions: number };
  addUsage(agentId: string, day: string, tokens: number, actions: number): void;
}

/** Reminders and promises (spec 03.3-03.4, U7). `agentId` on an end call limits it to that agent's own (agent tools). */
export interface ReminderStore {
  /** D115: `conversationId` is the owner DM the reminder was booked in, so it fires back there. */
  addReminder(agentId: string, note: string, dueAt: Date, now: Date, conversationId?: string): ReminderView | "limit";
  /** D115: the owner DM a reminder was booked in, if one was recorded. */
  reminderConversation(id: string): string | undefined;
  reminder(id: string): ReminderView | undefined;
  /** Pending ones by due time, or with `all` every state, newest first; at most 500. */
  /** #1317: `conversationIds` keeps only reminders set in those conversations or in none (a manager's view). */
  reminders(q: { agentId?: string | undefined; all?: boolean; agentIds?: readonly string[] | undefined; conversationIds?: readonly string[] | undefined }): ReminderView[];
  /** Ends a pending reminder (fired or cancelled). False when unknown, not pending, or not the given agent's. */
  endReminder(id: string, state: "fired" | "cancelled", now: Date, agentId?: string): boolean;
  /** Pending reminders due at or before now, oldest first, at most 100 per call. */
  due(now: Date): ReminderView[];
  addPromise(agentId: string, text: string, dueAt: Date | undefined, now: Date): PromiseView | "limit";
  /** #1317: `agentIds` (on both lists) keeps only those agents' rows (a manager's view); empty means none. */
  promises(q: { agentId?: string | undefined; all?: boolean; agentIds?: readonly string[] | undefined }, now: Date): PromiseView[];
  endPromise(agentId: string, id: string, state: "done" | "cancelled", now: Date): boolean;
}

/** Requests for input and approvals (spec 05, G1); see adapters/sqlite-requests.ts. */
export type RequestListState = "open" | "snoozed" | "history" | "fyi" | "all";
export type RedeemResult = "used" | "not_yours" | "not_an_approval" | "not_answered" | "not_approved" | "denied" | "already_used" | "grant_expired" | "action_differs";
export interface RequestStore {
  /**
   * Stores a request, or returns the open one with the same title (existing; marked when a tainted repeat made it tainted),
   * or refuses over a limit, or when the open one with that title has another kind or action (conflict).
   */
  ask(agentId: string, conversationId: string, a: Ask, tainted: boolean, now: Date):
    { request: RequestView; existing: boolean; marked?: boolean } | { refused: "limit" | "rate" | "conflict"; error: string };
  get(id: number): RequestView | undefined;
  list(state: RequestListState, agentId?: string): RequestView[];
  /** Open requests only, never snoozed or fyi: the Needs you bell. */
  openCount(): number;
  /** #1317: `byMember` is the D125 manager who answered for the agent they manage; omitted when an owner answered. */
  answer(id: number, a: RequestAnswer, now: Date, byMember?: string): RequestView | "not_found" | "already_answered";
  snooze(id: number, minutes: number, now: Date): RequestView | "not_found" | "not_open";
  /** D122: answers this agent's open or snoozed password requests for this site (an https origin); returns them. */
  passwordSaved(agentId: string, site: string, now: Date): RequestView[];
  dismiss(id: number): { request: RequestView; changed: boolean } | "not_found" | "answered";
  /** Marks the agent's approved grant used, atomically, when the action text is byte-equal; otherwise why not. */
  redeem(agentId: string, id: number, action: string, now: Date): RedeemResult;
  /** #1604 [automapal-orcie-be]: this agent's newest approval for exactly this action, in any state. */
  latestApproval(agentId: string, action: string): RequestView | undefined;
  /** Expires open approvals past 24 hours and wakes snoozed requests that are due; the ones it changed. */
  sweep(now: Date): { expired: RequestView[]; woken: RequestView[] };
}

export interface AiAdapter {
  reply(prompt: string): Promise<string>;
}

export interface Clock {
  now(): Date;
}

/** Opaque reference to a provider's own session; stored against (workspace, agent, conversation). */
export interface SessionRef {
  readonly providerId: string;
  readonly value: string;
}

/** Why a container couldn't be reached: not running, no published port, no connection on the port, or an HTTP status. */
export type ContainerDownReason = { cause: "not_running" | "no_port" } | { cause: "no_connect"; port: number } | { cause: "http"; status: number };

/** #229: why a connected agent's call failed, as a code the router turns into one system notice. Never carries a credential or
 *  message text; `status` is the service's HTTP status when it answered with one. */
export type ConnectorErrorCode = "login_expired" | "unreachable" | "egress_refused" | "redirect" | "bad_reply" | "service_error" | "timeout" | "stopped" | "rate_limited";
export class ConnectorError extends Error {
  constructor(readonly code: ConnectorErrorCode, readonly status?: number) { super(`connector ${code}${status ? ` (${status})` : ""}`); }
}
/** #229 slice 6 (d229 Trust): at most `calls` requests to one agent's service in any `perMs` window, counted across all its
 *  conversations. A turn over the rate sends nothing and fails as `rate_limited`; one call in flight per conversation is the router's. */
export const CONNECTOR_RATE = { calls: 20, perMs: 60_000 } as const;

/** #1007: when a provider's usage limit resets, for people: "14:05 UTC", or with the date when it is 20 hours or more away. */
export function resumeLabel(ms: number, now: number = Date.now()): string {
  const iso = new Date(ms).toISOString();
  return ms - now < 20 * 3600_000 ? `${iso.slice(11, 16)} UTC` : `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

/** A turn the provider ended with its own structured error code (P0b); any other failure is a plain Error. */
export class ProviderTurnError extends Error {
  constructor(message: string, readonly code: "model_not_found" | "stopped_vault" | "container_down" | "provider_limit" | "host_folder_shared" | "host_not_claude" | "local_unreachable", /** For container_down: why the server couldn't reach the container (the doctor row's causes), as a code with its numbers. */ readonly reason?: ContainerDownReason,
    /** #1007: for provider_limit, when the provider's limit resets (ms since epoch), if it said. */ readonly resumeAt?: number) { super(message); }
}

export type TurnEvent =
  | { type: "text"; text: string }
  /** The model's reasoning for this step (DSH assistant message reasoning block); a Think activity row, never a post. */
  | { type: "thinking"; text: string }
  /** `host`: for a web page read, the page's host name only (never the URL), from the agent service. */
  /** D150: `input` is the call's arguments as JSON text (bounded), when the runner has them, for the owner's detail (D77). */
  | { type: "tool"; name: string; summary: string; host?: string; id?: string; input?: string }
  /** How a `tool` with that `id` ended; a provider that doesn't send it has each call end when the next event comes. */
  /** D150: `output` is the result's text (bounded) for the owner's detail; `exitCode`/`signal` are a tool's own end status;
   *  `errorSummary` is the first line of a failed call's result text (never for a refusal). */
  | { type: "tool_end"; id: string; ok: boolean; reason?: "refused" | "error"; output?: string; exitCode?: number; signal?: string; errorSummary?: string }
  /** #374: four token buckets (uncached input, cache write, cache read, output); `estimated` marks a fallback count. */
  | { type: "usage"; inputTokens: number; cacheWriteTokens: number; cacheReadTokens: number; outputTokens: number; estimated?: boolean }
  /** #454: a model the runtime says it ran. */
  | { type: "ran"; model: string }
  /** #454: the buckets of each model that ran the turn, when the runtime splits them. */
  | { type: "models"; models: { model: string; inputTokens: number; cacheWriteTokens: number; cacheReadTokens: number; outputTokens: number }[] };

/** Runs one tool call an agent made during a turn, in the context of that turn. Throws to refuse; the message reaches the agent. */
/**
 * D63: moves file bytes between the server and the agent's container, host to container only (the container has no route to
 * the server). `push` writes a fetched file into the agent's /data/files and returns its path there; `pull` opens a file of the
 * agent's own storage for share_file, at most `maxBytes` (the agent service refuses anything that isn't a regular file under /data).
 */
export interface FileIO {
  push(id: string, name: string, bytes: Buffer): Promise<string>;
  pull(path: string, maxBytes: number): Promise<{ name: string; body: import("node:stream").Readable }>;
}
export type ToolHandler = (name: string, args: unknown, io?: FileIO) => Promise<string>;

/** What a tool call runs in: who and where are fixed by the turn; taint is decided by the server from what the turn was given (D30). */
export interface ToolContext {
  readonly agentId: string;
  /** D116: set by the router for a turn in a member's own DM: only remember, recall and read_room run, all kept to that member (the store scopes them). */
  readonly memberDm?: boolean;
  readonly conversationId: string;
  /** Read at each call: the router sets it mid-turn after the first web call (agent-browser B1). */
  tainted: boolean;
  /**
   * Set by the router from what it delivered, never by the agent: the turn runs in the agent's own owner DM and every message
   * delivered into it was written by the owner. Hiring and room creation need it (spec 02.3, scenario 31).
   */
  ownerOnly?: boolean;
  /**
   * D102 relaxed mode, read when the turn starts (set by the router): the taint gate (GATED) lets these tools run in a tainted
   * turn. `tainted` itself is unchanged, so what the turn posts is still labelled.
   */
  readonly relaxed?: boolean;
  /** The running turn's own key (set by the router): a vault get holds its secret against this turn (D37). */
  turnKey?: string;
  /** D63: taints the rest of the turn (set by the router), as a web call does: fetch_file of a file the owner didn't upload. */
  taint?: () => void;
  /** D93: called with the lines (conversation and seq) a tool result (recall, read_room) is about to show; the router taints the turn if any is not reviewed for this agent in its own conversation, and adds their peer orgs. */
  pulledIn?: (lines: readonly { readonly conversationId: string; readonly seq: number }[]) => void;
  /** D91: the peer ids behind this turn's taint and the agent's other tainted turns (set by the router); empty when none. */
  taintOrgs?: () => readonly string[];
  /**
   * #1669 [automapal-orcie-be-4]: the person this turn serves (d1669 §1 "on behalf of"), set by the router: the sender of the
   * latest member or owner line delivered into the turn (`guest:<org>` for a guest). Unset for a turn with no human line (a
   * scheduled turn); assign_todo then skips check 2 and stores no on-behalf-of (d1669 §3), with no fallback to the hirer.
   */
  readonly onBehalfOf?: string;
}

/** The server's decision on one tool call (contract ToolDecision; D37 rule 1). */
export interface ToolDecisionResult { readonly allow: boolean; readonly reason?: string }
/** Asked before every tool call the provider runs itself (the CLI's hook, or the fake provider's own tools). */
/** #642 slice 2 [automapal-orcie-be-3]: an agent's ticked connector tools by server, with the schema from the last Refresh. */
export type ConnectorTools = ReadonlyArray<{ readonly server: string; readonly tools: ReadonlyArray<{ readonly name: string; readonly description?: string; readonly inputSchema: unknown }> }>;
export type DecideTool = (tool: string, input: unknown) => ToolDecisionResult;

export type LoginState = "ok" | "missing" | "expired";

/** One AI provider (ARCHITECTURE section 13). Adapters register by id. */
export interface AiProvider {
  readonly id: string;
  /** A provider this release doesn't list in PROVIDERS (the test provider) names its own default model here (P0b reset). */
  readonly defaultModel?: string;
  /** Interactive sign-in, run by setup and the provider commands. */
  signIn(): Promise<void>;
  checkLogin(): Promise<LoginState>;
  /** The models the signed-in account offers, if the provider can tell (OpenAI: the ChatGPT account's Codex list); undefined if unknown. */
  accountModels?(): Promise<readonly string[] | undefined>;
  /** `system` is the framed profile, appended to the agent's system instructions on every call, resumed ones included. `signal` is Stop: when it fires, the provider ends the turn at once (closes its request, so the CLI is killed). */
  runTurn(input: { agentId: string; /** The conversation this turn belongs to (a connected agent keys its session and consent by it). */ conversationId?: string; sessionRef: SessionRef | undefined; prompt: string; model: string; /** D63: up to 4 images of this turn's messages, base64. */ images?: ReadonlyArray<{ id: string; contentType: string; data: string }>; onToolCall?: ToolHandler; signal?: AbortSignal; system?: string; web?: boolean; browser?: boolean; webNow?: () => boolean; decide?: DecideTool;
    /** C3/C4: a restricted turn runs with no tools but the one named in `onToolCall`'s allow-list, a fresh session, no web, browser or images. A provider that cannot do this refuses the turn (RESTRICTED_UNSUPPORTED); it never falls back to a normal turn. */
    restricted?: boolean;
    /** D102: relaxed mode is on for this turn; a container provider tells the agent, whose runner may widen its tool rule by it. */
    relaxed?: boolean;
    /** #642: the names of the skills in the agent's read-only snapshot, so its Skill tool may load them. Never on a restricted turn. */
    skills?: readonly string[];
    /** #642 slice 2: the owner's connector tools ticked for this agent, run by the server (`onToolCall`). Never on a restricted turn. */
    connectorTools?: ConnectorTools;
    /** D66: git's credential helper in the agent's container asks for a code-host credential for this https host; a refusal (with its code, #1017) or undefined refuses. Never a tool, never in the turn's text. */
    codeHost?: (host: string, path?: string) => CodeHostAnswer }): AsyncIterable<TurnEvent> & {
    /** Resolves after the stream ends with the session to resume next time. */
    readonly session: Promise<SessionRef>;
  };
}

export type ProviderLookup =
  | { ok: true; provider: AiProvider }
  | { ok: false; reason: "unknown-provider" | "login-required" };

export interface ProviderRegistry {
  register(provider: AiProvider): void;
  ids(): string[];
  /** Fails closed: an unknown id or a login that is not "ok" gives no provider and never another one. */
  resolve(providerId: string): Promise<ProviderLookup>;
  remove(providerId: string): void;
  /** The provider's default model: PROVIDERS' first, else the registered provider's own; undefined when it has none. */
  defaultModel(providerId: string): string | undefined;
  /** The models offered for the provider now: PROVIDERS' list narrowed to the account's (offeredModels); [] for one without a list. */
  models(providerId: string): Promise<readonly string[]>;
}

/** Session table keyed by (workspace, agent, conversation); never shared across conversations (D22). */
export interface SessionStore {
  /** `profileHash` is the hash of the profile frame the session was made under ("" for none). */
  /**
   * `taintFresh`: the session has held tainted text (04.5); stays set until the owner ends it, across restarts and ended sessions.
   * `ref` is absent for an ended session kept only for its taint.
   */
  get(agentId: string, conversationId: string, providerId: string): { ref?: SessionRef; taintFresh: boolean; profileHash: string; taintOrgs?: readonly string[]; lastSeq?: number } | undefined;
  /** `taintOrgs` (D91): the peer ids whose text the tainted session holds; kept with the taint until the owner's @mention clears it.
   *  D100: one row per provider (`ref.providerId`); `get` reads the given provider's row only. */
  put(agentId: string, conversationId: string, ref: SessionRef, taintFresh: boolean, profileHash?: string, taintOrgs?: readonly string[]): void;
  /**
   * D100: a turn on the provider ended; `seq` is the newest message in the conversation then (its own reply included). On a resume,
   * later messages before the batch (another provider's turns, after a switch back) are shown as history. `lastSeq` in `get`.
   */
  seen?(agentId: string, conversationId: string, providerId: string, seq: number): void;
  /** Ends one conversation's session (for example when an agent leaves a room). */
  end(agentId: string, conversationId: string): void;
  /** Ends every session of an agent that ran on the provider. */
  endForProvider(providerId: string): number;
}

/** "agent" holds each agent's own platform token (spec 02.5); it is not a provider token and never leaves its own container. */
export type CredentialKind = "provider" | "connector" | "agent" | "signin";

/**
 * #1017: the answer to git's credential helper: the credential, or a refusal with its code ("not_granted", "token_scope:personal";
 * never a secret or the agent's text), which the helper shows git so the agent's turn can say why. undefined: refused, no reason.
 */
export type CodeHostAnswer = { readonly username: string; readonly password: string } | { readonly refused: string; readonly entries?: readonly string[] } | undefined;

/** Platform credentials (provider tokens, connector credentials); not the owner's vault (D25). */
export interface CredentialStore {
  /** kind and name are ids; each credential is its own file. */
  put(kind: CredentialKind, name: string, secret: string): void;
  get(kind: CredentialKind, name: string): string | undefined;
  remove(kind: CredentialKind, name: string): boolean;
  list(kind: CredentialKind): string[];
}

export interface ContainerSpec {
  /** Agent id; also names the container (`automapal-orcie-<workspace>-<agent>`, labelled with the workspace, D34). */
  readonly agentId: string;
  readonly image: string;
  /** Host folder mounted as the agent's own storage. */
  readonly storageDir: string;
  /** Environment for the container, for example the agent token and its own provider's token. Never put on a command line. */
  readonly env: Readonly<Record<string, string>>;
  readonly cpus: number;
  readonly memoryMb: number;
  /** uid:gid the container runs as; defaults to 1000:1000. Match the server's own so it can write the storage folder. */
  readonly user?: string;
  /** Port the agent service listens on inside the container; published on loopback only, random host port. */
  readonly servicePort: number;
  /**
   * The agent's browser sidecar (agent-browser B2), when `browser` is on: its image and its own storage folder (never inside
   * storageDir, never mounted into the agent). Absent: no sidecar, and one left from before is removed.
   * D62: `ensure` only mounts the sidecar's socket volume into the agent; the sidecar itself starts per turn (startBrowser).
   */
  readonly browser?: { readonly image: string; readonly storageDir: string; readonly seccompProfile: string; readonly disk?: DiskLimit; readonly downloadMaxMb?: number };
  /**
   * The size limit on /data: a sparse ext4 image in `dir` (`<dataDir>/disks`), mounted instead of storageDir. storageDir's files
   * are copied in once when the disk is made, and the folder is kept. Absent: storageDir is bind-mounted, with no limit.
   */
  readonly disk?: DiskLimit;
  /**
   * D71: passwordless sudo inside the container. Adds CHOWN, DAC_OVERRIDE, FOWNER, SETUID, SETGID and KILL, drops
   * no-new-privileges and makes the root filesystem writable. Everything else stays: NET_ADMIN and NET_RAW dropped, the default
   * seccomp profile, the limits and the network; never --privileged, never the Docker socket.
   */
  readonly sudo?: boolean;
  /**
   * #642: the agent's skills snapshot (`<dataDir>/skills/<agent>/<hash>`, written only by Orcie), bind-mounted read-only at
   * /opt/orcie-skills. A change of `hash` recreates the container. Absent: nothing is mounted.
   */
  readonly skills?: { readonly dir: string; readonly hash: string };
}

/** A size-limited disk: its image folder (`<dataDir>/disks`) and its size in GB. */
export interface DiskLimit { readonly dir: string; readonly gb: number }

export type ContainerState = "running" | "stopped" | "missing";

export interface ContainerInfo {
  readonly state: ContainerState;
  readonly image?: string;
  /** Id of the image the container was created from (not the tag, which can be rebuilt). */
  readonly imageId?: string;
  /** Loopback host port of the agent service, when running. */
  readonly hostPort?: number;
  /** Set when the agent was started with its browser off because the sidecar could not start safely (D58(d)). */
  readonly browserOff?: BrowserOff;
}

/** D62: what startBrowser needs; the same fields as ContainerSpec.browser plus the agent's id, user and CPUs. */
export interface BrowserStartSpec { readonly agentId: string; readonly image: string; readonly storageDir: string; readonly seccompProfile: string; readonly user?: string; readonly cpus: number; readonly disk?: DiskLimit; readonly downloadMaxMb?: number }

/** Why an agent's browser stayed off at its start, and what happened to the sidecar (fixed words; D58(d)). */
export interface BrowserOff { readonly code: "wrong_profile" | "browser_start_failed"; readonly removal: "removed" | "killed" | "kill_failed" }

/** Container runtime behind a swappable port (ARCHITECTURE section 3, item 11). */
/** Raw RFB both ways: write the page's (filtered) bytes, read the sidecar's. `close` ends the exec. */
export interface BrowserLiveStream {
  write(data: Buffer): void;
  onData(fn: (data: Buffer) => void): void;
  onEnd(fn: () => void): void;
  close(): void;
}

export interface ContainerRuntime {
  /** Creates and starts the agent's container, replacing a stale one; storage is kept. */
  ensure(spec: ContainerSpec): Promise<ContainerInfo>;
  inspect(agentId: string): Promise<ContainerInfo>;
  /** #176: containers the engine holds in the Created state (made, never started), by name and image; for the doctor's stray-container row. */
  listCreated?(): Promise<Array<{ name: string; image: string }>>;
  /** #1469: containers of ours, not running, that still hold an agent's host-block volume (not that agent's own container). */
  hostBlockOrphans?(): Promise<Array<{ name: string; image: string; volume: string; running?: true }>>;
  stop(agentId: string): Promise<void>;
  /** Removes the container only; storage stays. */
  remove(agentId: string): Promise<void>;
  /** The disk limit: detaches the agent's disks (after its containers are gone); the image files stay. */
  releaseDisks?(agentId: string, dir: string, images: { data: string; browser?: string }): Promise<void>;
  /**
   * The owner changed the agent's /data size: grows it live (the volume may be mounted), or shrinks it offline (the caller
   * removes the container first; DiskTooSmall when the files don't fit). Nothing to do when the disk isn't made yet.
   */
  resizeDisk?(agentId: string, dir: string, gb: number, user: string, image: string): Promise<void>;
  /** Lay-off: packs the agent's data disk into outDir/name in an unprivileged container; false when it has no disk. */
  archiveDisk?(agentId: string, dir: string, outDir: string, name: string, user: string, image: string): Promise<boolean>;
  /**
   * Stops every container of this workspace (for `down`); returns how many were stopped. Storage stays. #351 QA
   * [automapal-orcie-be-4]: rejects with ContainersLeftRunning when Docker didn't list them or some didn't stop, so no caller
   * reports a clean stop while agents run on.
   */
  stopAll(): Promise<number>;
  /**
   * `orcie uninstall`: removes every container, network and volume carrying this install's workspace label, by label only and
   * checked again per object (D34). Files in the data folder are not touched here. #190 [automapal-orcie-be-4]: with
   * `volumes: false` the volumes stay (uninstall --server without --purge keeps the data); 0 volumes is then reported.
   */
  /** `left`, when set, names what is still there (an rm, an inspect or a network/volume list failed), e.g. "1 container". */
  removeWorkspace?(o?: { volumes?: boolean }): Promise<{ containers: number; networks: number; volumes: number; left?: string[] }>;
  setLimits(agentId: string, limits: { cpus: number; memoryMb: number }): Promise<void>;
  /**
   * D48 migration: removes containers of an older namespace (`oldNamespace`, by its label) whose every mount is inside
   * `dataDir`, so this install's containers move to its own namespace. Another install's (mounts elsewhere) are never touched.
   * Storage stays on disk. Returns the names removed, and those that mount this folder but were left, with why.
   */
  removeLegacy?(oldNamespace: string, dataDir: string): Promise<{ removed: string[]; left: Array<{ name: string; reason: string }> }>;
  /** One label of a local image; undefined when the image or the label is missing. */
  imageLabel?(image: string, key: string): Promise<string | undefined>;
  /** The engine's CPUs and memory (Docker Desktop's VM on a Mac); undefined if it cannot be read. */
  engine?(): Promise<{ cpus: number; memoryMb: number } | undefined>;
  logs(agentId: string, tail: number): Promise<string>;
  exec(agentId: string, argv: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }>;
  /** Stops only the agent's browser sidecar, if it has one (pause); `ensure` starts it again. */
  stopBrowser?(agentId: string): Promise<void>;
  /**
   * D62: starts the agent's sidecar (its network, the egress proxy and the socket volume as needed) and checks its profile.
   * Fails with WrongProfileError or BrowserStartFailedError (docker-runtime) when it can't run safely; then nothing is left running.
   */
  startBrowser?(spec: BrowserStartSpec): Promise<void>;
  /** D62: removes the sidecar container only (never pauses it); its socket volume, network and profile folder stay. */
  removeBrowser?(agentId: string): Promise<void>;
  /** D62: the sidecar's state and, once it has exited, its exit code. */
  inspectBrowser?(agentId: string): Promise<{ state: "running" | "exited" | "missing"; exitCode?: number }>;
  /** D62: the engine's memory minus the agent containers' limits (not the sidecars'), in MB; undefined when unknown. */
  freeMemoryMb?(): Promise<number | undefined>;
  /** One control command to the agent's browser sidecar (B3, B4); undefined when it has none. */
  browserControl?(agentId: string, command: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown> | undefined>;
  /** D69: the egress proxy's hold for the agent's sidecar (hosts) or none (null); true once the proxy confirms it. */
  egressHold?(agentId: string, hosts: readonly string[] | null): Promise<boolean>;
  /** A byte stream to the sidecar's VNC socket (B3 live view), over `docker exec -i`; undefined when it has no browser. */
  browserLive?(agentId: string): Promise<BrowserLiveStream | undefined>;
  /**
   * #642 slice 3: starts (or reuses) the agent's connector sidecar: its own internal network, out only through the egress
   * proxy. `fingerprint` (the pins and the env values) goes into the HMAC label only, so a change recreates the sidecar.
   */
  startConnectors?(spec: ConnectorStartSpec): Promise<void>;
  /** #642 slice 3: one fresh `ctl.mjs` process in the sidecar over `docker exec -i`; undefined when it isn't running. */
  connectorPipe?(agentId: string): Promise<BrowserLiveStream | undefined>;
  /** #642 slice 3: removes the connector sidecar, its network and its cache volume (label-checked). */
  removeConnectors?(agentId: string): Promise<void>;
}

/** #642 slice 3 (Author: [automapal-orcie-be-2]): the connector sidecar's start; env values reach it only through the HMAC. */
export interface ConnectorStartSpec { readonly agentId: string; readonly image: string; readonly egressImage: string; readonly user?: string; readonly fingerprint: Readonly<Record<string, string>> }

export interface JournalMessage {
  readonly conversationId: string;
  readonly conversationTitle: string;
  readonly seq: number;
  readonly senderName: string;
  readonly text: string;
  readonly createdAt: string;
  /** `others()` only: the agent itself wrote this message (its own words rank higher in automatic recall). */
  readonly mine?: boolean;
  /** #223: the message came from a peer Orcie (its org); senderRole then says whether an agent or a person wrote it. Absent for local senders. */
  readonly senderOrg?: string;
  readonly senderRole?: string;
}

/** #373: hashes of the prompt blocks last shown to one agent in one conversation (notes+promises, roster, rooms). */
export interface PromptBlockHashes {
  readonly notes?: string;
  readonly roster?: string;
  readonly rooms?: string;
  /** D91 point 4: the room note block. */
  readonly note?: string;
}

/** Long-term memory (spec 03.2). The journal is derived from the stored messages, never copied, so it cannot drift. */
export interface MemoryStore {
  /** Conversations the agent takes part in: its own DM and the rooms it is a member of. D115: in a turn in a co-owner's DM it is that DM and the rooms, never the first owner's DM (and in the first owner's turns, never a co-owner's). */
  conversationIds(agentId: string, turnConversationId?: string): string[];
  /**
   * D106: the rooms of `conversationIds` (same per-turn scope), oldest first, each with its title and the names of the agents in it
   * (laid-off agents left out). The agent itself is in each. Empty for an unknown agent.
   */
  rooms(agentId: string, turnConversationId?: string): Array<{ id: string; title: string; purpose?: string; agents: string[]; sharedFrom?: string }>;
  // #505: `sharedFrom` (the host's org) marks a mirror of another Orcie's room the agent was added to: listed and readable, never written to or searched.
  /** #gpt-issues: the agent's chats with other agents (agent-pair) in the same per-turn scope, oldest first, each with the other agent's name (laid-off agents left out). */
  chats(agentId: string, turnConversationId?: string): Array<{ id: string; with: string }>;
  /** The agent's own DM with the owner, by its id (not by list position); undefined for an unknown agent. */
  dmOf(agentId: string, turnConversationId?: string): string | undefined;
  /** D116: in a turn in a member's own DM, the agent's home notes followed by that member's notes; otherwise the home notes. */
  notes(agentId: string, turnConversationId?: string): string;
  /** When the notes last changed (ISO), if ever. */
  notesUpdatedAt(agentId: string, turnConversationId?: string): string | undefined;
  /** Appends one note; returns false when the agent is unknown or the note is empty. */
  /** D116: in a member's DM turn the note goes into that member's own notes, never the agent's home notes. */
  remember(agentId: string, text: string, at: Date, turnConversationId?: string): boolean;
  /** Keyword search over the notes and the agent's journal. Only the agent's own conversations are searched. */
  recall(agentId: string, query: string, limit: number, turnConversationId?: string): { notes: string[]; messages: JournalMessage[] };
  /** Recent messages of one conversation, only when the agent takes part in it. */
  /** The newest `limit` messages, oldest first; with `before`, only those with a lower seq (paging back, wake cap). */
  readRoom(agentId: string, conversationId: string, limit: number, before?: number, turnConversationId?: string): JournalMessage[] | undefined;
  /** Journal messages of the agent's other conversations, newest first. */
  others(agentId: string, exceptConversationId: string, limit: number): JournalMessage[];
  /** When the agent last took a turn in this conversation (ISO), set by `touch`. */
  lastLookedAt(agentId: string, conversationId: string): string | undefined;
  touch(agentId: string, conversationId: string, at: Date): void;
  /** #373: the hashes of the blocks last shown in this conversation; empty when none were shown yet. */
  blockHashes(agentId: string, conversationId: string): PromptBlockHashes;
  /** #373: saves the hashes of the blocks shown now; a field left out keeps its old value. */
  saveBlockHashes(agentId: string, conversationId: string, hashes: PromptBlockHashes): void;
}

export interface DeliveredMessage { readonly seq: number; readonly senderId: string; readonly senderName: string; readonly senderRole: "owner" | "member" | "agent" | "system" | "guest"; readonly text: string; readonly createdAt: string; readonly tainted: boolean; /** Set when it is a reply in a thread: the thread's first message. */ readonly parentSeq?: number; /** Files attached to it (D63): the agent sees id, name and size. */ readonly files?: ReadonlyArray<{ readonly id: string; readonly name: string; readonly size: number; readonly contentType?: string }>; /** C4: the other Orcie's org for a guest's line (D120 counts it to "Guests from <org>"). */ readonly senderOrg?: string; /** #1669: a to-do result's id and state. */ readonly meta?: TodoResultMeta; /** #1662 §8: a chat guest's line's binding (its grant is read at each turn). */ readonly channel?: { readonly bindingId: string } }

/** Who is in a conversation, what each agent has seen, and what the loop guard needs (spec 01 sections 3 and 5). */
export interface DeliveryStore {
  kind(conversationId: string): "owner-dm" | "room" | "agent-pair" | "member-dm" | "peerdm" | undefined;
  title(conversationId: string): string | undefined;
  /** Agent members in member order: a room's members (none while it is archived), or the one agent of an owner DM. */
  members(conversationId: string): Array<{ id: string; name: string }>;
  /** Trust (owner's request #87, option C): the owner trusts a room, so its member lines count as reviewed when they show up in another conversation. */
  trusted(conversationId: string): boolean;
  /** Sets or clears the trust of a room. Returns whether it changed. */
  setTrusted(conversationId: string, on: boolean, at: Date): boolean;
  /** "sequential" only for a room set so (U2); everything else answers in parallel. */
  replyMode(conversationId: string): ReplyMode;
  /**
   * D106: the agent a room post naming nobody wakes, chosen now and never stored: the room's set agent if it is still a member, else
   * the earliest-joined agent member; undefined for a room with no agent member (and for anything that isn't a room).
   */
  ownerFacing?(conversationId: string): string | undefined;
  /** byo-agents §9.5 [automapal-orcie-be-4]: the room's policy ({} when none set, or not a room): who may start turns, and the agent-only run limit. */
  roomPolicy?(conversationId: string): RoomPolicy;
  /** Last message number the agent has seen in the conversation (0 if none). */
  position(agentId: string, conversationId: string): number;
  /** Moves the position forward, never back. */
  advance(agentId: string, conversationId: string, seq: number): void;
  /**
   * D87, one message one reply: moves the position from exactly `from` to `to`, in one statement. False if it is no longer at
   * `from` (another turn, maybe in another process or session, already handled these messages), so the caller posts nothing.
   */
  claim?(agentId: string, conversationId: string, from: number, to: number): boolean;
  /** Messages after the agent's position from others (not its own, not system notices except a due reminder), oldest first. */
  unseen(agentId: string, conversationId: string, limit: number): DeliveredMessage[];
  /** The newest `limit` unseen messages (as `unseen` picks them), oldest first, and how many unseen ones come before them (wake cap). */
  /**
   * The newest `limit` unseen messages, and about the older unseen ones not returned: how many, whether any is tainted, and
   * whether all of them are the owner's own untainted posts (QA on 654927d2: a wake's taint and owner-only checks cover them too).
   */
  unseenTail?(agentId: string, conversationId: string, limit: number): { messages: DeliveredMessage[]; older: number; olderTainted: boolean; olderAllOwner: boolean };
  /** A thread's root (its text, whoever wrote it, a system notice too) and who replied (ids only, no system notices): room thread routing. */
  threadSenders?(conversationId: string, rootSeq: number): { root?: { senderId: string; senderRole: "owner" | "member" | "agent" | "system" | "guest"; text: string }; repliers: string[] };
  /** System notices posted after the last message that isn't one (newest first), at most 50. */
  noticesSinceLastPost?(conversationId: string): string[];
  /** byo §9.5: the last `limit` messages before `beforeSeq`, system notices included (oldest first): sender role and text only. */
  recentWithNotices?(conversationId: string, beforeSeq: number, limit: number): Array<{ senderRole: string; text: string; seq?: number; senderId?: string }>;
  /** Idle wake: wake lines (sender "wake") since the last owner message and since `dayStart`, the time of the last message, and whether the last agent message was tainted. */
  /** Pending still_working wakes, kept in the database so a restart does not lose them. */
  setWake?(agentId: string, dueAtMs: number, conversationId?: string): void;
  clearWake?(agentId: string): void;
  wakesDue?(nowMs: number): Array<{ agentId: string; dueAtMs: number; conversationId?: string }>;
  wakeStats?(conversationId: string, agentId: string, dayStart: string): { sinceOwner: number; today: number; lastAt: string | undefined; lastAgentTainted: boolean };
  /** Consecutive agent messages at the end of the conversation with no person in between; system notices neither count nor reset. */
  trailingAgentRun(conversationId: string): number;
  /** Texts of the newest system notices among the last `window` messages, to avoid repeating a notice. */
  recentNotices(conversationId: string, window: number): string[];
  /**
   * Spec 04.7 for external agents: the conversation holds a member message with no newer owner message that the agent has handled
   * (its position at or past that owner message).
   */
  unhandledMember(agentId: string, conversationId: string): boolean;
  /** Messages after `after`, oldest first, at most `limit` (read_room for external agents). */
  messagesAfter(conversationId: string, after: number, limit: number): DeliveredMessage[];
  /** D87: the newest `limit` messages of this conversation with a number below `beforeSeq` (oldest first, system notices left out), and how many older ones there are. */
  recentBefore?(conversationId: string, beforeSeq: number, limit: number): { messages: DeliveredMessage[]; older: number };
  /** D91 clear rule: the rows it reads (domain/review.ts). */
  review?: ReviewSource;
}

export interface AuditEvent {
  /** Short dotted name, for example "tool.refused". */
  readonly kind: string;
  readonly agentId?: string;
  readonly conversationId?: string;
  /** Plain reason or detail; never a secret or message text. */
  readonly detail: string;
}

/** Append-only record of refusals and other security-relevant events (spec 04). */
/** The activity feed (U11): one line per tool call, holding only what the live activity event shows. */
export interface ActivityLog {
  /** `argsHash` (a hash of the redacted arguments) lets a retried turn recognise a platform call an earlier attempt made (G4). */
  start(e: { callId: string; turnId: string; agentId: string; conversationId: string; tool: string; summary: string; argsHash?: string; tainted?: boolean }, at: Date): void;
  /** Every call logged under a turn, oldest first: what a retried turn's earlier attempts did (G4). */
  calls(turnId: string, agentId: string, conversationId: string): Array<{ tool: string; summary: string; argsHash: string | null; ok: boolean | null }>;
  /** `reason`: the code for a failed call whose cause is known, never the tool's own text. */
  /** D150: `outcome` is a tool's own end status (a non-zero exit code, the signal that killed it) and, for a failure, the
   *  first line of its result text; never the whole output. */
  end(callId: string, ok: boolean, at: Date, reason?: ActivityEndReason, tainted?: boolean, outcome?: { exitCode?: number; signal?: string; errorSummary?: string }): void;
  /** Ties every call of a turn to the reply that turn posted (its seq in the conversation). */
  attachReply(turnId: string, replySeq: number): void;
  /** #1317: `agentIds` keeps only those agents' calls, `conversationIds` only calls in those conversations (a manager's view); empty means none. */
  page(q: { limit: number; before?: number; agentId?: string; conversationId?: string; replySeq?: number; agentIds?: readonly string[]; conversationIds?: readonly string[] }): ActivityEntry[];
  /**
   * D77: stores one part of a call's detail. The text must already be redacted (vault values, token patterns); it is cut to
   * ACTIVITY_DETAIL_MAX_BYTES here. `withheld` stores the fixed marker instead of any output (vault tools).
   */
  detail?(callId: string, part: { input: string } | { output: string } | { withheld: true } | { outputBytes: number }): void;
  /** D77: a call's detail by feed entry id or live call id; undefined if unknown, pruned or never recorded (provider-run calls). */
  getDetail?(id: string): ActivityDetailBody | undefined;
}

/**
 * A turn in flight (G4, spec 02.7 and 09.4). Written before the provider is called and deleted on every way the turn ends in
 * this process, so a row found at start-up is a turn a crash or kill interrupted. Keyed by `turnKey`, which every attempt of
 * the same turn keeps.
 */
export interface TurnRow {
  turnKey: string; agentId: string; conversationId: string;
  /** The last seq of the batch the turn was handling. */
  upto: number;
  /** 1 for the first attempt; a retry stores its number before it calls the provider, so a second kill counts. */
  attempt: number;
  /** Tainted from the start or from a mid-turn web call or tool result: set before the next tool call runs. */
  tainted: boolean;
  /** D91: the peer ids that tainted it, so a retry stamps the same `taint_orgs`. */
  taintOrgs?: readonly string[];
  startedAt: string;
  /** Tokens and actions this batch has been charged so far, across attempts: a retry charges only beyond them. */
  chargedTokens: number; chargedActions: number;
}
/** D98: one Orcie-to-Orcie invite as its owner sees it. Never a fingerprint, key or Google address. */
export type InviteSenderState = "waiting" | "code" | "paired" | "not_accepted" | "failed" | "cancelled";
export type InviteReceiverState = "code" | "confirming" | "paired" | "failed" | "declined";
export type InviteView =
  | { id: string; direction: "out"; name: string; state: InviteSenderState; code?: string; expiresAt?: string }
  | { id: string; direction: "in"; name: string; state: InviteReceiverState; code?: string; expiresAt?: string };
/** Refusals the store throws as `new InviteError(code)`; the owner API maps each to its HTTP status. */
// `no_name`: this Orcie has no active cloud name (the owner claims one in Settings); checked on `start` before anything is sent.
export type InviteErrorCode = "name_unknown" | "self_invite" | "already_open" | "invite_blocked" | "invite_ended" | "rate_limited" | "cloud_unreachable" | "no_name";
/**
 * #351 QA [automapal-orcie-be-4]: stopAll stopped `stopped` containers but left some running: `left` of them failed to stop,
 * or `left` is undefined when Docker didn't list them at all.
 */
export class ContainersLeftRunning extends Error {
  constructor(readonly stopped: number, readonly left: number | undefined) {
    super(left === undefined ? "Docker didn't list the agents' containers, so they may still be running" : `${left} agent container${left === 1 ? "" : "s"} didn't stop`);
    this.name = "ContainersLeftRunning";
  }
}

export class InviteError extends Error { constructor(readonly code: InviteErrorCode) { super(code); this.name = "InviteError"; } }

/** D98: the invite and pairing record (orcie-backend-dev implements it; the owner API in d98-owner-api only calls it).
 *  - `start` is the sender's Invite (sends `invite`); `cancel` is the sender's.
 *  - `accept` is the receiver's press, only in state `code` (sends `confirm`); a second press while `confirming` returns the view and
 *    sends nothing. `decline` is the receiver's.
 *  - An ended invite throws `invite_ended`; an unknown id, or an id of the other direction, returns undefined (the API answers 404). */
export interface PairingStore {
  list(): InviteView[];
  start(name: string): Promise<InviteView>;
  accept(id: string): Promise<InviteView | undefined>;
  decline(id: string): Promise<boolean>;
  cancel(id: string): Promise<boolean>;
  /** Fires on every added invite and every state change. Returns the unsubscribe. */
  onChange(f: () => void): () => void;
}

/**
 * D98: the sqlite record behind PairingStore (automapal-backend-dev implements it; the state machine and the signed mailbox
 * client call it and keep no invite state of their own). Rows hold no key, only fingerprints; nothing here ever leaves the Mac.
 * - `put` inserts or replaces by id; `get`/`open` read; `setState` is a compare-and-set on `from`, so two racing writers
 *   cannot both move an invite (returns false if the state was not `from`).
 * - `pin` stores the peer's key fingerprint at first confirmation, in one transaction: it never replaces an existing pin and
 *   returns false when that peer is already pinned to a different fingerprint (true when stored or when the same fingerprint is
 *   already there). `pinned` returns the stored one.
 * - `approved` moves `confirming` to `paired` and pins the peer in one transaction. It writes no audit row: the Accept route
 *   already records `pairing_approved`, and the state machine records `peer.invite_accepted`. A second call returns false.
 * - Restart: nothing in progress resumes. At start every unfinished row ends (incoming `failed`, with no decline sent; outgoing
 *   `failed`, or `not_accepted` once past `expiresAt`); only finished rows and pins survive. Nonces and commits never touch disk.
 */
export interface PairingRecord {
  put(row: InviteRow): void;
  get(id: string): InviteRow | undefined;
  list(): InviteRow[];
  setState(id: string, from: InviteRow["state"], to: InviteRow["state"], at: Date, patch?: Partial<Pick<InviteRow, "code" | "expiresAt">>): boolean;
  pinned(peerName: string): string | undefined;
  pin(peerName: string, fingerprint: string, at: Date): boolean;
  /** Moves `confirming` to `paired` and pins the peer, atomically. False if not `confirming` or the peer is pinned to another fingerprint. */
  approved(id: string, peerFingerprint: string, at: Date): boolean;
}
export interface InviteRow {
  id: string; direction: "out" | "in"; peerName: string;
  state: InviteSenderState | InviteReceiverState;
  code?: string; expiresAt?: string; createdAt: string; updatedAt: string;
}

export interface TurnLog {
  begin(r: TurnRow): void;
  update(turnKey: string, patch: Partial<Pick<TurnRow, "upto" | "attempt" | "tainted" | "taintOrgs" | "chargedTokens" | "chargedActions">>): void;
  end(turnKey: string): void;
  /** Rows left by an earlier process, oldest first. */
  leftover(): TurnRow[];
}

export interface AuditLog {
  /** Returns the new entry's id where the store has one (#1007: so a repeat can be folded into it). */
  record(e: AuditEvent, at: Date): void | number;
  /** #1007: rewrites an entry's detail (a repeated event's count); stores without ids omit it. */
  bump?(id: number, detail: string): void;
  recent(limit: number): Array<AuditEvent & { at: string }>;
  /** GET /api/audit (U11): newest first; `before` is an entry id; `kind` is an exact kind or a prefix ending in "."; `exclude`
   *  (#1007) leaves out a kind or prefix the same way (the Changes list without model calls). #1317 decision 6: `agentIds`
   *  keeps only rows about those agents (rows with no agent drop out) and `hidePrefixes` leaves out kinds starting with any of them. */
  page(q: { limit: number; before?: number; kind?: string; exclude?: string; agentIds?: readonly string[]; hidePrefixes?: readonly string[] }): AuditEntry[];
}

/**
 * #1444 (step 1 of #1440): a short notice for one member. Core writes it; a channel only carries it. Never room content: the
 * title of what is waiting and where to look. `link` is a path on this Orcie ("/requests"); anything else is dropped.
 */
export interface MemberNotification {
  readonly title: string;
  readonly text: string;
  readonly link?: string;
}

/**
 * #1444: a way to tell a member something (the in-app inbox now, web push, email or a chat app later). Registered on the server
 * (startServer's `notificationChannels`); its own secrets stay in its constructor and never reach an agent, a container or the
 * web. It gets an opaque person ref and the notice, and returns when the notice is handed on; a throw or a hang is audited as a
 * failed send and never stops the other channels. Each member turns each channel on or off (GET/PUT /api/me/notifications).
 */
export interface NotificationChannel {
  /** Lower case, 2 to 32 characters (domain/notifications.ts CHANNEL_ID); unique on this server. */
  readonly id: string;
  /** What the member sees beside the on/off switch. */
  readonly label: string;
  /** On for a member who has not chosen; off when unset. */
  readonly defaultOn?: boolean;
  send(to: { readonly personId: string }, n: MemberNotification): Promise<void> | void;
}

/** #1444: each member's on/off per channel; undefined when they have not chosen. */
export interface NotificationPrefs {
  get(personId: string, channelId: string): boolean | undefined;
  set(personId: string, channelId: string, on: boolean): void;
  /** Drops a person's choices (the person was removed). */
  forget(personId: string): void;
  /** #1440: drops every person's choice for one channel (its plugin was removed), so a later install of the same id starts off. */
  forgetChannel(channelId: string): void;
}

/**
 * #1440 slice 2 [automapal-orcie-be]: one running plugin, as the supervisor sees it (docs/design/plugin-host.md §3). The Docker
 * adapter is `docker run -i` (adapters/plugin-docker.ts); tests pass a fake. stdout carries JSON-RPC lines, stderr goes to the
 * rolling log only.
 */
export interface PluginProcess {
  write(line: string): void;
  onStdout(cb: (chunk: string) => void): void;
  onStderr(cb: (chunk: string) => void): void;
  /** Called once, with the exit code, or null when it was killed by a signal or never started. */
  onExit(cb: (code: number | null) => void): void;
  kill(): void;
}
export interface PluginProcessSpec {
  readonly pluginId: string;
  /** The unpacked package, mounted read-only at /plugin. */
  readonly packageDir: string;
  /** The manifest's `entry`, relative to the package. */
  readonly entry: string;
}
export type PluginProcessFactory = (spec: PluginProcessSpec) => PluginProcess;

/** #1440 slice 2: core's own plugin rows. Ids and refs only, never a person id, a secret or a notice. */
export interface PluginStore {
  /** The install id (16 random bytes, base64url) made at first install and kept across updates (§4). */
  installId(pluginId: string): string;
  /** Remove: the next install gets a new id, so new personRefs. */
  dropInstall(pluginId: string): void;
  queueForget(pluginId: string, personRef: string): void;
  queuedForgets(pluginId: string): string[];
  unqueueForget(pluginId: string, personRef: string): void;
  dropQueue(pluginId: string): void;
  /** #1662 slice 3 [automapal-orcie-be]: bindingRefs whose `channel.unbound` waits for the plugin's next start (§9 step 4). Optional so
   *  older fakes keep compiling; unset, an unbound for a stopped plugin is not kept. `dropQueue` clears these too. */
  queueUnbound?(pluginId: string, bindingRef: string): void;
  queuedUnbounds?(pluginId: string): string[];
  unqueueUnbound?(pluginId: string, bindingRef: string): void;
  /** §4 "Link my account": the ref linked an account on this notify entry (set on `link.complete` ok). */
  setLink(pluginId: string, entryId: string, personRef: string): void;
  hasLink(pluginId: string, entryId: string, personRef: string): boolean;
  /** Unlink (`link.forget`). */
  dropLink(pluginId: string, entryId: string, personRef: string): void;
  /** Forget person: every entry of this plugin. */
  dropRefLinks(pluginId: string, personRef: string): void;
  /** Remove: everyone's account links (§7). */
  dropLinks(pluginId: string): void;
  /** #1440 §4 `kv.get` [automapal-orcie-be-4]: the value, or undefined when the key isn't set. */
  kvGet(pluginId: string, key: string): string | undefined;
  /** `kv.put`: sets the key unless the plugin's total (UTF-8 bytes of every key plus value, the replaced value not counted) would go
   *  over `capBytes`. False, with nothing written, when it would. */
  kvPut(pluginId: string, key: string, value: string, capBytes: number): boolean;
  kvDelete(pluginId: string, key: string): void;
  /** Remove: the plugin's whole kv (§7). */
  dropKv(pluginId: string): void;
  /** #1601 §3.1 [automapal-orcie-be-2]: the owner's target for a `messages` entry: a room, or one thread of it (`parentSeq`). */
  setTarget(pluginId: string, entryId: string, target: PluginTarget | undefined): void;
  getTarget(pluginId: string, entryId: string): PluginTarget | undefined;
  /** Every target of the plugin, entry id → target. */
  targets(pluginId: string): Map<string, PluginTarget>;
  /** Remove (§5): the plugin's targets; the count dropped. */
  dropTargets(pluginId: string): number;
  /** A deleted room: every plugin's targets in it are cleared (§3.1). */
  dropTargetsIn(conversationId: string): void;
  /** §3.2: the threads this install started, by their first seq. */
  addThread(pluginId: string, conversationId: string, seq: number): void;
  hasThread(pluginId: string, conversationId: string, seq: number): boolean;
  dropThreads(pluginId: string): void;
  /** §3.2 `key`: the first answer for the key, if it is younger than `ttlMs`. */
  keyGet(pluginId: string, key: string, now: number, ttlMs: number): string | undefined;
  /** Keeps at most `cap` keys per plugin (the oldest go first) and none older than `ttlMs`. */
  keyPut(pluginId: string, key: string, answer: string, now: number, ttlMs: number, cap: number): void;
  dropKeys(pluginId: string): void;
  /** §3.3: the ref has an account link on any entry of this plugin. */
  hasAnyLink(pluginId: string, personRef: string): boolean;
  /** #2038 §6.2 [automapal-orcie-be]: the install form's saved answers; undefined until first saved. Optional so older fakes keep
   *  compiling. `dropInstall` clears them. */
  installSettings?(pluginId: string): PluginInstallSettings | undefined;
  setInstallSettings?(pluginId: string, s: PluginInstallSettings, at: number): void;
}

/** #2038 §6.2 [automapal-orcie-be]: what the owner saved on the install form. `choices`: choice id → option value. `audiences`: an
 *  `audience` setting's id → its value (not secret), kept only while its `when` holds. `reach`: `cloud` when a chosen option needs
 *  the cloud, else `own`; each binding copies it at pairing. */
export interface PluginInstallSettings {
  readonly choices: Readonly<Record<string, string>>;
  readonly audiences: Readonly<Record<string, string>>;
  readonly reach: ChannelReach;
}

/** #1601 §3.1: where a `messages` entry posts. `asMember`: the owner's "as linked members" tick. */
export interface PluginTarget { readonly conversationId: string; readonly parentSeq?: number; readonly asMember: boolean }

/** #1662 slice 2 [automapal-orcie-be-2]: a chat-channel binding (docs/design/d1662-chat-channels.md §3.1). */
export type ChannelGrant = "discuss" | "execute";
export type ChannelMode = "agent" | "room";
/** #2038 §6.2 [automapal-orcie-be]: how the chat service reaches this Orcie for a binding: through the cloud or the owner's own app. */
export type ChannelReach = "cloud" | "own";
export type ChannelSenders = "all" | "listed";
export type ChannelState = "pairing" | "on" | "revoked" | "broken";
export interface ChannelBindingRow {
  readonly bindingId: string;
  readonly pluginId: string;
  readonly channelId: string;
  /** Vendor strings; only in this table (§3.1). Unset while `pairing`. */
  readonly tenant?: string;
  readonly group?: string;
  readonly groupLabel: string;
  /** #2035 §15.1 [automapal-orcie-be]: unset on a `room` binding until it pairs (the room is made then). */
  readonly conversationId?: string;
  /** #2035 §15.2: a `room` binding's default agent, unset when the room has none. Always set on an `agent` binding. */
  readonly agentId?: string;
  /** #2035 §15.1: `agent` (made before #2035, §3.1 rules) or `room` (the group is its own room). Absent reads as `agent`. */
  readonly mode?: ChannelMode;
  /** #2035 §15.1: a `room` binding's ticked agents, in tick order, while it is `pairing` (the room's members once it pairs). */
  readonly agentIds?: readonly string[];
  readonly grant: ChannelGrant;
  readonly senders: ChannelSenders;
  readonly state: ChannelState;
  /** Q159 (#2038 §4): `cloud_bind` when the cloud would not record the space after pairing. */
  readonly brokenReason?: ChannelBrokenReason;
  readonly createdBy: string;
  readonly createdAt: number;
  readonly revokedAt?: number;
  readonly revokedBy?: string;
  /** While `pairing`: when the open code runs out. */
  readonly pairExpiresAt?: number;
  readonly hasHookKey: boolean;
  readonly lastDeliveryAt?: number;
  /** #1794 §9 [automapal-orcie-be-4]: the owner's file settings; absent until first set (in on, out off, the 10 MB cap, no let-in types). */
  readonly files?: ChannelBindingFiles;
  /** #2038 §6.2 [automapal-orcie-be]: the install's reach when the binding paired. Absent (paired before, or still pairing) reads as `own`. */
  readonly reach?: ChannelReach;
  /** Q159: the entry's opaque `cloud` label, set with `reach: "cloud"`. */
  readonly cloudProvider?: string;
  /** Q159 §4: the space the cloud pushed the code from, set at pairing; kept after revoke so the unbind can retry. */
  readonly cloudSpace?: string;
  /** Q159 §5: the binding_ref the cloud holds for the space, stored because it can't be worked back from the HMAC's inputs. */
  readonly bindingRef?: string;
}
export type ChannelBrokenReason = "no_agent" | "no_room" | "cloud_bind";
/** #1794 §9: what the owner set on a binding; the manifest's `files` still bounds it (plugin-chat-channels.ts `filesOf`). */
export interface ChannelBindingFiles { readonly in: boolean; readonly out: boolean; readonly maxBytes: number; readonly letIn: readonly string[] }
export interface ChannelSenderRule { readonly ruleId: string; readonly senderHash: string; readonly rule: "allow" | "block"; readonly label: string; readonly createdBy: string; readonly createdAt: number }
export interface ChannelKeys { readonly event: string; readonly message: string }
/** §5: a reservation of a delivery's two keys. `pending`: another delivery holds them and hasn't posted yet. */
export type ChannelReserve =
  | { readonly kind: "new" }
  | { readonly kind: "dup"; readonly seq: number; readonly threadSeq: number }
  | { readonly kind: "pending" }
  | { readonly kind: "full" };
export interface ChannelBindingPatch {
  readonly groupLabel?: string;
  /** #2035 §15.2: null clears a `room` binding's default agent. */
  readonly agentId?: string | null;
  readonly grant?: ChannelGrant;
  readonly senders?: ChannelSenders;
  readonly state?: "on" | "broken";
  readonly brokenReason?: ChannelBrokenReason | null;
  readonly lastDeliveryAt?: number;
  readonly files?: ChannelBindingFiles;
  /** Q159: set at cloud pairing. */
  readonly cloudSpace?: string;
  readonly bindingRef?: string;
}
/** #1662 §3–§6: core's chat-channel rows. Vendor ids only in bindings and routes; dedupe keys and sender ids only as hashes. */
export interface ChannelStore {
  /** §4.2: the install's owner-set tenant list. */
  tenants(pluginId: string): string[];
  setTenants(pluginId: string, tenants: readonly string[]): void;
  /** A new row; `group_bound` when the (channel, tenant, group) is already pairing or on. */
  create(row: ChannelBindingRow): "ok" | "group_bound";
  get(pluginId: string, bindingId: string): ChannelBindingRow | undefined;
  /** The room badge and a guest line know only the binding id (§6.1, §9). */
  byId(bindingId: string): ChannelBindingRow | undefined;
  list(pluginId: string): ChannelBindingRow[];
  /** Every binding (any plugin) into the room. */
  inConversation(conversationId: string): ChannelBindingRow[];
  /** Every pairing/on binding with this agent (any plugin). */
  withAgent(agentId: string): ChannelBindingRow[];
  setPairCode(bindingId: string, codeHash: string, expiresAt: number): void;
  /** §3.2: the `pairing` row whose open code has this hash (expired codes included, the caller checks). */
  byPairCode(pluginId: string, codeHash: string): ChannelBindingRow | undefined;
  /** Q159 §4: as byPairCode, under any plugin (a cloud pair push names no install). */
  byPairCodeAny(codeHash: string): ChannelBindingRow | undefined;
  /** Q159 §5: the binding (any state) holding this binding_ref. */
  byBindingRef(bindingRef: string): ChannelBindingRow | undefined;
  /** Q159 §5: the live cloud pair codes (pairing, unexpired at `at`) and the cloud bindings that are on. */
  cloudLive(at: number): { codes: number; on: number };
  /** Spends the code and turns the row on; `group_bound` when the group is already bound under the channel. */
  pair(bindingId: string, tenant: string, group: string, groupLabel?: string,
    /** #2035 §15.1: a `room` binding's new room, and its default agent (the first ticked one). */
    room?: { readonly conversationId: string; readonly agentId?: string },
    /** #2038 §6.2 [automapal-orcie-be]: the install's reach, copied onto the row. */
    reach?: ChannelReach): "ok" | "group_bound";
  /** §4.3: the binding for (channel, tenant, group): a pairing/on/broken one first, else the newest revoked one. */
  find(pluginId: string, channelId: string, tenant: string, group: string): ChannelBindingRow | undefined;
  update(bindingId: string, patch: ChannelBindingPatch): void;
  setHookKey(bindingId: string, keyHash: string | undefined): void;
  byHookKey(pluginId: string, keyHash: string): ChannelBindingRow | undefined;
  /** §9: state revoked, and the binding's secrets, events, routes, senders, hook key and code deleted. False if already revoked. */
  revoke(bindingId: string, by: string, at: number): boolean;
  /** Plugin remove: every row of the plugin. */
  drop(pluginId: string): void;
  /** Sealed per-binding secret values (§2). */
  setSecret(bindingId: string, slot: string, sealed: string | undefined): void;
  secret(bindingId: string, slot: string): string | undefined;
  secretSlots(bindingId: string): string[];
  rules(bindingId: string): ChannelSenderRule[];
  rule(bindingId: string, senderHash: string): ChannelSenderRule | undefined;
  /** Sets (or replaces) the sender's rule. */
  setRule(bindingId: string, rule: ChannelSenderRule): void;
  dropRule(bindingId: string, ruleId: string): ChannelSenderRule | undefined;
  /** §3.2 bad codes, per install. */
  pairFails(pluginId: string, since: number): number[];
  addPairFail(pluginId: string, at: number): void;
  /**
   * §5: in one transaction, a live event or message key answers `dup` (or `pending` while its first delivery is posting); at
   * `cap` rows for the install, `full`; else both keys are written with no seq yet.
   */
  reserve(pluginId: string, bindingId: string, keys: ChannelKeys, now: number, cap: number): ChannelReserve;
  /** The post went in: the reservation gets its seq and thread. */
  settle(bindingId: string, keys: ChannelKeys, seq: number, threadSeq: number): void;
  /** The post failed: the reservation goes, so a retry can post. */
  unreserve(bindingId: string, keys: ChannelKeys): void;
  /** §6.2: the thread of the line that came from this vendor message (by its key hash), if younger than `since`. */
  messageThread(bindingId: string, messageHash: string, since: number): number | undefined;
  addRoute(bindingId: string, threadSeq: number, group: string, rootMessage: string, lastMessage: string): void;
  /** #1662 §7 [automapal-orcie-be]: a routed thread's group and latest vendor message, for channel.reply. */
  route(bindingId: string, threadSeq: number): { group: string; lastMessage: string } | undefined;
  /** §5: keys past their age go (events 24 h, messages 30 d). */
  sweep(now: number): void;
}

/** D91: what the clear rule reads from the messages table. "Local owner" is senderRole owner with no senderOrg. */
export interface ReviewSource {
  /** Seq of the latest local-owner message (0 if none). */
  lastOwnerSeq(conversationId: string): number;
  /** Local-owner messages, newest first, at most `limit`. */
  ownerPostsDesc(conversationId: string, limit: number): Array<{ seq: number; text: string }>;
  /** A tainted line after `seq` that is not a peer line (a member's, or an agent's with no `taint_orgs`). */
  /** `webOnly` (a trusted room, Trust 2026-12-09): only agent lines tainted by the web count, not the members'. */
  memberLineAfter(conversationId: string, seq: number, among?: readonly number[], webOnly?: boolean): boolean;
  /** #1601 §3.3 [automapal-orcie-be-2]: a plugin's post after `seq`. Its taint is never "local": a turn it reached posts unlocal. */
  pluginLineAfter?(conversationId: string, seq: number, among?: readonly number[]): boolean;
  /** Distinct peer keys of tainted peer lines after `seq`: a `senderPeer` or `taint_orgs` id, or `label:<senderOrg>` for a line stored before peer ids. */
  peerKeysAfter(conversationId: string, seq: number, among?: readonly number[]): string[];
}

/** #183: which sentence a platform notice is (contract NOTICE_REASONS), with the words it is built from. Every notice has one. */
export type NoticeReasonOf = readonly [NoticeReason, NoticeParams?];
/** The message fields for a notice's reason (spread into a system message). */
export const reasonFields = (r: NoticeReasonOf): { noticeReason: NoticeReason; noticeParams?: NoticeParams } => ({ noticeReason: r[0], ...(r[1] ? { noticeParams: r[1] } : {}) });
