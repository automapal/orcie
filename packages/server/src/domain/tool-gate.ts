import type { AuditLog, Clock, ToolContext, ToolHandler } from "../ports.js";
import { GATED, MEMBER_DM_TOOLS } from "./agent-tools.js";

/** Defaults for the tool-call budget (D32; spec 00 rule 9: every number is a default, not a constant of the design). */
export const TOOL_LIMITS = { perTurn: 30, inFlight: 4, rememberPerTurn: 10, perAgentPerMinute: 60, timeoutMs: 10_000, maxArgBytes: 64 * 1024 } as const;
/**
 * Tools that wait for the owner (agent-browser B4): request_browser_help waits up to BROWSER_HELP_WAIT_S for the hand-back, under
 * the agent service's own 120 s limit for a tool call. Every other tool keeps TOOL_LIMITS.timeoutMs.
 */
export const BROWSER_HELP_WAIT_S = 100;
// D63: a file of up to 25 MB crosses to or from the container within the call.
const TOOL_TIMEOUTS: Readonly<Record<string, number>> = { request_browser_help: (BROWSER_HELP_WAIT_S + 10) * 1000, fetch_file: 60_000, share_file: 60_000 };
export type ToolLimits = { -readonly [K in keyof typeof TOOL_LIMITS]: number };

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
/** Why use_approval is refused (lead): so the agent neither retries blindly nor tells the owner the tool is broken. */
export const APPROVAL_TAINTED = "not available while handling untrusted input: an approval can't be used in a turn that handled untrusted content, and one requested from such a turn stays tainted; ask the owner again from a clean turn";
export function createToolGate(deps: { clock: Clock; audit: AuditLog; limits?: Partial<ToolLimits>; /** True while any in-flight turn of the agent handles tainted input (D30). */ agentTainted?: (agentId: string) => boolean }): { begin(ctx: ToolContext): TurnGate } {
  const L: ToolLimits = { ...TOOL_LIMITS, ...deps.limits };
  const windows = new Map<string, number[]>(); // agent -> call times (ms) within the last minute
  return {
    begin(ctx) {
      let ended = false, calls = 0, inFlight = 0, remembers = 0;
      const refuse = (name: string, reason: string): never => {
        deps.audit.record({ kind: "tool.refused", agentId: ctx.agentId, conversationId: ctx.conversationId, detail: `${name.slice(0, 40)}: ${reason}` }, deps.clock.now());
        throw new Error(reason);
      };
      return {
        end: () => { ended = true; },
        wrap: (inner) => async (name, args, io) => {
          if (ended) return refuse(name, "the turn has ended");
          // Agent-wide (D30): one container is shared by an agent's turns and its shell can read another turn's token, so a gated
          // tool is refused while ANY turn of this agent is tainted, not only this one.
          if (GATED.has(name) && !(ctx.memberDm === true && MEMBER_DM_TOOLS.has(name)) && ctx.relaxed !== true && (ctx.tainted || deps.agentTainted?.(ctx.agentId) === true)) return refuse(name, name === "use_approval" ? APPROVAL_TAINTED : "not available while handling untrusted input");
          let size = 0;
          try { size = Buffer.byteLength(JSON.stringify(args ?? null)); } catch { return refuse(name, "arguments are not valid data"); }
          if (size > L.maxArgBytes) return refuse(name, "arguments too large");
          if (inFlight >= L.inFlight) return refuse(name, "too many tool calls at once");
          if (calls >= L.perTurn) return refuse(name, "tool call limit for this turn reached");
          if (name === "remember" && remembers >= L.rememberPerTurn) return refuse(name, "remember limit for this turn reached");
          const now = deps.clock.now().getTime();
          const w = (windows.get(ctx.agentId) ?? []).filter((t) => now - t < 60_000);
          if (w.length >= L.perAgentPerMinute) { windows.set(ctx.agentId, w); return refuse(name, "too many tool calls this minute"); }
          w.push(now); windows.set(ctx.agentId, w);
          calls++; inFlight++; if (name === "remember") remembers++;
          let timer: NodeJS.Timeout | undefined;
          try {
            return await Promise.race([
              inner(name, args, io),
              new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("tool timed out")), TOOL_TIMEOUTS[name] ?? L.timeoutMs); }),
            ]);
          } finally { clearTimeout(timer); inFlight--; }
        },
      };
    },
  };
}
