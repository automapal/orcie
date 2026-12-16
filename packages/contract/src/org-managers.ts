// D125: people as managers in the org chart. Shapes only; no route below exists until the code PR adds it to M1_ROUTES.
// Design: docs/design/d125-people-managers.md. Author: automapal-backend-dev.
import type { AgentReport } from "./agents.js";
import type { AgentStatus } from "./events.js";

/**
 * GET /api/org (approved member). The caller's managed agents only: those whose `managerPerson`, or an ancestor's in the
 * `manager` chain, is the caller. Derived from the org chart on every request. A member who manages nobody gets `{agents: []}`
 * (never a 404), so a manager and a non-manager look alike from outside.
 */
export interface OrgBody { readonly agents: readonly ManagedAgentView[] }

/** One managed agent, as a manager sees it. Never the profile instructions, sudo, provider, model, resources or anyone else's data. */
export interface ManagedAgentView {
  readonly id: string;
  readonly name: string;
  readonly role: string;
  readonly team: string;
  /** The agent it reports to when that agent is in this list too; "" when it sits at the top of what the caller manages. */
  readonly manager: string;
  /** The same status the owner's list shows. */
  readonly status: AgentStatus;
  /** D124's latest report (plain text, cleaned as cleanReportText does), when there is one. */
  readonly report?: AgentReport;
}

/**
 * POST /api/rooms/:id/agents (approved member, CSRF): a manager adds one of their managed agents to a room they are granted with
 * canSend. 201 with the room's view. 404 for a room not granted to the caller or an agent they don't manage (one answer for both);
 * 409 `archived` or `room_shared` (a C4 room shared with another Orcie); 403 `cannot_send`. Removing an agent stays owner-only.
 */
export interface ManagerAddAgentBody { readonly agentId: string }
export type ManagerAddAgentRefusal = "archived" | "room_shared" | "cannot_send";

/** Owner's People list only: what this person manages (derived), and the agents that name them as `managerPerson`. */
export interface PersonManages {
  readonly agents: readonly string[];
  readonly via: readonly string[];
}
