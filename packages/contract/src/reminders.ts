// Reminders and promises (spec 03 sections 3-4, web-ui-parity U7), and the owner's audit log (U11).
// Agents set them with their tools; the owner sees them per agent and in Needs you, and can cancel a reminder.
// All times are UTC ISO 8601 strings; the web shows them in the owner's timezone.

/** A reminder an agent set for itself. When due, a system line goes into the agent's DM and the agent is woken with the note. */
export interface ReminderView {
  readonly id: string;
  readonly agentId: string;
  /** What the agent wrote; plain text, 1 to REMINDER_LIMITS.note characters. */
  readonly note: string;
  readonly dueAt: string;
  readonly createdAt: string;
  /** "pending" until it fires or is cancelled. */
  readonly state: "pending" | "fired" | "cancelled";
  /** Set when fired or cancelled. */
  readonly endedAt?: string;
}

/** A commitment an agent made (spec 03.3). Open promises are in the agent's memory block until done or cancelled. */
export interface PromiseView {
  readonly id: string;
  readonly agentId: string;
  /** 1 to PROMISE_LIMITS.text characters. */
  readonly text: string;
  /** Absent when the agent gave no due date. */
  readonly dueAt?: string;
  readonly createdAt: string;
  readonly state: "open" | "done" | "cancelled";
  readonly endedAt?: string;
  /** True when open and dueAt is at or before the server's now (for Needs you). */
  readonly overdue: boolean;
}

/**
 * GET /api/reminders, owner only. Query: `agentId` (optional, one agent), `state` ("pending" default, or "all").
 * Pending ones sorted by dueAt, soonest first; with "all", newest first, at most 500.
 */
export interface ReminderListBody { readonly reminders: readonly ReminderView[] }

// DELETE /api/reminders/:id, owner only, CSRF: cancels a pending reminder. 204; 404 for an unknown one or one no longer pending.
// Audited as reminder.cancelled.

/**
 * GET /api/promises, owner only. Query: `agentId` (optional), `state` ("open" default, or "all").
 * Open ones sorted by dueAt (those without a due date last); with "all", newest first, at most 500.
 */
export interface PromiseListBody { readonly promises: readonly PromiseView[] }

export const REMINDER_LIMITS = {
  note: 500,
  /** Pending reminders per agent; a new one beyond this is refused. */
  pendingPerAgent: 50,
  /** How far ahead a reminder may be set: 1 minute to 14 days. */
  minAheadMs: 60_000,
  maxAheadMs: 14 * 24 * 3600_000,
} as const;

export const PROMISE_LIMITS = { text: 500, openPerAgent: 100 } as const;

// Agent tools (spec 03.3-03.4), refused during a tainted turn and audited when refused:
//   remind_me {in?: "20m" | "2h" | "1d", at?: ISO UTC, note}   exactly one of in/at; returns the ReminderView
//   list_reminders {}                                          the caller's pending reminders
//   cancel_reminder {id}                                       only the caller's own
//   promise_add {text, due?: ISO UTC}                          returns the PromiseView
//   promise_list {all?: boolean}
//   promise_done {id} / promise_cancel {id}                    only the caller's own

/** One audit log line (spec 04). `detail` is a plain reason, never a secret or message text. */
export interface AuditEntry {
  /** Increasing; use as `before` to page back. */
  readonly id: number;
  readonly at: string;
  /** Short dotted name, for example "tool.refused" or "agent.laid_off". */
  readonly kind: string;
  readonly agentId?: string;
  readonly conversationId?: string;
  readonly detail: string;
}

/**
 * GET /api/audit, owner only (U11). Query: `limit` 1 to 500 (default 100), `before` (an entry id, for the next page),
 * `kind` (optional exact kind or prefix ending in ".", for example "vault."). Newest first.
 */
export interface AuditListBody { readonly entries: readonly AuditEntry[] }

/**
 * One line of the activity feed (U11): a tool call an agent made, with the same summary as the live `activity` event (web-ui
 * design §6 and §8.3). The summary is built server-side from the tool name and an allow-listed argument; it never holds tool
 * output, message text, notes or vault values. `ok` and `endedAt` are absent while the call runs, or if the turn was cut off.
 */
