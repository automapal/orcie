// Pure body parsing for agents and rooms. Closed bodies; no I/O.
import { AGENT_NAME_PATTERN, ROOM_TITLE_MAX, ROOM_PURPOSE_MAX, ROOM_NOTE_MAX, isValidId, type AddRoomMemberBody, type AddRoomPersonBody, type AgentResources, type CreateAgentBody, type CreateRoomBody, type ReplyMode, type UpdateRoomBody, type UpdateAgentBody, type AgentOrg, ORG_LIMITS } from "@orcie/contract";
import type { Parsed } from "./messages.js";
import { parseProfile } from "./profile.js";
import { parseRoomPolicy } from "./room-policy.js";
import { checkResources, type HostResources } from "./resources.js";

/** Control characters, line and paragraph separators and bidi marks: never allowed in a title. */
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
/** D91 point 4: a room note may have line breaks (one instruction a line); every other CONTROL_CHARS character is refused. */
const NOTE_CONTROL_CHARS = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
/** D91 point 4: a room note as stored: CRLF made LF, each line's trailing spaces and the whole note trimmed. */
export function cleanRoomNote(raw: string): string {
  return raw.replace(/\r\n?/g, "\n").split("\n").map((l) => l.trimEnd()).join("\n").trim();
}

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

/**
 * `allowHost` (D114): only the owner's own POST /api/agents may send `host` ("Run on this Mac"); HR's hire tool never does, so for
 * it `host` is an unknown field and refused.
 */
export function parseCreateAgent(raw: unknown, providerIds: readonly string[], host: HostResources, o2: { allowHost?: boolean } = {}): Parsed<CreateAgentBody> {
  const o = closedObject(raw, ["name", "providerId", "model", "resources", "profile", "web", "browser", ...(o2.allowHost === true ? ["host"] : [])]);
  if (typeof o === "string") return { ok: false, error: o };
  const { name, providerId, model, resources, web, browser } = o;
  let hostFolder: string | undefined;
  if (o["host"] !== undefined) {
    const h = closedObject(o["host"], ["folder"]);
    if (typeof h === "string") return { ok: false, error: `host: ${h}` };
    if (typeof h["folder"] !== "string" || h["folder"].length < 1 || h["folder"].length > 1024 || /[\0-\x1f]/.test(h["folder"])) return { ok: false, error: "host.folder must be a path of 1 to 1024 characters", code: "folder_not_absolute" };
    if (providerId !== "claude") return { ok: false, error: "a host agent runs Claude Code: providerId must be claude", code: "host_claude_only" };
    if (resources !== undefined || web !== undefined || browser !== undefined) return { ok: false, error: "a host agent has no container: send no resources, web or browser", code: "host_no_container_options" };
    hostFolder = h["folder"];
  }
  if (web !== undefined && typeof web !== "boolean") return { ok: false, error: "web must be true or false" };
  if (browser !== undefined && typeof browser !== "boolean") return { ok: false, error: "browser must be true or false" };
  if (browser === true && web === false) return { ok: false, error: "the browser needs web access on", code: "needs_web" };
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
  return { ok: true, value: { name, providerId, ...(model !== undefined ? { model } : {}), ...(checked ? { resources: checked } : {}), ...(profile ? { profile: profile.value } : {}), ...(web !== undefined ? { web } : {}), ...(browser !== undefined ? { browser } : {}), ...(hostFolder !== undefined ? { host: { folder: hostFolder } } : {}) } };
}

