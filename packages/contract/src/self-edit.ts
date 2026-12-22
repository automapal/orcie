// Autonomous mode (spec 06.1, GitHub #576): at autonomy "autonomous" an agent may change its own `instructions` and `skills` and
// keep named markdown runbooks. Everything else in its profile stays owner-only, and the platform enforces that, not the prompt.
import type { AutonomyLevel } from "./autonomy.js";
import { PROFILE_LIMITS } from "./agents.js";

/** The only profile fields an agent may edit itself, at autonomous. Role, description, team, startingMemory, autonomy, budget, resources, tools, secrets and provider are owner-only. */
export const SELF_EDIT_FIELDS = ["instructions", "skills"] as const;
export type SelfEditField = (typeof SELF_EDIT_FIELDS)[number];
export const isSelfEditField = (v: unknown): v is SelfEditField => typeof v === "string" && (SELF_EDIT_FIELDS as readonly string[]).includes(v);

/** Per-field size limit: the profile's own (`PROFILE_LIMITS` still apply to a self-edit). */
export const SELF_EDIT_FIELD_MAX: Readonly<Record<SelfEditField, number>> = { instructions: PROFILE_LIMITS.instructions, skills: PROFILE_LIMITS.skills };

/** Runbooks: at most 20 per agent, 8 KB (UTF-8 bytes) each, names `[a-z0-9-]{1,40}`. Edits beyond `selfEditsPerDay` (UTC day, per agent) are refused. */
export const RUNBOOK_LIMITS = { perAgent: 20, bytes: 8192, nameMax: 40 } as const;
export const SELF_EDIT_LIMITS = { selfEditsPerDay: 10 } as const;
export const RUNBOOK_NAME_RE = /^[a-z0-9-]{1,40}$/;
export const isRunbookName = (v: unknown): v is string => typeof v === "string" && RUNBOOK_NAME_RE.test(v);
export const runbookBytes = (text: string): number => new TextEncoder().encode(text).length;

/** Whether an agent at this level may write its instructions, skills and runbooks. Reading runbooks is allowed at every level. */
export const mayWriteSelf = (level: AutonomyLevel): boolean => level === "autonomous";

/** One edit an agent asks for with `self_update` ({field, value}), `runbook_write` ({name, text}) or `runbook_delete` ({name}). */
export type SelfEdit =
  | { readonly field: SelfEditField; readonly value: string }
  | { readonly runbook: string; readonly value: string | null };

/** A runbook as the agent or owner reads it. */
export interface Runbook { readonly name: string; readonly text: string; readonly bytes: number; readonly updatedAt: string }
/** Listing entry: names go in the agent's system prompt, so this carries no text. */
export interface RunbookSummary { readonly name: string; readonly bytes: number; readonly updatedAt: string }

/**
 * One applied change to an agent's prompt or runbook. `v` counts up per agent from 1 and never repeats; exactly one of `field` and
 * `runbook` is set. `from` and `to` are the whole text before and after; null means the runbook did not exist (created: from null;
 * deleted: to null). A revert is a new version (by "owner", `revertOf` names the version whose text it restored).
 */
export interface ProfileVersion {
  readonly v: number;
  readonly at: string;
  readonly by: "agent" | "owner";
  readonly field?: SelfEditField;
  readonly runbook?: string;
  readonly from: string | null;
  readonly to: string | null;
  readonly revertOf?: number;
}

/** Why an edit was not applied at once: it was made in a turn handling member or other tainted input. */
export type HeldProposalReason = "member_input" | "tainted";
export type HeldProposalState = "held" | "approved" | "rejected";

/**
 * An edit stored instead of applied, because the turn handled member or tainted input (as held tasks, 06.3). Only the owner
 * approves (it then applies as a new version with by "owner") or rejects it. A member's message never rewrites a prompt.
 * `from` is the text at proposal time; approving a proposal whose target has changed since is refused with 409 `proposal_stale`.
 */