export interface ActivityEntry {
  /** Increasing; use as `before` to page back. */
  readonly id: number;
  readonly agentId: string;
  readonly conversationId: string;
  readonly tool: string;
  readonly summary: string;
  readonly startedAt: string;
  readonly endedAt?: string;
  readonly ok?: boolean;
  /** Why a failed call failed, when known: a code, never the tool's own output. */
  readonly reason?: import("./events.js").ActivityEndReason;
  /** D150: a non-zero exit status the tool itself reported in its result (a shell command that failed), never its output. */
  readonly exitCode?: number;
  /** D150: the signal that ended a tool call ("SIGKILL", ...), from the tool's own result marker. */
  readonly signal?: string;
  /** D150: the first line of a failed call's own result text (redacted, at most 200 characters); absent for a refusal and for
   *  a call that reported an exit code or signal instead (the row shows those). */
  readonly errorSummary?: string;
  /** The `seq` of the reply the call's turn posted in `conversationId`; absent if the turn posted nothing (yet). */
  readonly replySeq?: number;
  /** D77: true when GET /api/activity/:id/detail has something for this call (worked out when read; false once pruned, and for
   *  provider-run calls that send no detail). */
  readonly hasDetail?: boolean;
  /** D77: true for the call that tainted its turn and every later call of that turn (and every call of a turn tainted from the start). */
  readonly tainted?: boolean;
}

/**
 * GET /api/activity, owner only (U11). Query: `limit` 1 to 500 (default 100), `before` (an entry id, for the next page),
 * `agentId`, `conversationId` and `replySeq` (optional filters; `replySeq` needs `conversationId`, and gives the calls behind one
 * reply). Newest first. The feed keeps 30 days and at most 20,000 lines.
 */
export interface ActivityListBody { readonly entries: readonly ActivityEntry[] }
export const ACTIVITY_RETENTION_DAYS = 30;

/**
 * GET /api/activity/:id/detail, owner only (D77). `:id` is a feed entry's `id` or a live `activity` item's id. One tool call's input
 * and output, fetched on demand and never sent on the stream. Both are redacted before they are stored (vault values and known
 * token patterns), cut at ACTIVITY_DETAIL_MAX_BYTES of UTF-8 each, and kept as long as the feed (30 days). Plain text: the page
 * shows it as text only, never markdown, links or HTML. Vault tools (VAULT_DETAIL_WITHHELD) store no output, only its size:
 * `withheld` is true and `output` is ACTIVITY_DETAIL_WITHHELD. A tool the provider runs itself (files, shell, browser) records no
 * detail, unless its runner sends its input and result text with the call (D150: the DeepSeek Harness runner does for its own
 * tools; the server redacts and scrubs them like a platform call's). Such a call, an expired or unknown id, and anyone but the
 * owner all get the same 404 {error: "not_found"}.
 * Taint is not repeated here: the page reads `tainted` from the call's ActivityEntry or live ActivityItem.
 */
export interface ActivityDetailBody {
  readonly id: number;
  readonly agentId: string;
  readonly conversationId: string;
  readonly tool: string;
  readonly startedAt: string;
  readonly endedAt?: string;
  readonly ok?: boolean;
  /** The call's arguments as JSON text, redacted; null when not recorded. */
  readonly input: string | null;
  readonly inputBytes: number;
  readonly inputTruncated: boolean;
  /** What the tool returned (or the refusal or error text), redacted; null while running or when not recorded. */
  readonly output: string | null;
  readonly outputBytes: number;
  readonly outputTruncated: boolean;
  readonly withheld: boolean;
}
export const ACTIVITY_DETAIL_MAX_BYTES = 16 * 1024;
export const ACTIVITY_DETAIL_WITHHELD = "[withheld: vault output is never stored]";
/** D77: platform tools (names without the mcp__orcie__ prefix) whose output is never stored, only its byte count. Every vault tool. */
export const VAULT_DETAIL_WITHHELD: readonly string[] = ["vault_list", "vault_get", "vault_fill", "vault_request"];
export const ACTIVITY_MAX_ROWS = 20_000;
