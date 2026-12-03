// Agents and rooms (L1.2, L1.6). Owner-only routes; spec 02 and 01 section 7b.
import type { AgentStatus } from "./events.js";
import type { ConversationView } from "./conversations.js";

export type AgentKind = "container";

export interface AgentView {
  readonly id: string;
  readonly name: string;
  readonly kind: AgentKind;
  readonly providerId: string;
  readonly model: string;
  readonly status: AgentStatus;
  /** The owner's DM with this agent. */
  readonly dmId: string;
}

/** POST /api/agents. Closed body. The server derives the id and creates the owner DM. */
export interface CreateAgentBody {
  /** 1 to 40 characters; letters, digits, space, underscore and hyphen. */
  readonly name: string;
  readonly providerId: string;
  readonly model?: string;
}

/** POST /api/rooms. Closed body. */
export interface CreateRoomBody {
  /** 1 to 60 characters. */
  readonly title: string;
  readonly agentIds: readonly string[];
}

/** POST /api/rooms/:id/members. Closed body. */
export interface AddRoomMemberBody {
  readonly agentId: string;
}

export const AGENT_NAME_PATTERN = /^[A-Za-z0-9 _-]{1,40}$/;
export const ROOM_TITLE_MAX = 60;

export interface AgentListBody { readonly agents: readonly AgentView[] }
export type RoomView = ConversationView;

/** GET /api/providers: the providers the server has registered. `ready` is false when sign-in is missing or expired. */
export interface ProviderView {
  readonly id: string;
  readonly ready: boolean;
}
export interface ProviderListBody { readonly providers: readonly ProviderView[] }
