// #1659 slice 1 [automapal-orcie-be-4] (docs/design/d1659-agent-sharing.md §10): agent sharing and room admins, bodies
// only. A share is a set of policy rows `(person|room|workspace, allow, agent.view|agent.talk|agent.execute, agent:A)`
// (§5.1); the API shows them as one row per principal with three cells. Nothing in the server reads these yet (slice 2).
// Names avoid shared-agents.ts (C3 peer shares), which is a different feature.

/** One principal's cells. `see` is agent.view; talk needs see and execute needs talk (§3). */
export interface Grants {
  readonly see: boolean;
  readonly talk: boolean;
  readonly execute: boolean;
}

/** A person or room row of the Sharing panel. */
export type SharingRow = { readonly id: string; readonly name: string } & Grants;

/** `GET /api/agents/:id/sharing`. `peers` are the C3 shares (§8.1), read through their own routes. */
export interface AgentSharing {
  readonly people: readonly SharingRow[];
  readonly rooms: readonly SharingRow[];
  readonly workspace: Grants | null;
  readonly peers: readonly { readonly peerId: string; readonly name: string }[];
  /** false for a room admin, who sees the panel read-only. */
  readonly canEdit: boolean;
}

/** `PUT /api/agents/:id/sharing`: the whole set. Names are the server's; the body carries ids only. */
export interface AgentSharingUpdate {
  readonly people: readonly ({ readonly id: string } & Grants)[];
  readonly rooms: readonly ({ readonly id: string } & Grants)[];
  readonly workspace: Grants | null;
}

/** `GET /api/rooms/:id/admins`. */
export interface RoomAdmin {
  readonly personId: string;
  readonly name: string;
  /** The room's creator: only an owner removes them (409 `creator`). */
  readonly creator: boolean;
}
export interface RoomAdmins {
  readonly admins: readonly RoomAdmin[];
  readonly canManage: boolean;
}

/** `GET /api/agents/shared-with-me`. `rooms` is set when `via` is "room". */
export interface SharedWithMeAgent {
  readonly id: string;
  readonly name: string;
  readonly role: string;
  readonly grants: Grants;
  readonly via: "person" | "workspace" | "room";
  readonly rooms?: readonly string[];
}
export interface SharedWithMe {
  readonly agents: readonly SharedWithMeAgent[];
}

/** §10 error codes besides `bad_request`, `not_found`, `forbidden_perm` and `2fa_setup_required`. */
export const SHARING_ERRORS = {
  /** 403 on adding an agent or member to a room: body `{agents}` or `{members}` lists who is missing a share (§6). */
  agentNotShared: "agent_not_shared",
  /** 403: the agent may only be shared to rooms (§6). */
  agentRoomsOnly: "agent_rooms_only",
  /** 400 on `PUT /api/rooms/:id/admins/:personId` for a viewer. */
  viewerCannotAdmin: "viewer_cannot_admin",
  /** 409 when a non-owner removes the room's creator. */
  creator: "creator",
} as const;

/** Same id rule as ids.ts. */
const ID = /^[A-Za-z0-9_-]{1,64}$/;
/** Room and person rows per PUT; a bound on the body, not a product limit. */
export const SHARING_MAX_ROWS = 500;

export type SharingParse =
  | { readonly ok: true; readonly value: AgentSharingUpdate }
  | { readonly ok: false; readonly error: "bad_request"; readonly reason: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const closed = (o: Record<string, unknown>, keys: readonly string[]) => Object.keys(o).every((k) => keys.includes(k));

function grants(v: unknown, extra: readonly string[]): Grants | string {
  if (!isObj(v) || !closed(v, ["see", "talk", "execute", ...extra])) return "unknown or missing key";
  const { see, talk, execute } = v;
  if (typeof see !== "boolean" || typeof talk !== "boolean" || typeof execute !== "boolean") return "see, talk and execute must be booleans";
  if (talk && !see) return "talk needs see";
  if (execute && !talk) return "execute needs talk";
  return { see, talk, execute };
}

function rows(v: unknown, what: string): ({ id: string } & Grants)[] | string {
  if (!Array.isArray(v) || v.length > SHARING_MAX_ROWS) return `${what} must be an array of at most ${SHARING_MAX_ROWS}`;
  const out: ({ id: string } & Grants)[] = [];
  const seen = new Set<string>();
  for (const r of v) {
    const g = grants(r, ["id"]);
    if (typeof g === "string") return `${what}: ${g}`;
    const id = (r as Record<string, unknown>).id;
    if (typeof id !== "string" || !ID.test(id)) return `${what}: bad id`;
    if (seen.has(id)) return `${what}: duplicate id`;
    seen.add(id);
    out.push({ id, ...g });
  }
  return out;
}

/**
 * The closed `PUT /api/agents/:id/sharing` body (§10): exactly `people`, `rooms`, `workspace`; rows exactly
 * `id, see, talk, execute`. `peers` and `canEdit` are answer-only and refused here. Whether ids exist (404) is the server's.
 */
export function parseAgentSharingUpdate(body: unknown): SharingParse {
  const bad = (reason: string): SharingParse => ({ ok: false, error: "bad_request", reason });
  if (!isObj(body) || !closed(body, ["people", "rooms", "workspace"])) return bad("unknown or missing key");
  if (!("people" in body) || !("rooms" in body) || !("workspace" in body)) return bad("unknown or missing key");
  const people = rows(body.people, "people");
  if (typeof people === "string") return bad(people);
  const rooms = rows(body.rooms, "rooms");
  if (typeof rooms === "string") return bad(rooms);
  let workspace: Grants | null = null;
  if (body.workspace !== null) {
    const g = grants(body.workspace, []);
    if (typeof g === "string") return bad(`workspace: ${g}`);
    workspace = g;
  }
  return { ok: true, value: { people, rooms, workspace } };
}

/** Whether a row's cells add any execute the stored set lacks (that PUT needs the second factor, §5). */
export function addsExecute(before: AgentSharingUpdate, after: AgentSharingUpdate): boolean {
  const had = (list: readonly ({ id: string } & Grants)[], id: string) => list.some((r) => r.id === id && r.execute);
  return after.people.some((r) => r.execute && !had(before.people, r.id))
    || after.rooms.some((r) => r.execute && !had(before.rooms, r.id))
    || (after.workspace?.execute === true && before.workspace?.execute !== true);
}
