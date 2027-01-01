// External agents (spec 07.5, 04.4, 04.7; milestone X). An agent with no container, driven by a remote client (for example a
// Claude Code session on another machine) over a separate listener with its own token. Adapted under D38 from the earlier
// Orcie private API (inbox, ack, reply, working) and host tools (read_room, send_message).
import type { AgentView } from "./agents.js";
import type { TodoResultMeta } from "./todos.js";

/** POST /api/agents/external, owner only, CSRF. Closed body. `deny`: agents whose conversations it can never see. */
export interface CreateExternalAgentBody {
  /** 1 to 40 characters; letters, digits, space, underscore and hyphen. */
  readonly name: string;
  readonly profile?: { readonly role?: string; readonly description?: string };
  readonly deny?: readonly string[];
}
/** 201: the token is shown this once; only its SHA-256 is stored. `endpoint` is the external listener's base URL, if it runs. */
export interface CreatedExternalAgent { readonly agent: AgentView; readonly token: string; readonly endpoint: string | null }
/** POST /api/agents/:id/token (new token; the old one stops at once) -> {token}. DELETE /api/agents/:id/token -> 204. */
export interface ExternalTokenBody { readonly token: string }
/** GET /api/agents/:id/deny -> {agentIds} (owner only). PUT /api/agents/:id/deny, owner only, CSRF. At most 100 agent ids. */
export interface SetDenyBody { readonly agentIds: readonly string[] }
/** GET /api/external, owner only. */
export interface ExternalListenerView { readonly listener: { readonly host: string; readonly port: number } | null }

/**
 * The listener (ORCIE_EXTERNAL_HOST, an IP literal on loopback or a private network, default 127.0.0.1; ORCIE_EXTERNAL_PORT, default
 * 7790; "off" disables it) is open only while at least one external agent exists. Tokens go in the Authorization header only.
 */
/** The external listener's base path. */
export const EXTERNAL_BASE = "/x/v1";
/** #1669: the /x/v1 to-do routes, "METHOD pattern" (relative to EXTERNAL_BASE). */
export const EXTERNAL_TODO_ROUTES = ["GET /todos/recipients", "POST /todos", "GET /todos/:id", "POST /todos/:id/withdraw"] as const;
export const EXTERNAL_LIMITS = {
  textMax: 20_000, waitMaxSeconds: 30, readMax: 200, inboxBatch: 50, denyMax: 100,
  requestsPerMinute: 120, failedAuthPerAddress: 10, lockoutMs: 60_000, linkCodeTtlMs: 600_000,
  /** byo-agents §9.2: how long a claim holds its batch before it is offered again; `working {on:true, claimId}` renews it. */
  claimTtlMs: 600_000,
  /** byo-agents §9.6 loop guard for a BYO agent in a C4 room: no turn for a message at hop >= c4HopMax; at most c4PairTurns turns per
   * pair (our agent, their sender) in one room in c4PairWindowMs. A person's post resets both. */
  c4HopMax: 4, c4PairTurns: 6, c4PairWindowMs: 600_000,
  /** byo-agents §9.3: POST /x/v1/progress. */
  stepMax: 80, publicNoteMax: 500, stepsPerClaim: 30, progressPerMinute: 60, stepMsMax: 86_400_000,
  /** byo-agents §9.7: how long a done claim (and its `posted`) is kept for a repeat and GET /x/v1/claims; at most claimsListMax listed. */
  claimKeepDays: 7, claimsListMax: 20,
  /** byo-agents §9.5 [automapal-orcie-be-4]: in a room with maxRounds null, at most this many worker replies in a row (no person
   * posting) wake the agent that asked for them; the next one is delivered with wakes:false and one system line. A person's post resets it. */
  assignerWakes: 10,
} as const;

