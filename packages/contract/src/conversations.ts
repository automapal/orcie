// Conversation views. Spec 01 sections 1, 6 and 8.
import type { RoomPolicy } from "./rooms.js";
import type { InvitePendingView, MirrorInfo, RemoteMemberView, SharedWithView } from "./room-views.js";
import type { MessageView, SenderCode } from "./events.js";

/** C3 `peerdm`: a paired Orcie's owner talking to one of our shared agents (owner read-only, never in the sidebar list). */
export type ConversationKind = "owner-dm" | "room" | "agent-pair" | "member-dm" | "peerdm";

export interface ConversationView {
  readonly id: string;
  readonly kind: ConversationKind;
  readonly title: string;
  /** Per viewer. Reply messages never count (01 section 6). */
  readonly unread: number;
  /** Number of the last top-level message, or 0 when empty. Replies do not change it. */
  readonly lastSeq: number;
  /** Time of the last top-level message. Replies do not change it. */
  readonly lastMessageAt: string | null;
  /** Ids of the agents in the conversation: the one agent of a DM, the members of a room (web-ui design §8.5). */
  readonly memberIds: readonly string[];
  /** Plain text of the last top-level message, whitespace collapsed, at most 80 characters; "" when empty. */
  readonly lastPreview: string;
  /** D106, rooms only: the owner's one-line purpose for the room. Absent when none is set. */
  readonly purpose?: string;
  /** D91 point 4, the owner's view of a room only: the room note (UpdateRoomBody.note). Absent when there is none. Never in a member's view. */
  readonly note?: string;
  /** Rooms only: how agents answer (absent for DMs and agent chats). */
  readonly replyMode?: "parallel" | "sequential";
  /** The owner's view of a room only (request #87): the owner trusts this room, so its members' lines don't limit agents elsewhere. Absent means not trusted. */
  readonly trusted?: boolean;
  /** An archived room is read-only and wakes no agent. Absent means not archived. */
  readonly archived?: boolean;
  /** D108, the owner's view only: this conversation's relaxed setting and whether it is relaxed now ("default" follows the whole-Orcie switch; a member DM never is). */
  readonly relaxed?: { readonly mode: "default" | "on" | "off"; readonly effective: boolean; /** Set "on" while the whole-Orcie switch is off: the setting is kept but nothing is relaxed. */ readonly inactive?: true };
  /** D116, a member's view of their own DM only: how many owners can read it (1, or more once there are co-owners). */
  readonly owners?: number;
  /** byo-agents §9.5, the owner's view of a room only: the room policy. Absent when it is empty. */
  readonly policy?: RoomPolicy;
  /** D106, the owner's view of a room only: the agent a post naming nobody wakes (set, or the earliest-joined agent member). Absent with no agent member. */
  readonly ownerFacing?: string;
  /** D116, the owners' view of a member DM only: whose chat it is, by cleaned display name (no email or id). */
  readonly member?: { readonly name: string; /** Q202: `removed_person` when that person was removed; `name` is then the English fallback. */ readonly code?: SenderCode };
  /** A member's view of a room only: who can read it, by cleaned display name. No emails, roles, grants or ids. `you` marks the member. */
  readonly people?: readonly { readonly name: string; readonly you?: true }[];
  /**
   * A member's view of a room only: every agent in it by name and id. D88a: a member who can send is answered by every agent in the
   * rooms they were given (the per-agent grant no longer limits it), so `answersYou` is true for all of them; for a read-only member it is false.
   */
  readonly agents?: readonly { readonly name: string; readonly answersYou: boolean; readonly id?: string }[];
  /** C4, guest side: this room lives on another Orcie (room-views.ts). The owner only; read-only, no composer. */
  readonly mirror?: MirrorInfo;
  /** C4, host owner's view of a room only: the paired Orcies it is shared with. Never sent to members or viewers. */
  readonly sharedWith?: readonly SharedWithView[];
  /** C4, host owner's view of a room only: invites to unpaired Orcies still waiting for the pairing. Absent when there are none. */
  readonly invitesPending?: readonly InvitePendingView[];
  /** C4, host owner's view of a room only: the other Orcies' agents in it. Never sent to members or viewers. */
  readonly remoteMembers?: readonly RemoteMemberView[];
  /**
   * D111, the owner's view of a shared room or a mirror only: this Orcie's own label, as the other Orcies see it. In a room where two
   * agents share a name, ours are shown with it and `@name@<org>` names the other Orcie's. Never sent to members or viewers.
   */
  readonly selfOrg?: string;
}

