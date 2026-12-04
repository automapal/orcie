// Agents and rooms (L1.2, L1.6). Owner-only routes; spec 02 and 01 section 7b.
import type { AgentStatus } from "./events.js";
import type { ConversationView } from "./conversations.js";

export type AgentKind = "container";
/** `hr` is created by the platform (the owner's hiring agent); every other agent is a `worker`. A request can never set the role. */
export type AgentRole = "hr" | "worker";

/** A container's own CPU and memory (D33): 1 CPU and 2 GB unless set. */
export interface AgentResources {
  readonly cpus: number;
  readonly memoryMb: number;
}

export interface AgentView {
  readonly id: string;
  readonly name: string;
  readonly kind: AgentKind;
  readonly providerId: string;
  readonly model: string;
  readonly status: AgentStatus;
  /** Conversations where a turn of this agent is running now, sorted; [] when not working. Live state, never replayed. */
  readonly workingIn: readonly string[];
  /** When the agent last posted a message; absent if never (missing means null, D28 wire rule). */
  readonly lastReplyAt?: string;
  readonly role: AgentRole;
  readonly resources: AgentResources;
  /** The owner's DM with this agent. */
  readonly dmId: string;
  /** Always present; a field never set is "". */
  readonly profile: AgentProfile;
  /**
   * Web search and page reading (agent-browser design B1). Off by default for every agent; only the owner turns it on
   * (POST or PATCH /api/agents), never HR. It gives the agent the open internet (no egress filtering in v1); from the first web
   * call in a turn, the rest of that turn is handled as untrusted input.
   */
  readonly web: boolean;
}

/**
 * What the agent is for (spec 02.3). Plain text, set by the owner or by HR when it hires; it goes into the agent's system
 * instructions inside a labelled frame and never carries owner authority or widens tools.
 */
export interface AgentProfile {
  readonly role: string;
  readonly description: string;
  readonly instructions: string;
}
/** Longest value of each profile field, in characters. Longer is refused with 400, nothing saved. */
export const PROFILE_LIMITS = { role: 60, description: 200, instructions: 4000 } as const;

/** PATCH /api/agents/:id, owner only, CSRF. Closed body: only `profile`, with any of its three fields; a field left out is unchanged. */
export interface UpdateAgentBody {
  /** At least one of `profile` and `web`. */
  readonly profile?: Partial<AgentProfile>;
  readonly web?: boolean;
}

/** POST /api/agents. Closed body. The server derives the id and creates the owner DM. */
export interface CreateAgentBody {
  /** 1 to 40 characters; letters, digits, space, underscore and hyphen. */
  readonly name: string;
  readonly providerId: string;
  readonly model?: string;
  /** Defaults to 1 CPU and 2 GB. Refused above what the host can give. */
  readonly resources?: AgentResources;
  /** Optional; fields left out are "". */
  readonly profile?: Partial<AgentProfile>;
  /** Defaults to false. */
  readonly web?: boolean;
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

/**
 * Stable reason codes on a refused POST /api/agents. 409 is shared by name_taken and agent_limit, so read the code, not the
 * status; 429 is hire_rate. The `error` text next to it is for people and may change.
 */
export type AgentCreateRefusal = "name_taken" | "agent_limit" | "hire_rate";

/** 400 on POST /api/agents or PATCH /api/agents/:id when a profile field is too long: `{ error, code: "profile_too_long", field }`. */
export type ProfileRefusal = { readonly code: "profile_too_long"; readonly field: keyof AgentProfile };
