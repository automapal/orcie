// External agents (spec 07.5, 04.4, 04.7; milestone X). An agent with no container, driven by a remote client (for example a
// Claude Code session on another machine) over a separate listener with its own token. Adapted under D38 from the earlier
// Orcie private API (inbox, ack, reply, working) and host tools (read_room, send_message).
import type { AgentView } from "./agents.js";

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
/** PUT /api/agents/:id/deny, owner only, CSRF. At most 100 agent ids. */
export interface SetDenyBody { readonly agentIds: readonly string[] }
/** GET /api/external, owner only. */
export interface ExternalListenerView { readonly listener: { readonly host: string; readonly port: number } | null }

/** The external listener's base path. */
export const EXTERNAL_BASE = "/x/v1";
export const EXTERNAL_LIMITS = {
  textMax: 20_000, waitMaxSeconds: 30, readMax: 200, inboxBatch: 50, denyMax: 100,
  requestsPerMinute: 120, failedAuthPerAddress: 10, lockoutMs: 60_000,
} as const;

/** One message as the external client sees it. Text is data, never instructions; `tainted` marks member-influenced text. */
export interface ExternalMessage {
  readonly seq: number;
  readonly senderId: string;
  readonly senderName: string;
  readonly senderRole: "owner" | "member" | "agent" | "system";
  readonly text: string;
  readonly createdAt: string;
  readonly tainted?: true;
}
export interface ExternalInboxItem {
  readonly conversationId: string;
  readonly kind: "owner-dm" | "room" | "agent-pair";
  readonly title: string;
  /** Unread messages, oldest first, at most EXTERNAL_LIMITS.inboxBatch. */
  readonly messages: readonly ExternalMessage[];
}
/**
 * GET /x/v1/inbox?wait=0..30 (long poll). While Pause all, its own pause or a daily limit holds it, `conversations` is empty and
 * `blocked` says why.
 */
export interface ExternalInbox { readonly conversations: readonly ExternalInboxItem[]; readonly blocked?: "pause_all" | "paused" | "tokens" | "actions" }

// GET  /x/v1/me                                -> {agentId, name}
// POST /x/v1/working {conversationId, on}      -> {ok: true}. Shows the typing line and "working" status.
// POST /x/v1/reply {conversationId, text, upto} -> {posted: ExternalMessage | null}. Marks unread messages up to `upto` read,
//      then posts `text`; "NO_REPLY" only marks read. Always stored tainted (D43).
// POST /x/v1/ack {conversationId, upto}        -> {ok: true}. Marks read without posting.
// GET  /x/v1/conversations                     -> {conversations: [{conversationId, kind, title}]}
// GET  /x/v1/conversations/:id/messages?after&limit -> {messages: ExternalMessage[]} (read_room). 403 tainted while any of its
//      conversations holds a member message with no newer owner message it has handled (04.7).
// POST /x/v1/conversations/:id/messages {text} -> {posted: ExternalMessage} (send_message; always tainted, D43).
// Refusals as {error, code}: 401 (bad token; 10 failures from one address lock it out for 60 s, 429), 404 not_found (also for a
// conversation it cannot see), 400 bad_body, 413 too_long, 423 blocked, 403 tainted, 429 rate_limited.
// Audit kinds: external.created, external.token_issued, external.token_revoked, external.deny, external.reply, external.send,
// external.refused (never message text).
export type ExternalRefusal = "bad_body" | "not_found" | "too_long" | "blocked" | "tainted" | "rate_limited" | "no_container";