export interface HeldProposal {
  readonly id: string;
  readonly agentId: string;
  readonly createdAt: string;
  readonly reason: HeldProposalReason;
  readonly state: HeldProposalState;
  readonly field?: SelfEditField;
  readonly runbook?: string;
  readonly from: string | null;
  readonly to: string | null;
  readonly decidedAt?: string;
}

// Owner routes (owner session that passed 2FA; CSRF on writes; a member gets the same 404 as an unknown route):
//   GET    /api/agents/:id/profile/history          -> { versions: ProfileVersion[] }, newest first.
//   POST   /api/agents/:id/profile/revert {v}       -> { version: ProfileVersion }. Restores the text before version `v` (the `from` of v) for
//                                                      its field or runbook, as a NEW version by "owner" with revertOf v. 404 bad_version for an
//                                                      unknown v; 400 bad_revert for a body that is not exactly {v: positive integer}.
//   GET    /api/agents/:id/runbooks                 -> { runbooks: RunbookSummary[] }, by name.
//   GET    /api/agents/:id/runbooks/:name           -> Runbook; 404 for an unknown name.
//   PUT    /api/agents/:id/runbooks/:name {text}    -> Runbook, applied at once as a version by "owner" (no cap, no taint rule: the owner is the owner).
//                                                      400 bad_runbook (name or body), 413 runbook_too_big, 409 runbook_limit.
//   DELETE /api/agents/:id/runbooks/:name           -> { ok: true }; a version with to null.
//   GET    /api/agents/:id/proposals?state=         -> { proposals: HeldProposal[] }, newest first (default state "held").
//   POST   /api/agents/:id/proposals/:pid/approve {} -> { proposal, version }. Applies the edit as a version by "owner".
//   POST   /api/agents/:id/proposals/:pid/reject {}  -> { proposal }. 409 proposal_decided for one already approved or rejected.
// Setting autonomy to "autonomous" (PUT /api/agents/:id/autonomy) is accepted like supervised: owner, 2FA session, CSRF, audited.
// The old 400 `not_available` refusal is gone. A re-created agent starts at off, with no runbooks and no history.
//
// Agent tools (the agent's own profile and runbooks only; the autonomy level is read at call time, not when the turn started):
//   self_update {field, value}   field "instructions" | "skills" only; any other field is refused `field_not_allowed`. Applied, or held when tainted.
//   runbook_list {}              names and sizes; any level.
//   runbook_read {name}          any level (an agent below autonomous reads its runbooks but cannot write them).
//   runbook_write {name, text}   create or replace. Autonomous only.
//   runbook_delete {name}        Autonomous only.
// A write by an agent below autonomous is refused `autonomy_required`. A write in a turn that handles member or tainted input is not
// applied: it is stored as a HeldProposal and the tool answers `held` with its id. At most `SELF_EDIT_LIMITS.selfEditsPerDay` self-edits
// per agent per UTC day (applied or held both count; refused ones do not); the next is refused `daily_cap` with the reset time.
// Runbook names are listed in the agent's system prompt. PROFILE_LIMITS still apply to instructions and skills.
// Audit kinds: agent.self_edit (applied), agent.self_edit_held, agent.proposal_approve, agent.proposal_reject, agent.profile_revert,
// agent.runbook_write, agent.runbook_delete (owner edits). Each carries the agent, the field or runbook and the version.
// Owner-only stream event: {type: "proposal", agentId, proposal: HeldProposal} on every new or decided proposal.

/** Refusal codes on the routes and tools above, as `{error, code}` (tools: the error text starts with the code). */
export type SelfEditRefusal =
  | "autonomy_required" | "field_not_allowed" | "too_long" | "daily_cap" | "held"
  | "bad_runbook" | "runbook_too_big" | "runbook_limit" | "runbook_missing"
  | "bad_version" | "bad_revert" | "proposal_stale" | "proposal_decided" | "proposal_missing";
