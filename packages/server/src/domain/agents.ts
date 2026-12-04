// Pure body parsing for agents and rooms. Closed bodies; no I/O.
import { AGENT_NAME_PATTERN, ROOM_TITLE_MAX, isValidId, type AddRoomMemberBody, type AgentResources, type CreateAgentBody, type CreateRoomBody, type UpdateAgentBody } from "@orcie/contract";
import type { Parsed } from "./messages.js";
import { parseProfile } from "./profile.js";
import { checkResources, type HostResources } from "./resources.js";

/** Control characters, line and paragraph separators and bidi marks: never allowed in a title. */
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

function closedObject(raw: unknown, allowed: readonly string[]): Record<string, unknown> | string {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return "body must be an object";
  const o = raw as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!allowed.includes(k)) return `unknown field: ${k}`;
  return o;
}

/** Names that would let an agent impersonate a speaker tag or a platform voice (QA F1). */
export const RESERVED_AGENT_NAMES: readonly string[] = ["user", "owner", "system", "platform", "you", "me", "everyone", "here", "hr"];

/** Comparison key: lower case, spaces, hyphens and underscores collapsed. Also used for the per-workspace uniqueness check. */
export const agentNameKey = (name: string): string => name.toLowerCase().replace(/[\s_-]+/g, " ").trim();

/** Reserved after trimming and collapsing separators, and also with every separator removed ("U-s_e r" is still "user"). */
export const isReservedAgentName = (name: string): boolean => {
  const k = agentNameKey(name);
  return RESERVED_AGENT_NAMES.includes(k) || RESERVED_AGENT_NAMES.includes(k.replace(/ /g, ""));
};

export function parseCreateAgent(raw: unknown, providerIds: readonly string[], host: HostResources): Parsed<CreateAgentBody> {
  const o = closedObject(raw, ["name", "providerId", "model", "resources", "profile", "web"]);
  if (typeof o === "string") return { ok: false, error: o };
  const { name, providerId, model, resources, web } = o;
  if (web !== undefined && typeof web !== "boolean") return { ok: false, error: "web must be true or false" };
  const profile = o["profile"] === undefined ? undefined : parseProfile(o["profile"]);
  if (profile && !profile.ok) return profile;
  if (typeof name !== "string" || !AGENT_NAME_PATTERN.test(name) || name.trim() === "") return { ok: false, error: "name must be 1 to 40 letters, digits, spaces, _ or -" };
  if (isReservedAgentName(name)) return { ok: false, error: "that name is reserved" };
  if (typeof providerId !== "string" || !providerIds.includes(providerId)) return { ok: false, error: "unknown providerId" };
  if (model !== undefined && (typeof model !== "string" || model.length < 1 || model.length > 80)) return { ok: false, error: "model must be 1 to 80 characters" };
  let checked: AgentResources | undefined;
  if (resources !== undefined) {
    const r = checkResources(resources, host);
    if (!r.ok) return { ok: false, error: r.error };
    checked = r.value;
  }
  return { ok: true, value: { name, providerId, ...(model !== undefined ? { model } : {}), ...(checked ? { resources: checked } : {}), ...(profile ? { profile: profile.value } : {}), ...(web !== undefined ? { web } : {}) } };
}

/** PATCH /api/agents/:id: closed body, `profile` and/or `web`. */
export function parseUpdateAgent(raw: unknown): Parsed<UpdateAgentBody> {
  const o = closedObject(raw, ["profile", "web"]);
  if (typeof o === "string") return { ok: false, error: o };
  if (o["profile"] === undefined && o["web"] === undefined) return { ok: false, error: "nothing to change: send profile or web" };
  if (o["web"] !== undefined && typeof o["web"] !== "boolean") return { ok: false, error: "web must be true or false" };
  const p = o["profile"] === undefined ? undefined : parseProfile(o["profile"]);
  if (p && !p.ok) return p;
  return { ok: true, value: { ...(p ? { profile: p.value } : {}), ...(o["web"] !== undefined ? { web: o["web"] as boolean } : {}) } };
}

export function parseCreateRoom(raw: unknown): Parsed<CreateRoomBody> {
  const o = closedObject(raw, ["title", "agentIds"]);
  if (typeof o === "string") return { ok: false, error: o };
  const { title, agentIds } = o;
  if (typeof title !== "string" || title.trim().length < 1 || title.length > ROOM_TITLE_MAX || CONTROL_CHARS.test(title)) return { ok: false, error: "title must be 1 to 60 characters, without line breaks or control characters" };
  if (!Array.isArray(agentIds) || agentIds.length > 50 || !agentIds.every(isValidId)) return { ok: false, error: "agentIds must be a list of ids" };
  return { ok: true, value: { title, agentIds: agentIds as string[] } };
}

export function parseAddMember(raw: unknown): Parsed<AddRoomMemberBody> {
  const o = closedObject(raw, ["agentId"]);
  if (typeof o === "string") return { ok: false, error: o };
  if (!isValidId(o["agentId"])) return { ok: false, error: "agentId is not a valid id" };
  return { ok: true, value: { agentId: o["agentId"] } };
}
