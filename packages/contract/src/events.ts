import type { NoticeParams, NoticeReason } from "./notice-reasons.js";
import type { MessageDelivery, DeliveryFailure } from "./delivery.js";
import type { ThreadSummary } from "./conversations.js";
import type { RequestView } from "./requests.js";
import type { BrowserState } from "./browser.js";
import type { TodoResultMeta } from "./todos.js";
import type { AgentBrowserStatus, HirePlanView } from "./agents.js";
import type { UploadResponse } from "./index.js";
import type { REMOTE_DM_EVENT, RemoteDmUpdated } from "./shared-agents.js";
import type { RoomActivityState } from "./room-frames.js";
import type { PluginChannelFileInCode } from "./plugins.js";
import type { ProviderSetupStatus } from "./providers.js";
import type { HeldProposal } from "./self-edit.js";
import type { EditableRole, PermissionKey } from "./permissions.js";

// Push stream (SSE). Spec 08 section 1 and 04 section 1. Every event carries an integer id that
// only grows, also across server restarts: the server keeps a durable high-water mark and starts
// above it after a restart, so a client's Last-Event-ID is never ahead of a fresh server in a
// way that hides events.
//
// A client that resumes with a Last-Event-ID that is outside the replay window, or higher than
// anything the server has issued, gets `resync`. A client must act on `resync` and
// `session-revoked` whatever their id, before any "already seen" check, as a safety net. Ordinary
// events with an id at or below the last seen one are ignored.