/** Longest lastPreview, in characters. */
export const PREVIEW_MAX = 80;

/** Collapses whitespace and cuts to PREVIEW_MAX characters, ending with an ellipsis when cut. */
export function previewOf(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const chars = [...flat];
  return chars.length <= PREVIEW_MAX ? flat : chars.slice(0, PREVIEW_MAX - 1).join("").trimEnd() + "\u2026";
}

/**
 * Agent-to-agent chats are owner-only, shown in a separate "Agent chats" sidebar section,
 * and do not count toward the owner's unread total (01 section 7b).
 */
export function countsTowardOwnerUnread(kind: ConversationKind): boolean {
  return kind !== "agent-pair" && kind !== "peerdm";
}

/** Query for GET /api/conversations/:id/messages. */
export interface MessagesQuery {
  /** Hide replies; top-level messages carry replyCount and lastReplyAt. */
  readonly topOnly?: boolean;
  /** Return messages with a number below this one (older page). */
  readonly before?: number;
  readonly limit?: number;
}

/** Thread header data carried by a top-level message and by live events for a reply. */
export interface ThreadSummary {
  readonly parentSeq: number;
  readonly replyCount: number;
  readonly lastReplyAt: string | null;
}

/**
 * Body of POST /api/conversations/:id/messages. JSON only. A body that names a sender, taint, role
 * or any extra field is rejected with 400 (spec 04 section 5): the platform stamps those itself.
 */
export interface PostMessageBody {
  /** 1 to 8000 characters for members; text only. */
  readonly text: string;
  /**
   * Client-generated id (the contract id format). The server dedupes on
   * (sender, conversation, clientMessageId), so a retry after a lost response stores nothing new
   * and returns the message that already exists. Messages cannot be deleted in v1.
   */
  readonly clientMessageId: string;
  /** Top-level message number to reply to; a reply to a reply uses the same parent. */
  readonly parentSeq?: number;
  /** Owner only: up to 10 uploads of this same conversation, each attached once (see files.ts); otherwise 400 bad_attachment. */
  readonly attachmentIds?: readonly string[];
  /**
   * #207: true sends a text that looks like a credential (an API key, a token, a private key) anyway. Without it such a text is
   * 400 `looks_like_secret` and nothing is stored: the client offers to save it in Passwords instead.
   */
  readonly allowSecret?: boolean;
}

/** 201/200 body of POST /api/conversations/:id/messages. */
export interface PostMessageResult {
  readonly message: MessageView;
  readonly thread?: ThreadSummary;
}

/** Fields a post body may carry. Anything else is a 400. */
export const POST_MESSAGE_FIELDS: readonly string[] = ["text", "clientMessageId", "parentSeq", "attachmentIds", "allowSecret"];

/** Names that must never appear in a post body, kept for clear error messages and tests. */
export const FORBIDDEN_POST_FIELDS: readonly string[] = [
  "sender", "senderId", "senderName", "senderRole", "role", "tainted", "taint", "extras", "seq", "createdAt",
];

/** Dedupe key for a send: the same sender retrying the same id in the same conversation. */
export function sendDedupeKey(senderId: string, conversationId: string, clientMessageId: string): string {
  return JSON.stringify([senderId, conversationId, clientMessageId]);
}

/**
 * #1639 [automapal-orcie-be-4]: GET and PUT /api/me/pins, the body of both. `pins` holds the ids of the conversations (rooms, and any
 * DM in the person's sidebar) this person pinned, in the order they put them in; the first is the top. Pins are the person's own:
 * another person's pins never change. PUT replaces the whole list (`[]` unpins everything) and answers 200 with the cleaned list: ids
 * the person cannot see now (or that do not exist) and repeats are dropped, never refused, so one stale pin left from another device
 * cannot make a reorder fail. Only a malformed body (not a string array, or more than MAX_PINS ids) is 400 bad_request. GET answers
 * only conversations the person can see now: leaving a room, or losing access to it (a grant taken away, the room archived for a
 * member, the room deleted), removes it from their pins.
 */
export interface MePins { readonly pins: readonly string[] }
export const MAX_PINS = 200;