/** PATCH /api/agents/:id: closed body, `profile` and/or `web`. */
export function parseUpdateAgent(raw: unknown): Parsed<UpdateAgentBody> {
  const o = closedObject(raw, ["profile", "web", "org", "browser", "sharedRooms", "confirmLeave", "confirmAgents", "confirmScope"]);
  if (typeof o === "string") return { ok: false, error: o };
  if (o["profile"] === undefined && o["web"] === undefined && o["org"] === undefined && o["browser"] === undefined && o["sharedRooms"] === undefined) return { ok: false, error: "nothing to change: send profile, org, web, browser or sharedRooms" };
  if (o["sharedRooms"] !== undefined && typeof o["sharedRooms"] !== "boolean") return { ok: false, error: "sharedRooms must be true or false" };
  if (o["confirmLeave"] !== undefined && (o["confirmLeave"] !== true || o["sharedRooms"] !== false)) return { ok: false, error: "confirmLeave is only true, with sharedRooms false" };
  // D125: confirmAgents goes with a change that can widen what a person manages (the 409 manager_confirm list the owner saw).
  const confirm = o["confirmAgents"];
  if (confirm !== undefined && (!Array.isArray(confirm) || confirm.length > 500 || !confirm.every(isValidId))) return { ok: false, error: "confirmAgents must be a list of agent ids" };
  // D153: confirmScope goes with an org change that puts agents in a scoped owner's reach (the 409 scope_confirm list).
  const confirmScope = o["confirmScope"];
  if (confirmScope !== undefined && (!Array.isArray(confirmScope) || confirmScope.length > 500 || !confirmScope.every(isValidId))) return { ok: false, error: "confirmScope must be a list of agent ids" };
  if (o["browser"] !== undefined && typeof o["browser"] !== "boolean") return { ok: false, error: "browser must be true or false" };
  if (o["browser"] === true && o["web"] === false) return { ok: false, error: "the browser needs web access on", code: "needs_web" };
  let org: Partial<AgentOrg> | undefined;
  if (o["org"] !== undefined) {
    const g = closedObject(o["org"], ["team", "manager", "responsibilities", "managerPerson"]);
    if (typeof g === "string") return { ok: false, error: `org: ${g}` };
    const out: { -readonly [K in keyof AgentOrg]?: string } = {};
    for (const [k, v] of Object.entries(g)) {
      if (typeof v !== "string") return { ok: false, error: `org.${k} must be text` };
      if (k === "manager" && v !== "" && !isValidId(v)) return { ok: false, error: "org.manager must be an agent id or empty", code: "bad_manager" };
      if (k === "managerPerson" && v !== "" && !isValidId(v)) return { ok: false, error: "org.managerPerson must be a person id or empty", code: "bad_manager_person" };
      const max = k === "team" ? ORG_LIMITS.team : k === "responsibilities" ? ORG_LIMITS.responsibilities : 64;
      if ([...v].length > max) return { ok: false, error: `org.${k} must be at most ${max} characters` };
      if (k !== "manager" && k !== "managerPerson" && CONTROL_CHARS.test(v.replace(/\n/g, ""))) return { ok: false, error: `org.${k} has control characters` };
      out[k as keyof AgentOrg] = v;
    }
    // D125: an agent reports to one agent, to one person, or to the owner.
    if (out.manager && out.managerPerson) return { ok: false, error: "an agent reports to an agent or to a person, not both", code: "bad_manager_person" };
    org = out;
  }
  if (confirm !== undefined && org === undefined && o["sharedRooms"] === undefined) return { ok: false, error: "confirmAgents goes with an org or sharedRooms change", code: "bad_manager_person" };
  if (confirmScope !== undefined && org === undefined) return { ok: false, error: "confirmScope goes with an org change" };
  if (o["web"] !== undefined && typeof o["web"] !== "boolean") return { ok: false, error: "web must be true or false" };
  const p = o["profile"] === undefined ? undefined : parseProfile(o["profile"]);
  if (p && !p.ok) return p;
  return { ok: true, value: { ...(p ? { profile: p.value } : {}), ...(org ? { org } : {}), ...(o["web"] !== undefined ? { web: o["web"] as boolean } : {}), ...(o["browser"] !== undefined ? { browser: o["browser"] as boolean } : {}), ...(o["sharedRooms"] !== undefined ? { sharedRooms: o["sharedRooms"] as boolean } : {}), ...(o["confirmLeave"] === true ? { confirmLeave: true as const } : {}), ...(confirm !== undefined ? { confirmAgents: [...new Set(confirm as string[])] } : {}), ...(confirmScope !== undefined ? { confirmScope: [...new Set(confirmScope as string[])] } : {}) } };
}

const badTitle = (title: unknown) => typeof title !== "string" || title.trim().length < 1 || title.length > ROOM_TITLE_MAX || CONTROL_CHARS.test(title);
const TITLE_ERROR = "title must be 1 to 60 characters, without line breaks or control characters";
const isReplyMode = (v: unknown): v is ReplyMode => v === "parallel" || v === "sequential";

