// Stand-in for the stream types in packages/contract (PR #5). The shapes match that PR so the
// swap is one import change; until it merges nothing here is the source of truth.
export interface MessageView {
  readonly conversationId: string;
  readonly seq: number;
  readonly senderId: string;
  readonly senderName: string;
  readonly senderRole: "owner" | "member" | "agent" | "system";
  readonly text: string;
  readonly createdAt: string;
  readonly tainted?: boolean;
  readonly parentSeq?: number;
  readonly replyCount?: number;
  readonly lastReplyAt?: string | null;
}
export type AgentStatus = "idle" | "working" | "browsing" | "stopped" | "unhealthy";
interface Base { readonly id: number }
export type StreamEvent =
  | (Base & { readonly type: "message"; readonly message: MessageView })
  | (Base & { readonly type: "conversation"; readonly conversationId: string; readonly unread: number })
  | (Base & { readonly type: "agent"; readonly agentId: string; readonly status: AgentStatus })
  | (Base & { readonly type: "session-revoked" })
  | (Base & { readonly type: "resync" });
export function assertNever(value: never): never {
  throw new Error(`unhandled stream event: ${JSON.stringify(value)}`);
}