export interface MessageView {
  readonly conversationId: string;
  /** Per-conversation message number. */
  readonly seq: number;
  /** Real sender, stamped by the platform. */
  readonly senderId: string;
  /**
   * Server-sanitized display name for the author chip (spec 04 section 5): a name equal to the
   * owner, an agent, a room, "user" or "system" gets " (member)", mixed-script look-alikes are
   * replaced. Clients render it as plain text and never derive a name from anything else.
   */
  readonly senderName: string;
  /**
   * Q202 [automapal-orcie-fe-2]: set when the sender is a person who was removed (Q187); `senderName` is then the English
   * fallback "Removed person", and clients show their own words for the code.
   */
  readonly senderCode?: SenderCode;
  readonly senderRole: "owner" | "member" | "agent" | "system" | "guest";
  /**
   * C4: set only on a reply from another Orcie's agent (`senderRole: "agent"`), to that Orcie's org label, stamped by the host
   * from the pairing record, never from the frame. Clients show "name · org" and never link the name.
   */
  readonly senderOrg?: string;
  /**
   * #1601 §3.3 (plugin-agent-ports.md): set on every post a plugin made, to the plugin's id. A post in the plugin's own name has
   * senderId `plugin:<pluginId>:<install prefix>` and shows "name (plugin)"; a post as a linked member shows "name via plugin".
   * Such a post is stored with `senderRole: "member"` and never carries owner authority. [automapal-orcie-fe-2]
   */
  readonly viaPlugin?: string;
  /** #1601 §3.3: the plugin's manifest name, for the "via" mark; plain text, cut to 40 characters. Clients fall back to `viaPlugin`. */
  readonly viaPluginName?: string;
  /**
   * #1662 §6 (d1662-chat-channels.md) [automapal-orcie-be-2]: set on a guest's post that came in through a chat-channel binding
   * (`senderRole: "guest"`, always tainted). `groupLabel` and `entryLabel` are plain text the owner set or approved; `removed` once the
   * binding is gone. A guest never answers approvals, is never a member and has no `as`.
   */
  readonly channel?: { readonly bindingId: string; readonly groupLabel?: string; readonly entryLabel?: string; readonly removed?: boolean };
  /** #1662 §7 [automapal-orcie-be-2]: on an agent's reply in a channel thread whose send back to the group failed or was rate-limited. */
  readonly channelReply?: { readonly state: "failed" | "limited"; readonly groupLabel?: string };
  /** Raw markdown. Clients render it as text and sanitize; the server never sends HTML. */
  readonly text: string;
  readonly createdAt: string;
  /**
   * Owner views only. The server must omit this field for members and viewers; it is never sent
   * to them (spec 04 section 5).
   */
  readonly tainted?: boolean;
  /**
   * Echo of the sender's `clientMessageId`, so a client can confirm a pending send from the POST
   * response or from this event. Included for the sender and the owner only.
   */
  readonly clientMessageId?: string;
  /**
   * D128, owner views only: delivery of this Orcie's owner's own post in a shared room (a mirror). Absent on every other message.
   * `deliveryFailure` is set with `failed`. See delivery.ts.
   */
  readonly delivery?: MessageDelivery;
  readonly deliveryFailure?: DeliveryFailure;
  /** Set on system messages (`senderRole: "system"`) that are platform notices. */
  readonly noticeCode?: NoticeCode;
  /** #183: on system messages, which sentence `text` is (notice-reasons.ts), with its words in `noticeParams`, for translation. */
  readonly noticeReason?: NoticeReason;
  readonly noticeParams?: NoticeParams;
  /** #1669 [automapal-orcie-be]: on the system message that carries a to-do's result (d1669 §6). */
  readonly meta?: TodoResultMeta;
  /**
   * The agent a notice is about (commander item 3b/4), so the owner's client can offer the one thing to do (Restart it, open its
   * DM). Owner views only: the server omits it for members and viewers, and it never leaves this Orcie.
   */
  readonly noticeAgentId?: string;
  /**
   * Agent narration and tool calls, shown collapsed. Owner views only: it can hold secrets or
   * owner-private material, so the server must omit it for members and viewers.
   */
  readonly workLog?: readonly WorkLogEntry[];
  /**
   * byo-agents §9.3: the steps an external agent published with POST /x/v1/progress under the claim this reply answered, in
   * first-call order. The agent's own plain text (tainted), shown to everyone who sees the message. Absent when there were none.
   */
  readonly steps?: readonly MessageStep[];
  /**
   * Files attached to this message. Each url is a same-origin path under the API prefix and is
   * checked against the grant of this message's conversation. Clients choose inline image or
   * download from contentType.
   */
  readonly attachments: readonly MessageAttachment[];
  /** Top-level message number when this is a thread reply (a reply to a reply uses the same one). */
  readonly parentSeq?: number;
  /** Top-level messages only: replies so far and the time of the latest. */
  readonly replyCount?: number;
  readonly lastReplyAt?: string | null;
}

/**
 * #484: where a file of a mirrored post stands on the guest Orcie. `ready`: stored here, `url` is its /api/files path.
 * `fetching`: asked of the host, not here yet. `unavailable`: the host would not serve it (gone, no longer in the room, over the
 * limit). `failed`: the pairing or the transfer failed; it is final: nothing retries it, and the host must post the file again. Only a mirror's post has a state other than ready.
 */
export const ATTACHMENT_STATES = ["ready", "fetching", "unavailable", "failed", "scanning", "held", "blocked"] as const;
/** #1794 §4.1 [automapal-orcie-be-2]: a guest file from a chat channel is `scanning` while core checks it, `held` for the owner,
 *  or `blocked` (refused; never released). Only a mirror's post or a channel delivery has a state other than ready. */
export type AttachmentState = (typeof ATTACHMENT_STATES)[number];
/**
 * One file on a message. A message of this Orcie's own rooms has `url`, `contentType`, `name` and `size` only (no `id`, no
 * `state`; read as ready). A mirrored post's file also has `id` (the guest-side file id once stored, otherwise the host's handle)
 * and `state`; while it is not `ready`, `url` is "" and the client shows a card without a link. `name` and `contentType` are
 * untrusted display text from the other Orcie.
 */