export function parseCreateRoom(raw: unknown): Parsed<CreateRoomBody> {
  const o = closedObject(raw, ["title", "agentIds", "replyMode", "connectorConsent"]);
  if (typeof o === "string") return { ok: false, error: o };
  const { title, agentIds, replyMode, connectorConsent } = o;
  if (badTitle(title)) return { ok: false, error: TITLE_ERROR };
  if (!Array.isArray(agentIds) || agentIds.length > 50 || !agentIds.every(isValidId)) return { ok: false, error: "agentIds must be a list of ids" };
  if (replyMode !== undefined && !isReplyMode(replyMode)) return { ok: false, error: 'replyMode must be "parallel" or "sequential"' };
  if (connectorConsent !== undefined && (!Array.isArray(connectorConsent) || !connectorConsent.every((c) => isValidId(c) && (agentIds as unknown[]).includes(c)))) return { ok: false, error: "connectorConsent must list agent ids from agentIds" };
  return { ok: true, value: { title: title as string, agentIds: agentIds as string[], ...(replyMode !== undefined ? { replyMode } : {}), ...(connectorConsent !== undefined ? { connectorConsent: connectorConsent as string[] } : {}) } };
}

/** PATCH /api/rooms/:id: closed body with at least one field. */
export function parseUpdateRoom(raw: unknown): Parsed<UpdateRoomBody> {
  const o = closedObject(raw, ["title", "purpose", "replyMode", "archived", "ownerFacing", "note", "policy"]);
  if (typeof o === "string") return { ok: false, error: o };
  const { title, purpose, replyMode, archived, ownerFacing, note } = o;
  if (title === undefined && purpose === undefined && replyMode === undefined && archived === undefined && ownerFacing === undefined && note === undefined && o["policy"] === undefined) return { ok: false, error: "give at least one of title, purpose, replyMode, archived, ownerFacing, note, policy" };
  // byo-agents §9.5 [automapal-orcie-be-4]: the room policy, closed (parseRoomPolicy); it replaces the stored one whole.
  const policy = o["policy"] === undefined ? undefined : parseRoomPolicy(o["policy"]);
  if (policy !== undefined && !policy.ok) return policy;
  if (note !== undefined && (typeof note !== "string" || NOTE_CONTROL_CHARS.test(note.replace(/\r\n?/g, "\n")) || [...cleanRoomNote(note)].length > ROOM_NOTE_MAX)) return { ok: false, error: `note must be at most ${ROOM_NOTE_MAX} characters, without control characters other than line breaks` };
  if (purpose !== undefined && (typeof purpose !== "string" || [...purpose.trim()].length > ROOM_PURPOSE_MAX || CONTROL_CHARS.test(purpose))) return { ok: false, error: `purpose must be at most ${ROOM_PURPOSE_MAX} characters, without line breaks or control characters` };
  if (ownerFacing !== undefined && ownerFacing !== null && !isValidId(ownerFacing)) return { ok: false, error: "ownerFacing must be an agent id or null" };
  if (title !== undefined && badTitle(title)) return { ok: false, error: TITLE_ERROR };
  if (replyMode !== undefined && !isReplyMode(replyMode)) return { ok: false, error: 'replyMode must be "parallel" or "sequential"' };
  if (archived !== undefined && typeof archived !== "boolean") return { ok: false, error: "archived must be true or false" };
  return { ok: true, value: { ...(title !== undefined ? { title: title as string } : {}), ...(purpose !== undefined ? { purpose: (purpose as string).trim() } : {}), ...(replyMode !== undefined ? { replyMode } : {}), ...(archived !== undefined ? { archived } : {}), ...(ownerFacing !== undefined ? { ownerFacing: ownerFacing as string | null } : {}), ...(note !== undefined ? { note: cleanRoomNote(note as string) } : {}), ...(policy !== undefined ? { policy: policy.value } : {}) } };
}

export function parseAddMember(raw: unknown): Parsed<AddRoomMemberBody | AddRoomPersonBody> {
  // #1659 slice 3 [automapal-orcie-be-4] (d1659 §6): `{personId}` adds a person to the room.
  if (raw !== null && typeof raw === "object" && !Array.isArray(raw) && "personId" in raw) {
    const p = closedObject(raw, ["personId"]);
    if (typeof p === "string") return { ok: false, error: p };
    if (!isValidId(p["personId"])) return { ok: false, error: "personId is not a valid id" };
    return { ok: true, value: { personId: p["personId"] } };
  }
  const o = closedObject(raw, ["agentId", "consent"]);
  if (typeof o === "string") return { ok: false, error: o };
  if (!isValidId(o["agentId"])) return { ok: false, error: "agentId is not a valid id" };
  if (o["consent"] !== undefined && o["consent"] !== true) return { ok: false, error: "consent must be true" };
  return { ok: true, value: { agentId: o["agentId"], ...(o["consent"] === true ? { consent: true as const } : {}) } };
}
