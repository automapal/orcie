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
  /** Distinct pull requests it linked (opened, reviewed or mentioned; the code host is not asked who authored them): links ending /pull/<n> in its posts or task evidence. null when it has no code-host link. */
  readonly prsLinked: number | null;
}

export interface AgentActivityView {
  readonly range: UsageRange;
  /** First UTC day counted (YYYY-MM-DD); the range runs to now. */
  readonly from: string;
  /** Only agents with something counted (retired ones included), most active first. */
  readonly agents: readonly AgentActivityRow[];
}
