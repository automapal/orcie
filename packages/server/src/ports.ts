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

export interface AgentRow {
  readonly id: string;
  readonly name: string;
  readonly providerId: string;
  readonly model: string;
  readonly dmId: string;
}

export interface Store {
  agents(): AgentRow[];
  agent(id: string): AgentRow | undefined;
  agentForDm(conversationId: string): AgentRow | undefined;
  /** Derives a unique id from the name and creates the owner DM. */
  createAgent(input: { name: string; providerId: string; model: string }): AgentRow;
  createRoom(input: { title: string; agentIds: readonly string[] }): ConversationView | "no-agent";
  addRoomMember(roomId: string, agentId: string): "ok" | "no-room" | "no-agent";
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

/** Opaque reference to a provider's own session; stored against (workspace, agent, conversation). */
export interface SessionRef {
  readonly providerId: string;
  readonly value: string;
}

export type TurnEvent =
  | { type: "text"; text: string }
  | { type: "tool"; name: string; summary: string }
  | { type: "usage"; inputTokens: number; outputTokens: number };

export type LoginState = "ok" | "missing" | "expired";

/** One AI provider (ARCHITECTURE section 13). Adapters register by id. */
export interface AiProvider {
  readonly id: string;
  /** Interactive sign-in, run by setup and the provider commands. */
  signIn(): Promise<void>;
  checkLogin(): Promise<LoginState>;
  runTurn(input: { sessionRef: SessionRef | undefined; prompt: string; model: string }): AsyncIterable<TurnEvent> & {
    /** Resolves after the stream ends with the session to resume next time. */
    readonly session: Promise<SessionRef>;
  };
}

export type ProviderLookup =
  | { ok: true; provider: AiProvider }
  | { ok: false; reason: "unknown-provider" | "login-required" };

export interface ProviderRegistry {
  register(provider: AiProvider): void;
  ids(): string[];
  /** Fails closed: an unknown id or a login that is not "ok" gives no provider and never another one. */
  resolve(providerId: string): Promise<ProviderLookup>;
  remove(providerId: string): void;
}

/** Session table keyed by (workspace, agent, conversation); never shared across conversations (D22). */
export interface SessionStore {
  get(agentId: string, conversationId: string): { ref: SessionRef; taintFresh: boolean } | undefined;
  put(agentId: string, conversationId: string, ref: SessionRef, taintFresh: boolean): void;
  /** Ends one conversation's session (for example when an agent leaves a room). */
  end(agentId: string, conversationId: string): void;
  /** Ends every session of an agent that ran on the provider. */
  endForProvider(providerId: string): number;
}

/** Platform credentials (provider tokens, connector credentials); not the owner's vault (D25). */
export interface CredentialStore {
  /** kind and name are ids; each credential is its own file. */
  put(kind: "provider" | "connector", name: string, secret: string): void;
  get(kind: "provider" | "connector", name: string): string | undefined;
  remove(kind: "provider" | "connector", name: string): boolean;
  list(kind: "provider" | "connector"): string[];
}
