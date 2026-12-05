import type { AuditLog, Clock, ToolContext, ToolHandler } from "../ports.js";
/** Defaults for the tool-call budget (D32; spec 00 rule 9: every number is a default, not a constant of the design). */
export declare const TOOL_LIMITS: {
    readonly perTurn: 30;
    readonly inFlight: 4;
    readonly rememberPerTurn: 10;
    readonly perAgentPerMinute: 60;
    readonly timeoutMs: 10000;
    readonly maxArgBytes: number;
};
/**
 * Tools that wait for the owner (agent-browser B4): request_browser_help waits up to BROWSER_HELP_WAIT_S for the hand-back, under
 * the agent service's own 120 s limit for a tool call. Every other tool keeps TOOL_LIMITS.timeoutMs.
 */
export declare const BROWSER_HELP_WAIT_S = 100;
export type ToolLimits = {
    -readonly [K in keyof typeof TOOL_LIMITS]: number;
};
export interface TurnGate {
    /** Wraps the turn's tool handler with the budget, the timeout and the ended-turn check. */
    wrap(inner: ToolHandler): ToolHandler;
    /** The turn is over: later calls are refused and audited. */
    end(): void;
}
/**
 * Budget for tool calls (D32). Per turn: at most 30 calls, 4 in flight, 10 remember calls. Per agent: 60 calls a minute across
 * all its turns. Each call times out after 10 s. A call beyond a limit, or arriving after its turn ended, gets an error and an
 * audit record; a refused call does not count against the budget twice.
 */
export declare function createToolGate(deps: {
    clock: Clock;
    audit: AuditLog;
    limits?: Partial<ToolLimits>; /** True while any in-flight turn of the agent handles tainted input (D30). */
    agentTainted?: (agentId: string) => boolean;
}): {
    begin(ctx: ToolContext): TurnGate;
};
