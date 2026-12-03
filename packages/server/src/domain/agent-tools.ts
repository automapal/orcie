import type { Clock, MemoryStore, ToolContext, ToolHandler } from "../ports.js";
import { isValidId } from "@orcie/contract";
import { flatten, line, neutralize, QUOTED_DATA_HEADER } from "./memory-block.js";


/** Tools refused during a tainted turn (spec 04.5): they read or write the owner's private memory and conversations. */
export const GATED: ReadonlySet<string> = new Set(["remember", "recall", "read_room", "hire_agent", "create_room"]);

/** HR's tools (spec 02.3): the platform decides who may use them; see domain/hiring.ts. */
export interface HiringTools {
  call(ctx: ToolContext, name: "hire_agent" | "create_room", args: unknown): string;
}

const obj = (v: unknown, keys: readonly string[]): Record<string, unknown> => {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error("arguments must be an object");
  for (const k of Object.keys(v)) if (!keys.includes(k)) throw new Error(`unexpected argument: ${k.slice(0, 40)}`);
  return v as Record<string, unknown>;
};
const text = (v: unknown, what: string, max: number): string => {
  if (typeof v !== "string" || v.trim() === "" || v.length > max) throw new Error(`${what} must be a non-empty string of at most ${max} characters`);
  return v;
};
const count = (v: unknown, def: number, max: number): number => {
  if (v === undefined) return def;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > max) throw new Error(`limit must be a whole number from 1 to ${max}`);
  return v;
};

/**
 * Executes the agent's tool calls (D29 allowlist, default deny). The caller is fixed by the running turn, never by an argument,
 * so an agent can only reach its own notes and its own conversations. Unknown tools and extra arguments are refused.
 */
export function createToolHandlers(memory: MemoryStore, clock: Clock, send?: (agentId: string, conversationId: string, text: string, tainted: boolean) => boolean, hiring?: HiringTools): (ctx: ToolContext) => ToolHandler {
  return (ctx) => async (name, args) => {
    // Defence in depth (D30): the gate already refuses these while any turn of the agent is tainted; refuse here too.
    if (ctx.tainted && GATED.has(name)) throw new Error("not available while handling untrusted input");
    switch (name) {
      case "remember": {
        const a = obj(args, ["text"]);
        return memory.remember(ctx.agentId, text(a["text"], "text", 2000), clock.now()) ? "saved" : (() => { throw new Error("could not save"); })();
      }
      case "recall": {
        const a = obj(args, ["query", "limit"]);
        const r = memory.recall(ctx.agentId, text(a["query"], "query", 200), count(a["limit"], 5, 20));
        const out = [...r.notes.map((n) => `note: ${neutralize(flatten(n))}`), ...r.messages.map(line)];
        return out.length ? `${QUOTED_DATA_HEADER}\n${out.join("\n")}` : "nothing found";
      }
      case "read_room": {
        const a = obj(args, ["conversationId", "limit"]);
        const id = a["conversationId"];
        const msgs = isValidId(id) ? memory.readRoom(ctx.agentId, id, count(a["limit"], 20, 50)) : undefined;
        if (!msgs) throw new Error("not a conversation you are part of"); // same answer for unknown and for not yours
        return msgs.length ? `${QUOTED_DATA_HEADER}\n${msgs.map(line).join("\n")}` : "no messages";
      }
      case "send_message": {
        // Async, fire and forget: to the agent's own owner DM or to a room it is in. Same refusal for "unknown" and "not yours".
        const a = obj(args, ["conversationId", "text"]);
        const id = a["conversationId"]; const body = text(a["text"], "text", 8000);
        const ok = send !== undefined && isValidId(id) && memory.conversationIds(ctx.agentId).includes(id) && send(ctx.agentId, id, body, ctx.tainted);
        if (!ok) throw new Error("not a conversation you are part of");
        return "sent";
      }
      case "hire_agent":
      case "create_room":
        if (!hiring) throw new Error("unknown tool");
        return hiring.call(ctx, name, args);
      default:
        throw new Error("unknown tool");
    }
  };
}
