// Conversation views. Spec 01 sections 1, 6 and 8.

export type ConversationKind = "owner-dm" | "room" | "agent-pair";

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
}

/**
 * Agent-to-agent chats are owner-only, shown in a separate "Agent chats" sidebar section,
 * and do not count toward the owner's unread total (01 section 7b).
 */
export function countsTowardOwnerUnread(kind: ConversationKind): boolean {
  return kind !== "agent-pair";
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
