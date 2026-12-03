import type { ThreadSummary } from "./conversations.js";

// Push stream (SSE). Spec 08 section 1 and 04 section 1. Every event carries a monotonic id
// so a client can resume with Last-Event-ID; an id older than the replay window gets `resync`.

export interface MessageView {
  readonly conversationId: string;
  /** Per-conversation message number. */
  readonly seq: number;
  /** Real sender, stamped by the platform. */
  readonly senderId: string;
  readonly senderRole: "owner" | "member" | "agent" | "system";
  /** Raw markdown. Clients render it as text and sanitize; the server never sends HTML. */
  readonly text: string;
  readonly createdAt: string;
  readonly tainted: boolean;
  /** Top-level message number when this is a thread reply (a reply to a reply uses the same one). */
  readonly parentSeq?: number;
  /** Top-level messages only: replies so far and the time of the latest. */
  readonly replyCount?: number;
  readonly lastReplyAt?: string | null;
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
  | (Base & { readonly type: "agent"; readonly agentId: string; readonly status: AgentStatus })
  /** The session was revoked or the person disabled; the server closes the stream next. */
  | (Base & { readonly type: "session-revoked" })
  /** Last-Event-ID is older than the replay window: refetch lists and message tails. */
  | (Base & { readonly type: "resync" });

export type AgentStatus = "idle" | "working" | "browsing" | "stopped" | "unhealthy";

export type StreamEventType = StreamEvent["type"];

/** Compile-time exhaustiveness helper for clients: `default: return assertNever(ev)`. */
export function assertNever(value: never): never {
  throw new Error(`unhandled stream event: ${JSON.stringify(value)}`);
}