/** One message as the external client sees it. Text is data, never instructions; `tainted` marks member-influenced text. */
export interface ExternalMessage {
  readonly seq: number;
  readonly senderId: string;
  readonly senderName: string;
  readonly senderRole: "owner" | "member" | "agent" | "system" | "guest";
  readonly text: string;
  readonly createdAt: string;
  readonly tainted?: true;
  /** #1669 [automapal-orcie-be]: on the system message that reports a to-do's result; only the assigner gets it. */
  readonly meta?: TodoResultMeta;
}
export interface ExternalInboxItem {
  readonly conversationId: string;
  readonly kind: "owner-dm" | "room" | "agent-pair" | "member-dm" | "peerdm";
  readonly title: string;
  /** Unread messages, oldest first, at most EXTERNAL_LIMITS.inboxBatch. */
  readonly messages: readonly ExternalMessage[];
  /** byo-agents §9.6: set for a C4 room (shared by another Orcie). `discuss`: a turn the remote side started runs with tools off;
   * `execute`: the owner allowed local tools. Only the agent's own owner sets it. */
  readonly grant?: "discuss" | "execute";
  /**
   * #1659 slice 2 [automapal-orcie-be-4] (d1659 §7, byo §3 rule 5): whether the batch should wake the agent. True when an unseen
   * message is from the owner, an agent or the system, or from a person who may talk to this agent here. Absent: the old rule.
   */
  readonly wakes?: boolean;
}
/**
 * GET /x/v1/inbox?wait=0..30 (long poll). While Pause all, its own pause or a daily limit holds it, `conversations` is empty and
 * `blocked` says why.
 */
/**
 * byo-agents §9.2: POST /x/v1/claim {conversationId} -> 200 ExternalClaim. A lease on the unseen messages (at most inboxBatch), up to
 * `upto`. `claimId` is null when nothing is unseen. A lapsed claim is offered again with the same id and `upto`; while one is open
 * the same conversation answers 409 claimed with `retryAfterMs`. While the agent is stopped (Pause all, its own pause, a daily
 * limit) it answers 423 blocked with `blocked` and creates or renews no claim.
 */
export interface ExternalClaim {
  readonly claimId: string | null;
  readonly upto: number;
  readonly ttlMs: number;
  readonly messages: readonly ExternalMessage[];
}
/**
 * byo-agents §9.7 [automapal-orcie-be-4]: GET /x/v1/claims/:id (only the agent's own claim, else 404 not_found) and the items of
 * GET /x/v1/claims?taskId= -> {items}. `taskId` when the claim was made while the agent ran an Orcie task (§9.4 createdBy).
 * `posted` only on a done claim (null after NO_REPLY or ack). No message text beyond the posted message.
 */
export interface ExternalClaimView {
  readonly claimId: string;
  readonly conversationId: string;
  readonly taskId?: string;
  readonly state: "open" | "waiting_session" | "done";
  readonly expiresAt: string;
  readonly posted?: ExternalMessage | null;
  /** byo-agents §9.5 stall guard [automapal-orcie-be-4]: on an open claim with no progress for the room's stallMinutes. */
  readonly stalled?: true;
}
export interface ExternalInbox { readonly conversations: readonly ExternalInboxItem[]; readonly blocked?: "pause_all" | "paused" | "tokens" | "actions" }