export type MessageAttachment = UploadResponse & {
  readonly id?: string;
  readonly state?: AttachmentState;
  /** #1794 §4, §8 [automapal-orcie-fe-3]: why a `blocked` or `failed` file wasn't let in (a PLUGIN_CHANNEL_FILE_IN_CODES code). */
  readonly code?: PluginChannelFileInCode;
  /** #1794 §4.4: a file a guest sent over a chat channel. Never the owner's, whatever its state. */
  readonly origin?: { readonly senderRole: "guest"; readonly bindingId: string };
  /** #1794 §4.4: set on every guest file; a turn that opens it is tainted (D63). */
  readonly tainted?: true;
  /** #1794 §6: on the agent's outbound attachment, the group it was not sent to and why (a PLUGIN_CHANNEL_FILE_OUT_CODES code, or a
   *  plugin's own `error <code>`).
   *  The text of the reply still went. `groupLabel` is the vendor's untrusted display text. */
  readonly notSent?: { readonly bindingId: string; readonly code: string; readonly groupLabel?: string };
};

/** byo-agents §9.3: one step an external agent published. `ms` and `publicNote` only when it sent them. */
export interface MessageStep {
  readonly step: string;
  readonly status: "running" | "done" | "failed" | "skipped";
  readonly ms?: number;
  readonly publicNote?: string;
}
export interface WorkLogEntry {
  readonly kind: "narration" | "tool";
  /** Tool name when kind is "tool". */
  readonly tool?: string;
  /** Raw text; clients render it as text. */
  readonly text: string;
}

/** Q202 [automapal-orcie-fe-2]: a sender label the client translates (MessageView.senderCode, ConversationView.member.code). */
export type SenderCode = "removed_person";
/** Q202: the English words sent beside `removed_person`, for a client that does not know the code. */
export const REMOVED_PERSON_NAME = "Removed person";

/**
 * Fixed platform notice codes (spec 01 section 2). A notice is a stored system message that
 * carries one of these codes, so it survives a restart and appears in history, and it follows
 * its conversation's grant like any other message. Clients map each code to their own fixed
 * text, ignore the `text` of a system message, show a generic message for an unknown code, and
 * never render server text as HTML.
 *
 * - `paused-fan-out`, `agent-failed`: posted where they happened, rooms included (01 section 5,
 *   02 section 7). Members get the code, never the error text.
 * - `approval-expired`: only posted in the owner's DM with that agent (05 section 3), so it is
 *   owner-only by where it lives.
 * - `budget-stop`: owner views only, because budgets are owner-only (04 section 3). In a room,
 *   members get `agent-unavailable` instead.
 * - `provider_signed_out` (P0): the agent's AI provider isn't signed in, so its turn was refused.
 *   Owner views only, like the provider state itself; members get `agent-unavailable`.
 * - `agent-container-down`: the agent's container isn't running or doesn't answer. `local_unreachable` (#558): the hired local model's endpoint did not answer, and nothing else was tried. `provider-limit`: the AI provider answered
 *   429 (a usage or rate limit) and the turn failed. `guest-tools-refused`: in another Orcie's shared room (a mirror), the
 *   agent was asked for tool work it may only do at home. All owner views only; members get `agent-unavailable`.
 */
export type NoticeCode =
  | "paused-fan-out"
  | "agent-failed"
  | "approval-expired"
  | "budget-stop"
  | "agent-unavailable"
  | "provider_signed_out"
  | "agent-container-down"
  | "provider-limit"
  | "local_unreachable"
  | "guest-tools-refused";

/** Codes a member may ever see. Owner-only codes must be replaced or withheld for members. */
export function noticeVisibleToMembers(code: NoticeCode): boolean {
  switch (code) {
    case "paused-fan-out":
    case "agent-failed":
    case "agent-unavailable":
      return true;
    case "approval-expired":
    case "budget-stop":
    case "provider_signed_out":
    case "agent-container-down":
    case "provider-limit":
    case "local_unreachable":
    case "guest-tools-refused":
      return false;
    default:
      return assertNever(code);
  }
}

