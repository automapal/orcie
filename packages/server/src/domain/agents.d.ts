import { type AddRoomMemberBody, type CreateAgentBody, type CreateRoomBody, type UpdateRoomBody, type UpdateAgentBody } from "@orcie/contract";
import type { Parsed } from "./messages.js";
import { type HostResources } from "./resources.js";
/** Names that would let an agent impersonate a speaker tag or a platform voice (QA F1). */
export declare const RESERVED_AGENT_NAMES: readonly string[];
/** Comparison key: lower case, spaces, hyphens and underscores collapsed. Also used for the per-workspace uniqueness check. */
export declare const agentNameKey: (name: string) => string;
/** Reserved after trimming and collapsing separators, and also with every separator removed ("U-s_e r" is still "user"). */
export declare const isReservedAgentName: (name: string) => boolean;
export declare function parseCreateAgent(raw: unknown, providerIds: readonly string[], host: HostResources): Parsed<CreateAgentBody>;
/** PATCH /api/agents/:id: closed body, `profile` and/or `web`. */
export declare function parseUpdateAgent(raw: unknown): Parsed<UpdateAgentBody>;
export declare function parseCreateRoom(raw: unknown): Parsed<CreateRoomBody>;
/** PATCH /api/rooms/:id: closed body with at least one field. */
export declare function parseUpdateRoom(raw: unknown): Parsed<UpdateRoomBody>;
export declare function parseAddMember(raw: unknown): Parsed<AddRoomMemberBody>;
