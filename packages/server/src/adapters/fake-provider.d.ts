import { type AiProvider, type LoginState, type SessionRef, type ToolHandler, type TurnEvent } from "../ports.js";
/** The text of the last "#<seq> <author>: <text>" line of a turn prompt (indented continuation lines belong to it), else the prompt. */
export declare function lastMessageText(prompt: string): string;
/** A scripted reply: plain text, or text plus tool calls made during the turn (test control surface only). */
/**
 * A scripted call with `hold: true` runs as the provider's own tool (like the CLI's Bash): it shows in the stream as running
 * until POST /api/test/release, then ends ok. It does not reach the platform's tool handler.
 */
export type ScriptedReply = string | {
    text?: string;
    tools: Array<{
        name: string;
        args: Record<string, unknown>;
        hold?: true;
        end?: "ok" | "refused" | "error";
    }>;
}
/** P0b: the turn fails, with the provider's "model not found" code or as an ordinary (transient) failure. */
 | {
    fail: "model_not_found" | "transient";
};
/** Scripted provider for CI: no Docker, no token. Replies "echo: <prompt>" and numbers its sessions. */
export declare class FakeProvider implements AiProvider {
    readonly id: string;
    login: LoginState;
    readonly turns: Array<{
        agentId: string;
        sessionRef: SessionRef | undefined;
        prompt: string;
        model: string;
        system?: string;
        sessionOut: string;
        onToolCall?: ToolHandler;
        toolResults: Array<{
            name: string;
            ok: boolean;
            out: string;
        }>;
    }>;
    /** Test control surface (served over HTTP only with the test flag): scripted replies and a gate for the next turn. */
    private scripted;
    private gate;
    private waiting;
    private n;
    script(replies: readonly ScriptedReply[]): void;
    blockNext(): void;
    private holds;
    release(): void;
    reset(): void;
    /** What a scripted "model not found" moves an agent to (P0b). */
    readonly defaultModel = "fake-default";
    constructor(id?: string);
    signIn(): Promise<void>;
    checkLogin(): Promise<LoginState>;
    runTurn(input: {
        agentId: string;
        sessionRef: SessionRef | undefined;
        prompt: string;
        model: string;
        onToolCall?: ToolHandler;
        signal?: AbortSignal;
        system?: string;
        web?: boolean;
        browser?: boolean;
    }): {
        session: Promise<SessionRef>;
        [Symbol.asyncIterator](): AsyncGenerator<TurnEvent, void, unknown>;
    };
}
