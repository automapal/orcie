import type { ReminderView } from "@orcie/contract";
import type { ActivityLog, AuditLog, Clock, ControlStore, DeliveryStore, MemoryStore, ProviderRegistry, ReminderStore, SessionStore, Store, ToolContext, ToolHandler, TurnLog } from "../ports.js";
import type { AgentContainers } from "./agent-containers.js";
import { type ToolLimits } from "./tool-gate.js";
import { type RedactSecret } from "./redact.js";
/** The provider id of external agents (spec 07.5): no container and no provider; a remote client drives them. */
export declare const EXTERNAL_PROVIDER = "external";
/** Consecutive agent messages without a person before automatic fan-out pauses (spec 01.5). */
export declare const LOOP_LIMITS: {
    readonly room: 12;
    readonly "agent-pair": 10;
    readonly "owner-dm": 25;
};
export interface RouterDeps {
    store: Store;
    delivery: DeliveryStore;
    memory: MemoryStore;
    sessions: SessionStore;
    providers: ProviderRegistry;
    clock: Clock;
    containers?: AgentContainers | undefined;
    /** Builds the tool handler for one turn; its caller (agent and conversation) is fixed by the turn. */
    toolsFor?: ((ctx: ToolContext) => ToolHandler) | undefined;
    audit: AuditLog;
    /** Reminders and promises (U7): open promises go in the memory block; due reminders are delivered by `remind`. */
    reminders?: ReminderStore | undefined;
    /** Pause all (U8): while paused no turn starts and nothing is posted; messages stay unseen until resume. */
    control?: ControlStore | undefined;
    /** The stored activity feed (U11); every live activity item and its end are also written here. */
    activity?: ActivityLog | undefined;
    /** Turns in flight (G4): a turn a restart interrupted is retried at most twice, told it is a retry (02.7, 09.4). */
    turns?: TurnLog | undefined;
    toolLimits?: Partial<ToolLimits>;
    onError?: (e: unknown) => void;
    /** True when the text holds a live external-agent token (QA on 13edcd8): such a post is refused, whoever the agent is. */
    containsLiveToken?: ((text: string) => boolean) | undefined;
    /** Whether agents may use their browser (B2, browser-flag.ts); off unless given, so a stored `browser: true` alone gives nothing. */
    browserAvailable?: boolean | undefined;
    /** P0: true while the agent's AI provider isn't signed in (the server keeps this current); shown as `provider_signed_out`. */
    providerSignedOut?: ((agentId: string) => boolean) | undefined;
    /** V 1b (07.3): the workspace's grantable secrets for this agent's turn; read once as each turn starts. None: nothing to redact. */
    redactionFor?: ((agentId: string) => readonly RedactSecret[]) | undefined;
}
export interface Router {
    /**
     * Start-up (G4, 02.7, 09.4): finds the turns the last process left in flight. Each is retried through the normal scheduler
     * (pause and limits still apply), at most twice; a turn interrupted on its third attempt is given up with a notice.
     */
    recover(): void;
    /** Call for every stored message: decides who is woken, applies the loop guard. */
    onMessage(conversationId: string, m: {
        senderId: string;
        senderRole: "owner" | "member" | "agent" | "system";
        text: string;
    }): void;
    /** An agent posts into a conversation it takes part in (the send tool). */
    post(agentId: string, conversationId: string, text: string, tainted?: boolean): boolean;
    idle(): Promise<void>;
    /**
     * Stop (spec 01.9): cancels the agent's running turns and clears its queued ones. Nothing from a cancelled turn is posted, and its
     * messages stay unseen, so the next turn gets them again. Returns whether anything was running.
     */
    stop(agentId: string): boolean;
    /**
     * "working" while any turn of the agent runs (web-ui design §8.2); else `provider_signed_out` while its provider isn't signed
     * in, paused or not (lead's ruling: the page shows the pause first, from the pause state); else "idle".
     */
    status(agentId: string): "idle" | "working" | "provider_signed_out";
    /** Publishes the agent's current status, for a change the router doesn't see (provider sign-in, pause, resume). */
    publishStatus(agentId: string): void;
    /** The conversations where the agent has a turn running now, sorted; [] when idle. */
    workingIn(agentId: string): string[];
    /** True while any in-flight turn of the agent handles tainted input (D30: taint is agent-wide). */
    agentTainted(agentId: string): boolean;
    /**
     * A reminder is due (spec 03.4): a system line goes into the agent's DM and the agent is woken there with the note. A reminder of
     * a retired or unknown agent is cancelled instead.
     */
    remind(r: ReminderView): void;
    /** Pause all (U8): cancels every running and queued turn of every agent; returns how many turns were cancelled. */
    pauseAll(): number;
    /** After resume: every agent with unseen messages in a conversation it belongs to gets a turn there. */
    resumeAll(): void;
    /**
     * Lay-off in progress (QA review of 6a841b5): no turn of the agent starts and it posts nothing until `release`. Returns false if
     * the agent is already held, so a second lay-off of the same agent is refused.
     */
    hold(agentId: string): boolean;
    /** Ends a hold. The agent gets a turn wherever it has unseen messages (a rolled-back lay-off loses nothing). */
    release(agentId: string): void;
    /** Per-agent pause (spec 06.2): cancels the agent's running and queued turns; returns how many running turns were cancelled. */
    pauseAgent(agentId: string): number;
    /** Wakes the agent once in each conversation with unseen messages (resume, a raised limit, a new day). */
    wakeAgent(agentId: string): void;
    /** Wakes agents a limit stopped once the limit no longer applies (a new UTC day). Call on a timer. */
    tick(): void;
    /** External agents (spec 07.5): the remote client says it is working in a conversation, or stopped. */
    externalWorking(agentId: string, conversationId: string, on: boolean): void;
    /** What stops the agent now: its own pause, or a daily limit (every agent, D42). */
    blocked(agentId: string): "paused" | "tokens" | "actions" | undefined;
}
export declare function createRouter(d: RouterDeps): Router;
/**
 * The server's line at the top of a retried turn (02.7: the agent is told it is a retry). What earlier attempts called is listed
 * by tool and summary, each quoted as data (neutralised like profile fields, one line, capped), so nothing an agent wrote can read
 * as server text.
 */
export declare function retryLine(attempt: number, earlier: ReadonlyArray<{
    tool: string;
    summary: string;
    ok: boolean | null;
}>): string;