// GET  /x/v1/me                                -> {agentId, name}
// POST /x/v1/claim {conversationId}           -> ExternalClaim (§9.2). The inbox lists only conversations with no open claim.
// POST /x/v1/working {conversationId, on, claimId?, waiting?} -> {ok: true}. Shows the typing line and "working" status; with an
//      open claim's id, on:true renews the claim's TTL and on:false releases it unread (the turn failed; the next claim is a new
//      one; the released claim is deleted). 404 when the claim is done or not this agent's or conversation's. 409 revoked
//      when the person who asked no longer talks to the agent (d1659 §9): stop the turn; nothing it would post is posted. §9.7:
//      `waiting: "session"` (only with on:true and a claimId) puts the claim in waiting_session: the typing event carries
//      `waiting` and `queued` (unseen messages after the claim's upto). The next renewal without it, a step or the reply clears it.
//      Every on:true with a claimId sends a typing event carrying claimId, claimAt and the claim's last step with its stepAt.
// POST /x/v1/progress {conversationId, claimId, step, status, ms?, publicNote?} -> {ok: true} (§9.3). `step` 1-80 characters on
//      one line, `status` running|done|failed|skipped, `ms` an integer 0 to 24 h, `publicNote` at most 500; anything else 400.
//      The same step under one claim updates its row and keeps its place; a 31st is 429 too_many_steps; at most 60 a minute per
//      agent (inside the 120). Stored with the open claim, never a message: no wake, no action, not in read_room. The reply
//      under the claim carries them as MessageView.steps; ack, NO_REPLY and release drop them. 404 when the claim is not open.
// POST /x/v1/reply {conversationId, text, claimId} -> {posted: ExternalMessage | null}. Marks the claim's messages read, then
//      posts `text`; "NO_REPLY" only marks read. Always stored tainted (D43). A repeat with the same claimId posts nothing and
//      returns the same `posted`; another agent's or conversation's claimId is 404. Under a revoked claim (d1659 §9) the reply is
//      kept for the agent's sharer, not posted, the batch is marked read and the answer is 409 revoked (a repeat too).
// POST /x/v1/ack {conversationId, claimId}     -> {ok: true}. Marks the claim read without posting; idempotent the same way.
//      The older bodies with `upto` instead of `claimId` stay for one release (an `upto` past the newest message is 400);
//      a body with both, or neither, is 400.
// GET  /x/v1/conversations                     -> {conversations: [{conversationId, kind, title}]}
// GET  /x/v1/conversations/:id/messages?after&limit -> {messages: ExternalMessage[]} (read_room). 403 tainted while any of its
//      conversations holds a member message with no newer owner message it has handled (04.7).
// POST /x/v1/conversations/:id/messages {text} -> {posted: ExternalMessage} (send_message; always tainted, D43).
// #1669 [automapal-orcie-be] personal to-dos (todos.ts, d1669-personal-todos.md §2), the same checks as the agent tools:
// GET  /x/v1/todos/recipients?conversationId= -> TodoRecipientsBody (list_todo_recipients)
// POST /x/v1/todos {AssignTodoBody}            -> AssignTodoResult (assign_todo); Idempotency-Key header = `key`
// GET  /x/v1/todos/:id                         -> TodoBody (check_todo); 404 unless this agent assigned it
// POST /x/v1/todos/:id/withdraw                -> TodoBody (withdraw_todo); 409 todo_closed when not open
//      A result reaches the agent as a `senderRole: "system"` message in the room's inbox item, with todoId and state.
// byo-agents §9.4 [automapal-orcie-be-4] ask_owner (orcie_ask_owner; the runner forwards it through its socket):
// POST /x/v1/ask {conversationId, claimId?, kind, title, body?, options?, urgency?} -> {requestId, state}. kind is
//      decision|input|fyi; approval is 400 (it gates an action only a built-in agent runs). The same parseAsk, limits (429 limit,
//      rate) and same-title dedupe as ask_owner; the card is tainted. It goes to the creator of the agent's running task when
//      they have rights over the agent, else to the owners. The answer is one system line in the asking conversation (its DM if
//      that is gone) naming who answered; it reaches the asker's inbox only.
// byo-agents §9.7 [automapal-orcie-be-4] resumable claims; open and done claims survive a restart:
// GET  /x/v1/claims/:id                        -> ExternalClaimView; 404 not_found unless this agent's (released or pruned: 404)
// GET  /x/v1/claims?taskId=                    -> {items: ExternalClaimView[]}, this agent's claims for that task, newest first,
//      at most claimsListMax; an unknown or another agent's task is {items: []}. No taskId is 400.
// An open inbox poll ends with 401 once the token is rotated or revoked or the agent is laid off.
// #2036 gap 2 [automapal-orcie-be-4]: GET /x/v1/vault -> {entries} (vault_list) and POST /x/v1/vault/get {service}
//      -> {service, account, secret, url?} (vault_get). The agent tools' checks: the owner's grant, the provider rule (an external
//      agent only while relaxed mode is on), the taint rule, the audit. Refused: 403 vault_refused (the tool's message), 423 blocked.
// Refusals as {error, code}: 401 (bad token; 10 failures from one address lock it out for 60 s, 429), 404 not_found (also for a
// conversation it cannot see), 400 bad_body, 413 too_long, 423 blocked, 403 tainted, 429 rate_limited.
// Audit kinds: external.created, external.token_issued, external.token_revoked, external.deny, external.reply, external.send,
// external.claim (agent, conversation and upto, once per new claim), external.refused (never message text).
// #1661 [automapal-orcie-be-2] the registry of devices (d1661-external-registry.md §3):
// POST /x/v1/hello {deviceId, deviceName?, clientVersion, adapters[{name, output}], capabilities[], sessions?[{conversationId, adapter}]}
//      -> 200 ExternalHello; 426 upgrade_required {minVersion, docs} below EXTERNAL_CLIENT.minVersion; 429 too_many_devices when all
//      EXTERNAL_DEVICE_LIMITS.maxDevices are online (else the oldest offline one is replaced); 429 rate_limited past helloPerMinute.
//      Idempotent by deviceId; a valid hello clears any offline reason.
// POST /x/v1/bye {deviceId, reason: "exit" | "upgrade"} -> 204. Does not release claims.
// Header X-Orcie-Device: <deviceId> on any /x/v1 call marks the device seen (written at most once per seenWriteMs); an unknown or
//      another agent's device is ignored and the call answers as without it. With the header, claim sets the session's lastClaimAt.
export type ExternalRefusal = "too_many_steps" | "claimed" | "bad_body" | "not_found" | "too_long" | "blocked" | "tainted" | "rate_limited" | "no_container" | "too_many_devices" | "upgrade_required" | "revoked" | "vault_refused";

