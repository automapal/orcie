import type { Clock, MemoryStore, ReminderStore, ToolContext, ToolHandler } from "../ports.js";
import type { VaultTools } from "./vault-tools.js";
/** Tools refused during a tainted turn (spec 04.5): they read or write the owner's private memory and conversations. */
export declare const GATED: ReadonlySet<string>;
/** B4: asks the owner to take over the agent's browser and waits for the hand-back; see server.ts. */
export type BrowserHelp = (ctx: ToolContext, reason: string) => Promise<string>;
/** When a reminder is due: exactly one of `in` ("20m", "2h", "1d") or `at` (ISO UTC), 1 minute to 14 days ahead. */
export declare function reminderDue(a: Record<string, unknown>, now: Date): Date;
/** Requests for input and approvals (spec 05.2, G1): ask_owner, check_request, use_approval. Never gated by taint. */
export interface RequestTools {
    call(ctx: ToolContext, name: "ask_owner" | "check_request" | "use_approval", args: unknown): string;
}
/** HR's tools (spec 02.3): the platform decides who may use them; see domain/hiring.ts. */
export interface HiringTools {
    call(ctx: ToolContext, name: "hire_agent" | "create_room", args: unknown): string | Promise<string>;
}
/**
 * Executes the agent's tool calls (D29 allowlist, default deny). The caller is fixed by the running turn, never by an argument,
 * so an agent can only reach its own notes and its own conversations. Unknown tools and extra arguments are refused.
 */
export declare function createToolHandlers(memory: MemoryStore, clock: Clock, send?: (agentId: string, conversationId: string, text: string, tainted: boolean) => boolean, hiring?: HiringTools, reminders?: ReminderStore, browserHelp?: BrowserHelp, requests?: RequestTools, vault?: VaultTools): (ctx: ToolContext) => ToolHandler;