interface Base {
  readonly id: number;
}

export type StreamEvent =
  /**
   * A new message. For a reply, `thread` carries the parent and the updated count. A reply never
   * produces a `conversation` event, because it changes neither unread nor the last message.
   */
  | (Base & { readonly type: "message"; readonly message: MessageView; readonly thread?: ThreadSummary })
  | (Base & { readonly type: "conversation"; readonly conversationId: string; readonly unread: number })
  /** Sent when the status or the set of conversations it works in changes. `workingIn` as on AgentView. Live only, not replayed. */
  | (Base & { readonly type: "agent"; readonly agentId: string; readonly status: AgentStatus; readonly workingIn?: readonly string[]; readonly browserStatus?: AgentBrowserStatus })
  /**
   * Typing indicator: an agent started or stopped working in a conversation. Transient, not
   * stored. Goes through the same per-viewer filter as messages: nobody is told about an
   * ungranted conversation.
   */
  | (Base & { readonly type: "typing"; readonly conversationId: string; readonly agentId: string; readonly on: boolean
      /** byo-agents §9.3: an external agent's latest step under its open claim (plain text), while `on`. */
      readonly step?: string
      /** byo-agents §9.7 [automapal-orcie-be-4]: the status card's "waiting for the session" and "queued (N waiting)", while `on`;
       *  N counts the unseen messages after the claim's upto. Not a progress step. */
      readonly waiting?: "session"; readonly queued?: number
      /** #1631 gap 5 [automapal-orcie-fe-2]: "waiting for the owner" while the agent has an open ask_owner (a decision or input, not
       *  an fyi) in this conversation; the answer clears it. Its own field, so it can show next to `waiting: "session"`. */
      readonly owner?: true
      /** byo-agents §9.7 [automapal-orcie-be-4]: the status card's claim and times, set by the server from the stored claim (the
       *  browser does not compute them), while `on` under an open claim. `claimAt` is when the claim was made, `stepAt` when `step`
       *  first appeared under it; every renewal repeats them, so a card rebuilt after a reload shows the same times. */
      readonly claimId?: string; readonly claimAt?: string; readonly stepAt?: string
      /** byo-agents §9.5 stall guard [automapal-orcie-be-4]: the claim's last progress (claim, step, or a renewal that changed
       *  waiting), and `stalled` once it has gone stallMinutes without any; a step or the reply clears it. */
      readonly progressAt?: string
      /** #1631 gap 5 [automapal-orcie-fe-2]: the card's "offline, reconnecting": the agent's connector heartbeat was lost (every
       *  registered device is past onlineMs or said goodbye) while its claim is open; the next heartbeat clears it. */
      readonly offline?: true
      readonly stalled?: true })
  /**
   * Live activity, owner stream only (web-ui design §8.3): `item` when a tool call starts, `update` with the same id when it ends.
   * The summary is built by the server from the tool name and an allowed argument, at most 120 characters, and never holds tool
   * output, message text or vault values.
   */
  | (Base & { readonly type: "activity"; readonly conversationId: string; readonly agentId: string; readonly item: ActivityItem })
  | (Base & { readonly type: "activity"; readonly conversationId: string; readonly agentId: string; readonly update: ActivityUpdate })
  /** Pause all switched on or off (U8). Owner stream only. */
  | (Base & { readonly type: "pause"; readonly paused: boolean; readonly since?: string })
  /** A request was asked, answered, snoozed, woken, dismissed or expired (spec 05.5): its current view. Owner only. */
  | (Base & { readonly type: "request"; readonly request: RequestView; readonly openCount: number })
  /** The agent's browser changed state (agent-browser B3, B4): who holds control, help pending, page host and title. Owner only. */
  | (Base & { readonly type: "browser"; readonly agentId: string; readonly state: BrowserState })
  /** HR proposed a plan in its DM (propose_plan); the onboarding window fills its fields from it. Owner only. */
  | (Base & { readonly type: "hire_plan"; readonly plan: HirePlanView })
  /** D78: someone asked for access, or a request was approved, denied or expired. `waiting` = requests the owner has not answered. Owner only. */
  | (Base & { readonly type: "access"; readonly waiting: number })
  /** D98: an Orcie-to-Orcie invite was added or changed state (GET /api/peers/invites is the list). `waiting` = incoming invites showing
   *  their code, waiting for the owner's Accept or Decline. Owner only. */
  | (Base & { readonly type: "invites"; readonly waiting: number })
  /** C4 r2: a room application or invite was added or answered (GET /api/peers/rooms/pending is the list). `waiting` = incoming ones
   *  the owner has not answered. Owner only. */
  | (Base & { readonly type: "room_pending"; readonly waiting: number })
  /** D94: a security notice (GET /api/notices) was added or dismissed; `open` = how many are open. Owner only. */
  | (Base & { readonly type: "notices"; readonly open: number })
  /** C3 (D82): a reply or refusal arrived for the owner's own remote DM to a peer's shared agent (REMOTE_DM_EVENT). The page
   *  refetches GET /api/peers/:peerId/agents/:ref/messages; no polling. Owner only. */
  | (Base & { readonly type: typeof REMOTE_DM_EVENT } & RemoteDmUpdated)
  /**
   * C4 #359: a remote agent's live status in a shared room changed (owner stream only). `conversationId` is the room on
   * the host, the mirror on the guest. `name` is the agent's display name; state and at most a tool label: never its work.
   * Live only, never replayed.
   */
  | (Base & { readonly type: "room_activity"; readonly conversationId: string; readonly agentId: string; readonly name: string; readonly state: RoomActivityState; readonly tool?: string })
  /**
   * C4: a shared room changed on this instance (a guest left, the host cut the pairing or removed a peer or agent). `conversationId` is the
   * room on the host, the mirror on the guest. The open room page and the guest's mirror refetch; nothing else travels. Owner only, live only.
   */
  | (Base & { readonly type: "room_changed"; readonly conversationId: string })
  /** #576: an agent's self-edit was held for the owner, or a held one was approved or rejected (spec 06.1.1). Owner only, live only. */
  | (Base & { readonly type: "proposal"; readonly agentId: string; readonly proposal: HeldProposal })
  /** #453: the server is draining for an upgrade (owner only). `running` are the turns still going. */
  | (Base & { readonly type: "server-drain"; readonly draining: boolean; readonly running: ReadonlyArray<{ readonly agentId: string; readonly name: string }> })
  /** #385: a provider's image setup changed (same body as GET /api/providers/:id/setup, plus the provider). Owner only, live only. */
  | (Base & { readonly type: "provider-setup"; readonly providerId: string } & ProviderSetupStatus)
  /**
   * #1444: the built-in in-app notification channel ("inbox"). Goes only to the streams of `personId`, and only while that
   * member has the channel on (GET/PUT /api/me/notifications). `link` is a path on this Orcie. The data behind it (a request
   * card) still arrives on its own event; this one only says "look here".
   */
  | (Base & { readonly type: "notify"; readonly personId: string; readonly title: string; readonly text: string; readonly link?: string })
  /** #1669 [automapal-orcie-be]: `personId`'s to-do queue changed; that person's client refetches GET /api/todos. Only their streams. */
  | (Base & { readonly type: "todos.changed"; readonly personId: string })
  /**
   * #1633 [automapal-orcie-be-4] (d1632-signin-plugins.md §5a): the owner saved this role's keys. Goes only to the streams of
   * approved people who hold `role` now (never an owner's), live only. `perms` is the role's new set, as GET /api/session lists
   * it; the client swaps `session.perms` for it, with no reload or sign-out.
   */
  | (Base & { readonly type: "perms.changed"; readonly role: EditableRole; readonly perms: readonly PermissionKey[] })
  /**
   * #1672 slice 3 [automapal-orcie-be-3] (d1672-policies.md §8): a policy row was written or removed (or a role's keys saved).
   * Goes to owners and to the person (`personId`) or the holders of the role (`role`) it names, live only. The client refetches
   * GET /api/access/me for what it shows; `version` is the store's policy version after the change.
   */
  | (Base & { readonly type: "policy.changed"; readonly version: number; readonly personId?: string; readonly role?: string })
  /** The session was revoked or the person disabled; the server closes the stream next. */
  | (Base & { readonly type: "session-revoked" })
  /** Last-Event-ID is older than the replay window: refetch lists and message tails. */
  | (Base & { readonly type: "resync" });

