import { GATED } from "./agent-tools.js";
/** Defaults for the tool-call budget (D32; spec 00 rule 9: every number is a default, not a constant of the design). */
export const TOOL_LIMITS = { perTurn: 30, inFlight: 4, rememberPerTurn: 10, perAgentPerMinute: 60, timeoutMs: 10_000, maxArgBytes: 64 * 1024 };
/**
 * Tools that wait for the owner (agent-browser B4): request_browser_help waits up to BROWSER_HELP_WAIT_S for the hand-back, under
 * the agent service's own 120 s limit for a tool call. Every other tool keeps TOOL_LIMITS.timeoutMs.
 */
export const BROWSER_HELP_WAIT_S = 100;
const TOOL_TIMEOUTS = { request_browser_help: (BROWSER_HELP_WAIT_S + 10) * 1000 };
/**
 * Budget for tool calls (D32). Per turn: at most 30 calls, 4 in flight, 10 remember calls. Per agent: 60 calls a minute across
 * all its turns. Each call times out after 10 s. A call beyond a limit, or arriving after its turn ended, gets an error and an
 * audit record; a refused call does not count against the budget twice.
 */
export function createToolGate(deps) {
    const L = { ...TOOL_LIMITS, ...deps.limits };
    const windows = new Map(); // agent -> call times (ms) within the last minute
    return {
        begin(ctx) {
            let ended = false, calls = 0, inFlight = 0, remembers = 0;
            const refuse = (name, reason) => {
                deps.audit.record({ kind: "tool.refused", agentId: ctx.agentId, conversationId: ctx.conversationId, detail: `${name.slice(0, 40)}: ${reason}` }, deps.clock.now());
                throw new Error(reason);
            };
            return {
                end: () => { ended = true; },
                wrap: (inner) => async (name, args) => {
                    if (ended)
                        return refuse(name, "the turn has ended");
                    // Agent-wide (D30): one container is shared by an agent's turns and its shell can read another turn's token, so a gated
                    // tool is refused while ANY turn of this agent is tainted, not only this one.
                    if (GATED.has(name) && (ctx.tainted || deps.agentTainted?.(ctx.agentId) === true))
                        return refuse(name, "not available while handling untrusted input");
                    let size = 0;
                    try {
                        size = Buffer.byteLength(JSON.stringify(args ?? null));
                    }
                    catch {
                        return refuse(name, "arguments are not valid data");
                    }
                    if (size > L.maxArgBytes)
                        return refuse(name, "arguments too large");
                    if (inFlight >= L.inFlight)
                        return refuse(name, "too many tool calls at once");
                    if (calls >= L.perTurn)
                        return refuse(name, "tool call limit for this turn reached");
                    if (name === "remember" && remembers >= L.rememberPerTurn)
                        return refuse(name, "remember limit for this turn reached");
                    const now = deps.clock.now().getTime();
                    const w = (windows.get(ctx.agentId) ?? []).filter((t) => now - t < 60_000);
                    if (w.length >= L.perAgentPerMinute) {
                        windows.set(ctx.agentId, w);
                        return refuse(name, "too many tool calls this minute");
                    }
                    w.push(now);
                    windows.set(ctx.agentId, w);
                    calls++;
                    inFlight++;
                    if (name === "remember")
                        remembers++;
                    let timer;
                    try {
                        return await Promise.race([
                            inner(name, args),
                            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("tool timed out")), TOOL_TIMEOUTS[name] ?? L.timeoutMs); }),
                        ]);
                    }
                    finally {
                        clearTimeout(timer);
                        inFlight--;
                    }
                },
            };
        },
    };
}
