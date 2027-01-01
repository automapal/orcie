// #393: what each agent did in a range, for the Agents overview. GET /api/agents/activity?range=today|7d|30d (owner only).
// Counts only, nothing about what was said. Author: automapal-orcie-be.
import type { UsageRange } from "./usage.js";

export interface AgentActivityRow {
  readonly agentId: string;
  readonly name: string;
  /** A laid-off agent that was still active in the range. */
  readonly retired: boolean;
  /** Messages the agent posted (any conversation). */
  readonly messages: number;
  /** Turns it ran (all people together, from the usage counter). */
  readonly turns: number;
  /** Tool calls: the actions charged to its daily budget. */
  readonly actions: number;
  /** Tasks it finished as done. */
  readonly tasksDone: number;
  /** #407: turns that ended in NO_REPLY (or a dropped acknowledgement) out of replyTurns, counted since the server started (in memory). */
  readonly noReplyTurns: number;
  readonly replyTurns: number;
  /** #407: NO_REPLY share of replyTurns, 0 to 1; null before any turn was counted. */
  readonly noReplyRate: number | null;
  /** #407: runs of agent-only messages (4 or more with no person between) the agent took part in. */
  readonly agentOnlyRuns: number;
  /** Distinct pull requests it opened (links ending /pull/<n> in its posts or task evidence in the range). Q119: each PR counts for one agent only, the first to say it opened it ("opened <url>"), else the first to post it; an agent that only reviewed or quoted it gets none. The code host is not asked. null when it has no code-host link. */
  readonly prsLinked: number | null;
  /** #454: present only when a turn ran on a model other than the one the agent is set to, in the last 24 hours (not the range). `set` and `ran` are model ids; `lastAt` is when it was last audited (once per agent per UTC day). */
  readonly modelMismatch?: { readonly set: string; readonly ran: string; readonly lastAt: string };
}

export interface AgentActivityView {
  readonly range: UsageRange;
  /** First UTC day counted (YYYY-MM-DD); the range runs to now. */
  readonly from: string;
  /** Only agents with something counted (retired ones included), most active first. */
  readonly agents: readonly AgentActivityRow[];
}
