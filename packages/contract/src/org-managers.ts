// D125: people as managers in the org chart. GET /api/org, POST /api/rooms/:id/agents, PATCH /api/org/agents/:id and POST /api/org/agents are in M1_ROUTES (slices 1 to 4).
// Design: docs/design/d125-people-managers.md. Author: automapal-backend-dev.

/**
 * GET /api/org (approved member). The caller's managed agents only: those whose `managerPerson`, or an ancestor's in the
 * `manager` chain, is the caller. Derived from the org chart on every request. A member who manages nobody gets `{agents: []}`
 * (never a 404), so a manager and a non-manager look alike from outside.
 */
export interface OrgBody { readonly agents: readonly ManagedAgentView[] }

/**
 * One managed agent, as a manager sees it. Never its status or D124 report (owner-only, lead 2026-12-16), profile instructions,
 * sudo, provider, model, resources or anyone else's data. HR, host, external and `sharedRooms: false` agents are never in the list.
 */
export interface ManagedAgentView {
  readonly id: string;
  readonly name: string;
  readonly role: string;
  readonly team: string;
  /** The agent it reports to when that agent is in this list too; "" when it sits at the top of what the caller manages. */
  readonly manager: string;
}

/**
 * PATCH /api/agents/:id {org: {managerPerson}} needs the owner's confirm of the full list it grants (QA), and so does any PATCH that
 * widens what a person manages (`org.manager`, `sharedRooms`): without `confirmAgents`, or with a list that is no longer exact,
 * 409 `manager_confirm` with {@link ManagerConfirm}; repeat with `confirmAgents` = `agents`' ids. A change that only narrows is not asked.
 */
export interface ManagerConfirm {
  readonly code: "manager_confirm";
  /**
   * What the owner confirms (`confirmAgents` = these ids): setting `managerPerson`, the person's full list; any other change that
   * widens someone's reach (moving an agent into a managed chain, `sharedRooms` back on there), the agents gained (QA, lead).
   */
  readonly agents: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  /** Each person whose reach the change widens, with the agent ids they gain. Absent when nobody gains. */
  readonly gains?: ReadonlyArray<{ readonly personId: string; readonly agents: readonly string[] }>;
  /**
   * One chain, never two (lead): the agents in `agents` another person manages now, who loses them on save (`from`, their person
   * id). Absent when none moves.
   */
  readonly moves?: ReadonlyArray<{ readonly id: string; readonly from: string }>;
}

/**
 * POST /api/rooms/:id/agents (approved member, CSRF): a manager adds one of their managed agents to a room they are granted with
 * canSend. 201 with the room's view. 404 for a room not granted to the caller or an agent they don't manage (one answer for both);
 * 409 `archived` or `room_shared` (a C4 room shared with another Orcie); 403 `cannot_send`; 403 `room_members_not_granted`
 * ({@link RoomMembersNotGranted}) when any other human reader of the room can't already DM that agent (owners, the agent's
 * managers and D116 grants can; a viewer never), since it carries the owner's context. The add clears the room's trust (#87).
 * Removing an agent stays owner-only.
 */
export interface ManagerAddAgentBody { readonly agentId: string }
export type ManagerAddAgentRefusal = "archived" | "room_shared" | "cannot_send" | "room_members_not_granted";
/** 403 `room_members_not_granted`: the room's members who would gain the agent, by the names the manager sees in the room. */
export interface RoomMembersNotGranted { readonly code: "room_members_not_granted"; readonly members: readonly string[] }

/** Owner's People list only: what this person manages (derived), and the agents that name them as `managerPerson`. */
export interface PersonManages {
  readonly agents: readonly string[];
  readonly via: readonly string[];
}

/** D125 (owner decision): the profile fields a manager may write on a managed agent. Closed body; anything else is 400. */
export interface ManagerProfilePatch {
  readonly role?: string;
  readonly description?: string;
  readonly skills?: string;
  readonly startingMemory?: string;
  readonly instructions?: string;
  readonly team?: string;
}

/**
 * PATCH /api/org/agents/:id (approved member, CSRF): edit a managed agent's profile; 200 with its ManagedAgentView, 404 for any agent
 * the caller doesn't manage. POST /api/org/agents: hire into the caller's own chain; 201 with its ManagedAgentView. The new agent
 * gets the owner's default provider, model and resources, with web, browser and sudo off and no grants. It counts against the
 * owner's hire limits (409 `agent_limit`, 429 `hire_rate`), and one manager may have at most 5 active hires of their own (409
 * `manager_hire_limit`); a read-only member gets 403 `cannot_send`. Text a manager writes is member text: quoted as data and
 * tainting every turn of the agent.
 */
export interface ManagerHireBody extends ManagerProfilePatch {
  readonly name: string;
  /** "me": the new agent reports to the caller (`managerPerson`); otherwise the id of an agent the caller manages (`manager`). */
  readonly reportsTo: string;
}

/** Owner's agent view only: who last wrote each profile field that isn't the owner's (a member's person id). Absent when all are the owner's. */
export type ProfileBy = Partial<Record<"role" | "description" | "skills" | "startingMemory" | "instructions" | "team", string>>;
