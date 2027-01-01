// Requests for input and approvals, "Needs you" (spec 05, U6). Contract only: the routes answer 501 until the server lands.
//
// Agent tools (refused never for taint, spec 05.2: a request made in a tainted turn is stored with tainted: true):
//   ask_owner {kind, title, body?, options?, urgency?, action?, conversationId?}  -> RequestView
//     decision: 2 to 6 unique options, each at most 40 characters. input: options optional. approval: `action` required, options
//     not allowed (they are always approve/deny). fyi: no options, no action. Unknown keys: refused. Asking the same title again
//     while that request is open returns the open one, if it is the same kind with the same action and options (else refused); a
//     repeat from a tainted turn marks the open one tainted (never the reverse). Limits: 10 open per agent, 20 asks per hour.
//   check_request {id}           -> RequestView, the agent's own requests only
//   use_approval {id, action}    -> {used: true}; own approved request, unused, unexpired, and `action` byte-equal to the one
//     approved. Single use; any other case is refused with a reason.
//   vault_request {site, reason}  -> RequestView (D122), kind "password": the agent needs a login it hasn't been granted. `site` is
//     an https address; the server keeps only its origin (scheme, host, port) as `site`, and writes the title itself ("Add a
//     password for <host> for <agent>"); `reason` (1 to 300 characters of plain text) is the body. No secret ever goes through the
//     agent or the request: it is never answered with text or an option (POST .../answer is 400 bad_answer). It is answered by
//     the server when the owner saves a login for that site, or grants one, to that agent (Passwords); then the agent is told
//     "[Answer to request #N: a login for <host> is in your vault]". Same limits as ask_owner; the same site asked again while
//     open returns the open one.
// An agent can never answer, snooze, dismiss or approve a request. A chat message never answers one.

export const REQUEST_KINDS = ["decision", "approval", "input", "fyi", "password"] as const;
/** The kinds ask_owner may ask; "password" is vault_request's alone. */
export const ASK_KINDS = ["decision", "approval", "input", "fyi"] as const;
/** D122 vault_request: the longest reason. */
export const VAULT_REQUEST_REASON_MAX = 300;
export type RequestKind = (typeof REQUEST_KINDS)[number];
export const REQUEST_STATES = ["open", "snoozed", "answered", "dismissed", "expired", "fyi"] as const;
export type RequestState = (typeof REQUEST_STATES)[number];
export const REQUEST_URGENCIES = ["low", "normal", "high"] as const;
export type RequestUrgency = (typeof REQUEST_URGENCIES)[number];

export const REQUEST_LIMITS = {
  titleMax: 120, bodyMax: 4000, optionsMin: 2, optionsMax: 6, optionMax: 40, actionMax: 500, answerTextMax: 2000,
  openPerAgent: 10, asksPerHour: 20, snoozeMinMinutes: 5, snoozeMaxMinutes: 7 * 24 * 60, approvalHours: 24, historyMax: 200,
} as const;

/**
 * #633: a big-download approval's facts. `name` is the file name the web page chose (control characters replaced, at most 48
 * characters, cut with "…"), `bytes` its size when known, `host` the address's host, `capMb` the per-file cap it went over and
 * `limitMb` how big it may be once allowed. Name and host come from the web page: show them as plain text only. The address
 * is the approval's `action` ("download <url>"). The title and body still say the same in English, for older pages.
 */
export interface RequestDownload { readonly name: string; readonly bytes?: number; readonly host: string; readonly capMb: number; readonly limitMb: number }

/**
 * #1604 [automapal-orcie-be] (docs/design/agent-skills-mcp.md §10.2 slice 2): the facts of a connector write-tool call the server
 * asks the owner about. `args` is the call's canonical JSON arguments, cut at 4 KB (`argsTruncated` then); `argsHash` the sha256 of their canonical JSON, which
 * the approval's `action` ("mcp <server>.<tool> <argsHash>") is bound to. `triggeredBy` names the people behind the turn. Written by
 * the server alone; all text is the tool's or the agent's, so show it as plain text only.
 */
