import type { AuditLog, Clock, ToolContext, ToolHandler } from "../ports.js";
import { GATED, MEMBER_DM_TOOLS } from "./agent-tools.js";
import { connectorName } from "./activity.js";

/**
 * Defaults for a tool call (D32; spec 00 rule 9: every number is a default, not a constant of the design). Owner #479: no count
 * limits (per turn, in flight, remember, per minute) block an agent's work; only the per-call timeout and argument size stay.
 */
export const TOOL_LIMITS = { timeoutMs: 10_000, maxArgBytes: 64 * 1024 } as const;
/**
 * Tools that wait for the owner (agent-browser B4): request_browser_help waits up to BROWSER_HELP_WAIT_S for the hand-back, under
 * the agent service's own 120 s limit for a tool call. Every other tool keeps TOOL_LIMITS.timeoutMs.
 */
export const BROWSER_HELP_WAIT_S = 100;
// D63: a file of up to 25 MB crosses to or from the container within the call.
const TOOL_TIMEOUTS: Readonly<Record<string, number>> = { request_browser_help: (BROWSER_HELP_WAIT_S + 10) * 1000, fetch_file: 60_000, share_file: 60_000 };
/** #642 slice 2: an owner's remote connector is a third-party server over the network (docs/design/agent-skills-mcp.md §3). */
export const CONNECTOR_TIMEOUT_MS = 60_000;
export type ToolLimits = { -readonly [K in keyof typeof TOOL_LIMITS]: number };

export interface TurnGate {
  /** Wraps the turn's tool handler with the timeout, the argument checks and the ended-turn check. */
  wrap(inner: ToolHandler): ToolHandler;
  /** The turn is over: later calls are refused and audited. */
  end(): void;
}

/**
 * Tool calls (D32): each call times out after 10 s; oversized arguments, a gated tool in a tainted turn, or a call arriving after
 * its turn ended get an error and an audit record. No call counts are limited (owner #479).
 */
/** Why use_approval is refused (lead): so the agent neither retries blindly nor tells the owner the tool is broken. */
export const APPROVAL_TAINTED = "not available while handling untrusted input: an approval can't be used in a turn that handled untrusted content, and one requested from such a turn stays tainted; ask the owner again from a clean turn";
export function createToolGate(deps: { clock: Clock; audit: AuditLog; limits?: Partial<ToolLimits>; /** True while any in-flight turn of the agent handles tainted input (D30). */ agentTainted?: (agentId: string) => boolean;
  /** #1601 §4.3 [automapal-orcie-be-3]: whether a connector name is an installed plugin's id; its tools may run in a tainted turn. */ isPlugin?: (server: string) => boolean }): { begin(ctx: ToolContext): TurnGate } {
  const L: ToolLimits = { ...TOOL_LIMITS, ...deps.limits };
  return {
    begin(ctx) {
      let ended = false;
      const refuse = (name: string, reason: string): never => {
        deps.audit.record({ kind: "tool.refused", agentId: ctx.agentId, conversationId: ctx.conversationId, detail: `${name.slice(0, 64)}: ${reason}` }, deps.clock.now());
        throw new Error(reason);
      };
      return {
        end: () => { ended = true; },
        wrap: (inner) => async (name, args, io) => {
          if (ended) return refuse(name, "the turn has ended");
          // Agent-wide (D30): one container is shared by an agent's turns and its shell can read another turn's token, so a gated
          // tool is refused while ANY turn of this agent is tainted, not only this one.
          if (GATED.has(name) && !(ctx.memberDm === true && MEMBER_DM_TOOLS.has(name)) && ctx.relaxed !== true && (ctx.tainted || deps.agentTainted?.(ctx.agentId) === true)) return refuse(name, name === "use_approval" ? APPROVAL_TAINTED : "not available while handling untrusted input");
          // #642 slice 2 [automapal-orcie-be-3]: a connector tool sends the turn's text to a third party with the owner's secret, so a
          // tainted turn never reaches one, relaxed or not (stricter than GATED: relaxing lifts the taint rule for Orcie's own tools only).
          // #1601 §4.3: a plugin's tool may run in a tainted turn (the plugin already holds what it posted); its tick, who and approval
          // are the guard, and approval is never used in a tainted turn.
          const cn = connectorName(name);
          const conn = cn !== undefined && deps.isPlugin?.(cn.server) !== true;
          if (conn && (ctx.tainted || deps.agentTainted?.(ctx.agentId) === true)) return refuse(name, "not available while handling untrusted input");
          // D91 point 4 [automapal-orcie-be-3]: the room note goes into every later turn of the room, tainted or not, so a tainted turn
          // never writes it, relaxed or not (a web page could otherwise plant a standing instruction).
          if (name === "room_note" && (ctx.tainted || deps.agentTainted?.(ctx.agentId) === true)) return refuse(name, "not available while handling untrusted input");
          let size = 0;
          try { size = Buffer.byteLength(JSON.stringify(args ?? null)); } catch { return refuse(name, "arguments are not valid data"); }
          if (size > L.maxArgBytes) return refuse(name, "arguments too large");
          let timer: NodeJS.Timeout | undefined;
          try {
            return await Promise.race([
              inner(name, args, io),
              new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("tool timed out")), TOOL_TIMEOUTS[name] ?? (conn ? CONNECTOR_TIMEOUT_MS : L.timeoutMs)); }),
            ]);
          } finally { clearTimeout(timer); }
        },
      };
    },
  };
}
