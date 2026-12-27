// Autonomy and Pause all (spec 06.1-06.2, web-ui-parity U8, QA's six Pause all tests in #automapal 2026-12-04).

/** Spec 06.1. "autonomous" (spec 06.1, #576) adds changing its own instructions, skills and runbooks (self-edit.ts). Unknown stored values read as "off". */
export type AutonomyLevel = "off" | "supervised" | "autonomous";

/** PUT /api/agents/:id/autonomy, owner only, CSRF. Closed body. A real change is audited (agent.autonomy, from and to); a no-op is not. */
export interface SetAutonomyBody { readonly level: AutonomyLevel }

/**
 * The instance-wide emergency stop. While paused:
 * - every running turn is cancelled as by Stop (nothing from it is posted, typing goes off, agents show idle), within 5 s;
 * - no agent is woken: messages from the owner or members are stored and shown and stay unread for the agents; this covers DMs,
 *   rooms, threads, HR, an agent's send_message, and reminder or timed turns (a due reminder waits);
 * - it survives a restart (stored in the database).
 * On resume, every agent with unseen messages gets a turn, so nothing is lost.
 * Pause all applies to every agent, whatever its autonomy level (lead and QA, 2026-12-04; amends spec 06.2's "above off only").
 */
export interface PauseState {
  readonly paused: boolean;
  /** When it was paused; absent when not paused. */
  readonly since?: string;
}

// GET  /api/pause   owner only -> PauseState.
// POST /api/pause   owner only, CSRF, body {} -> PauseState. One click: no extra code is asked (an emergency stop must not wait).
//                   Pausing an already paused instance is a no-op (200, not audited again).
// POST /api/resume  owner only, CSRF, body {} -> PauseState. Owner sessions have passed 2FA; no agent tool, HR action or member
//                   can reach it (owner-only routes are 404 to members).
// Audit kinds: pause.on, pause.off, agent.autonomy, agent.resources.
// Stream: an owner-only event {type: "pause", paused, since?} on every change, so every open client shows or clears the banner.

/** No refusal codes: every level is accepted (the old 400 `not_available` for "autonomous" is gone, #576). */
export type AutonomyRefusal = never;

export const AUTONOMY_LEVELS: readonly AutonomyLevel[] = ["off", "supervised", "autonomous"];

// Per-agent pause and daily limits (spec 06.2; legacy "Pause and daily limits"). They apply to every agent, autonomy off included
// (D42); changing autonomy never lifts a pause. Pause all is separate and also covers every agent (D41).

export const AGENT_LIMIT_DEFAULTS = { dailyTokens: 5_000_000, dailyActions: 1_000 } as const;
export const AGENT_LIMIT_BOUNDS = { tokensMin: 1_000, tokensMax: 100_000_000, actionsMin: 1, actionsMax: 100_000 } as const;

/**
 * GET /api/agents/:id/limits, owner only (2FA-passed session), and a D125 manager for an agent they manage (#1317; a manager's PUT
 * limits or autonomy may only lower them, else 403 only_lower). `dailyTokens` and `dailyActions` are the owner's own values, null
 * when the default applies. Usage is for the current UTC day; `resetsAt` is the next 00:00 UTC. `overLimit` says which limit
 * stops the agent now (absent when none does).
 */
export interface AgentLimitsView {
  readonly agentId: string;
  readonly autonomy: AutonomyLevel;
  readonly paused: boolean;
  readonly pausedSince?: string;
  readonly dailyTokens: number | null;
  readonly dailyActions: number | null;
  readonly effectiveDailyTokens: number;
  readonly effectiveDailyActions: number;
  readonly usedTokens: number;
  readonly usedActions: number;
  readonly resetsAt: string;
  readonly overLimit?: "tokens" | "actions";
  /** #421: daily limits are not enforced on this server for now; usage is still counted and shown. */
  readonly limitsOff?: true;
}

/**
 * PUT /api/agents/:id/limits, owner only, CSRF. Closed body, at least one field; each a whole number inside AGENT_LIMIT_BOUNDS, or
 * null for the default. A real change is audited once (agent.limits, from -> to); the same values again write nothing. A raised
 * limit wakes the agent where it has unread messages. 400 bad_limits; 404 for an unknown or laid-off agent.
 */
export interface SetAgentLimitsBody { readonly dailyTokens?: number | null; readonly dailyActions?: number | null }

// POST /api/agents/:id/pause  {} owner only, CSRF -> AgentLimitsView. Cancels the agent's running and queued turns (nothing from
//   them is posted, their messages stay unread); while paused nothing wakes it and its posts are refused. Stored, so it survives
//   a restart. Any autonomy level (D42). A repeat is a no-op (not audited). Audited as agent.pause.
// POST /api/agents/:id/resume {} owner only, CSRF -> AgentLimitsView. Wakes the agent once in each conversation with unread
//   messages (reminder notes that came due while paused are among them). Does nothing while Pause all is on, and a global resume
//   never lifts a per-agent pause. Audited as agent.resume.
// Limits: tokens = priced tokens (input + output + 1.25*cacheWrite + 0.1*cacheRead) as reported by the runtime, the estimated
//   fallback (4 characters per token) counted as input; an action is one tool call. At or over a limit no turn starts and one
//   system notice goes to the agent's DM naming the limit and the reset; actions
//   are also checked mid-turn (the turn is cancelled, nothing posted, the message stays unread). A new UTC day, a raised limit or
//   resume wakes the agent. The token check is at turn start only, so a turn can overshoot; the action cap is the reliable one.
// Audit kinds: agent.pause, agent.resume, agent.limits.
export type AgentLimitsRefusal = "bad_limits";