export interface RequestMcp {
  readonly server: string; readonly tool: string; readonly label: "write"; readonly args: string; readonly argsTruncated?: true;
  readonly argsHash: string; readonly tainted?: true; readonly triggeredBy?: readonly string[];
}

/** The owner's answer: one option by its position, or free text (input and decision only). */
export type RequestAnswer = { readonly option: number } | { readonly text: string };

/**
 * One request as the owner sees it. All text is the agent's: show it as plain text only. `tainted` means it was asked while the
 * agent was handling a member's message or a web page; show "made while handling a member's message", and for an approval a
 * warning next to Approve.
 */
export interface RequestView {
  /** Increasing. Shown as #id. */
  readonly id: number;
  readonly agentId: string;
  /** Where the answer is delivered; the agent's owner DM when the agent named none. */
  readonly conversationId: string;
  readonly kind: RequestKind;
  readonly state: RequestState;
  readonly urgency: RequestUrgency;
  readonly title: string;
  readonly body?: string;
  /** decision and input: the agent's labels; approval: always ["approve", "deny"]. */
  readonly options?: readonly string[];
  /** approval only: the exact action text the grant is bound to. */
  readonly action?: string;
  /** password only (D122): the sign-in site's origin, for example "https://github.com". Passwords opens prefilled with it and the agent. */
  readonly site?: string;
  /**
   * Server-made notices only (agent "platform"): what the notice is about, for example `{ kind: "room_invite" | "room_apply" |
   * "room_org_added", roomId, ... }` (c4-rooms.md), or `{ kind: "provider_signed_out", agentId, providerId, accountId }` for an
   * agent whose account is signed out (#474 5b, [automapal-orcie-be-3]; providers.ts). An agent can't set it.
   */
  readonly detail?: Readonly<Record<string, unknown>>;
  /** approval only, written by the server alone on its big-download ask (#633): the facts, so the page can say the ask in the owner's language. */
  readonly download?: RequestDownload;
  /** approval only, written by the server alone when an agent calls a connector write tool that needs the owner (#1604). */
  readonly mcp?: RequestMcp;
  readonly tainted?: true;
  readonly createdAt: string;
  /** Open approvals expire 24 hours after creation. */
  readonly expiresAt?: string;
  /** While snoozed: when it comes back as open. */
  readonly snoozedUntil?: string;
  readonly answer?: RequestAnswer;
  readonly answeredAt?: string;
  /**
   * #1317: set when a D125 manager answered for an agent they manage (decision, input or fyi only), to that member's person id.
   * The agent's own view (check_request) shows only `answeredByMember: true`, so a member's answer never reads as the owner's.
   */
  readonly answeredByMember?: string;
  /** approval answered "approve": whether the agent has used the grant, and when the unused grant expires. */
  readonly grant?: { readonly used: boolean; readonly expiresAt: string };
}

/**
 * GET /api/requests, owner only (2FA-passed session). Query: `state` = open (default; sorted by urgency then age) | snoozed |
 * history (answered, dismissed, expired; newest first, up to 200) | fyi | all; optional `agentId`. `openCount` counts open
 * requests only, never snoozed or fyi, and is what the Needs you bell shows.
 */
export interface RequestListBody { readonly requests: readonly RequestView[]; readonly openCount: number }

/**
 * POST /api/requests/:id/answer: exactly one of {option} or {text}. Approvals take {option} only (0 approve, 1 deny). Refusals:
 * 400 bad_answer (unknown keys, both or neither, option out of range, text on an approval, text over 2000), 404 not_found,
 * 409 already_answered (also dismissed or expired). Returns the updated RequestView. The answer is posted once into the
 * request's conversation as the owner, tagged by the server with the request id and the chosen option only (never the agent's
 * title or labels: lead's G1 ruling); free text goes in as written. If the request was tainted, so is the answer message.
 */
export type AnswerRequestBody = RequestAnswer;
/** POST /api/requests/:id/snooze {minutes}: 5 to 10080. Returns the RequestView. 409 if not open. */
export interface SnoozeRequestBody { readonly minutes: number }
/** POST /api/requests/:id/dismiss {}: any state but answered. Posts a one-line system notice to the agent. Returns the RequestView. */
export type DismissRequestBody = Record<string, never>;
