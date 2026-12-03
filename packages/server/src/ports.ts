import type { ConversationView, MessageView, ThreadSummary, StreamEvent } from "@orcie/contract";

export interface NewMessage {
  readonly conversationId: string;
  readonly senderId: string;
  readonly senderName: string;
  readonly senderRole: MessageView["senderRole"];
  readonly text: string;
  readonly clientMessageId?: string;
  readonly parentSeq?: number;
}

export type AppendResult =
  | { status: "created" | "existing"; message: MessageView; thread?: ThreadSummary }
  | { status: "no-conversation" }
  | { status: "no-parent" };

export type EventInput =
  | Omit<Extract<StreamEvent, { type: "message" }>, "id">
  | Omit<Extract<StreamEvent, { type: "conversation" }>, "id">;

export interface Store {
  conversations(): ConversationView[];
  conversation(id: string): ConversationView | undefined;
  messages(conversationId: string, q: { topOnly?: boolean; before?: number; limit?: number }): MessageView[] | undefined;
  thread(conversationId: string, seq: number): { parent: MessageView; replies: MessageView[] } | undefined;
  append(m: NewMessage): AppendResult;
  markRead(conversationId: string): void;
  /** Events with an id above `after`, oldest first. */
  eventsAfter(after: number, limit: number): Array<{ id: number; json: string }>;
  maxEventId(): number;
  minEventId(): number;
  onEvent(listener: (id: number, json: string) => void): () => void;
  close(): void;
}

export interface AiAdapter {
  reply(prompt: string): Promise<string>;
}

export interface Clock {
  now(): Date;
}