/** D77's `hasDetail` and `tainted` (here and on ActivityEntry / ActivityUpdate) are always sent by this server; optional only so an older
 *  client's types still build. */
export interface ActivityItem {
  readonly id: string;
  /** Tool name, platform tools without their MCP prefix. */
  readonly tool: string;
  /** At most 120 characters. */
  readonly summary: string;
  readonly startedAt: string;
  /** D77: true when the owner can fetch this call's input and output (GET /api/activity/:id/detail); false for provider-run calls. */
  readonly hasDetail?: boolean;
  /** D77: true when the turn was already tainted as this call started. An update may turn it true for the call that tainted it. */
  readonly tainted?: boolean;
}
/** Why a provider tool call failed (owner's HR report): a code; clients choose the words. Older rows have none. */
export type ActivityEndReason = "refused" | "error";
export const ACTIVITY_END_REASONS: readonly ActivityEndReason[] = ["refused", "error"];
export const isActivityEndReason = (v: unknown): v is ActivityEndReason => typeof v === "string" && (ACTIVITY_END_REASONS as readonly string[]).includes(v);

export interface ActivityUpdate {
  readonly id: string;
  /** False when the call failed, or the turn was stopped or failed before it ended. */
  readonly ok: boolean;
  /** Why a failed call failed, when known: a code, never the tool's own output. */
  readonly reason?: ActivityEndReason;
  /** D150: a non-zero exit status the tool itself reported in its result (a shell command that failed), never its output. */
  readonly exitCode?: number;
  /** D150: the signal that ended a tool call ("SIGKILL", ...), from the tool's own result marker. */
  readonly signal?: string;
  /** D150: the first line of a failed call's own result text (redacted, at most 200 characters); dsh shows it in place of
   *  the summary. Absent for a refusal and for a call that reported an exit code or signal instead. */
  readonly errorSummary?: string;
  readonly endedAt: string;
  /** D77: true when the turn was tainted by the time the call ended (the call that tainted it, and every later one). */
  readonly tainted?: boolean;
}

/** Events only the owner's stream carries; a member's stream must drop them. */
export const OWNER_ONLY_EVENT_TYPES: readonly StreamEventType[] = ["activity", "pause", "request", "browser", "hire_plan", "access", "notices", "invites", "room_pending", "remotedm.updated", "room_activity", "room_changed", "server-drain", "provider-setup", "proposal"];

/**
 * `provider_signed_out` (P0, lead's ruling): the agent's AI provider isn't signed in on this server, so it can't answer. Set when
 * the provider signs out and cleared when it signs in again, each with an `agent` event. It is sent whether or not the agent is
 * paused; when both apply, clients show the pause (from `paused` and the pause state), per the lead's ruling.
 */
export type AgentStatus = "idle" | "working" | "queued" | "browsing" | "stopped" | "unhealthy" | "provider_signed_out";

export type StreamEventType = StreamEvent["type"];

/** Compile-time exhaustiveness helper for clients: `default: return assertNever(ev)`. */
export function assertNever(value: never): never {
  throw new Error(`unhandled stream event: ${JSON.stringify(value)}`);
}