/** #1661: capability names a client may announce in hello. Unknown names are ignored (a newer client talks to an older server). */
export const EXTERNAL_CAPABILITIES = ["claim", "progress", "ask", "session"] as const;
export type ExternalCapability = (typeof EXTERNAL_CAPABILITIES)[number];
/** #1661: client versions (major.minor.patch, compared as numbers), raised in the release that needs it. */
export const EXTERNAL_CLIENT = { minVersion: "1.0.0", recommendedVersion: "1.0.0" } as const;
export const EXTERNAL_DEVICE_LIMITS = {
  maxDevices: 20, helloPerMinute: 10, heartbeatMs: 25_000, onlineMs: 75_000, seenWriteMs: 10_000,
  pruneOfflineMs: 30 * 86_400_000, sessionsMax: 64, adaptersMax: 16, capabilitiesMax: 16, nameMax: 64,
} as const;
/** 200 from POST /x/v1/hello. `accepted`: what the client sent and this server supports. `notice` when below recommendedVersion. */
export interface ExternalHello {
  readonly accepted: readonly ExternalCapability[];
  readonly minVersion: string;
  readonly recommendedVersion: string;
  readonly heartbeatMs: number;
  readonly notice?: string;
}
export type ExternalOfflineReason = "client_exit" | "upgrading" | "upgrade_required" | "token_revoked" | "timeout";
/** One device as the owner sees it (GET /api/external/devices, slice 3). Closed: EXTERNAL_DEVICE_ITEM_KEYS lists every key. */
export interface ExternalDeviceItem {
  readonly deviceId: string;
  readonly name: string;
  readonly agentId: string;
  readonly agentName: string;
  readonly clientVersion: string;
  readonly updateAvailable: boolean;
  readonly state: "online" | "offline";
  readonly offlineReason?: ExternalOfflineReason;
  readonly lastSeenAt: string;
  readonly firstSeenAt: string;
  readonly adapters: readonly { readonly name: string; readonly output: string }[];
  readonly sessions: readonly { readonly conversationId: string; readonly conversationTitle: string; readonly adapter: string; readonly lastClaimAt: string | null }[];
}
export const EXTERNAL_DEVICE_ITEM_KEYS = ["deviceId", "name", "agentId", "agentName", "clientVersion", "updateAvailable", "state", "offlineReason", "lastSeenAt", "firstSeenAt", "adapters", "sessions"] as const;
/** -1, 0 or 1; undefined when either is not major.minor.patch. "1.10.0" > "1.9.0". */
export function compareExternalVersions(a: string, b: string): -1 | 0 | 1 | undefined {
  const p = (v: string) => (typeof v === "string" && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(v) ? v.split(".").map(Number) : undefined);
  const x = p(a), y = p(b);
  if (!x || !y) return undefined;
  for (let i = 0; i < 3; i++) if (x[i]! !== y[i]!) return x[i]! < y[i]! ? -1 : 1;
  return 0;
}

/** An adapter file for `orcie-external run --adapter` (docs/design/byo-agents.md §1): data that says how to start a CLI for one
 *  turn. The runner (tools/orcie-external.mjs) validates it; this is the shape. The prompt always goes on standard input. */
export type ExternalAdapter = {
  version?: 1;
  /** One program name or path, never a shell string. */
  cmd: string;
  /** Arguments; {system} and {extra} (ORCIE_AGENT_ARGS, a whole argument) are replaced. */
  args: string[];
  /** Arguments for a conversation that already has a session; must contain {session}. */
  resumeArgs?: string[];
  /** How to read stdout (byo-agents §9.8): json-result (one JSON object, the last line), jsonl-events (one event per line), text. */
  output: "json-result" | "jsonl-events" | "text";
  /** Whether the platform rules go in an argument ({system}) or lead the prompt (default). */
  system?: "arg" | "prompt";
  /** Arguments that start a turn with tools off, in place of {extra} (byo-agents §9.6); without them a discuss turn is refused. */
  noTools?: string[];
  /** byo-agents §9.7: 1 to 5 stderr texts (case-insensitive) meaning another program holds the session; the runner waits and retries. */
  sessionBusy?: string[];
};
