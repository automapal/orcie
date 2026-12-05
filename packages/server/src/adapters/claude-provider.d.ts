import { type ModelLimiter, type ModelRules } from "./model-proxy.js";
import { type AiProvider, type ContainerRuntime, type CredentialStore } from "../ports.js";
export declare const CLAUDE_PROVIDER_ID = "claude";
/** One NDJSON line from a container is at most this long; longer aborts the turn (D32). */
export declare const MAX_LINE_BYTES: number;
/** What a session id looks like; anything else from a container is refused (D32). */
export declare const SESSION_ID: RegExp;
/**
 * A pasted token, from the terminal or the page (D59): ASCII whitespace removed, then the contract's CLAUDE_TOKEN_PATTERN, the
 * same check on both. Undefined when it isn't one; the input is never echoed. Its alphabet can't break the environment file.
 */
export declare const cleanPastedToken: (raw: string) => string | undefined;
/** D59: the page's pasted-token sign-in and sign-out for Claude (PUT / DELETE /api/providers/claude), on the server's store. */
export declare function claudeProviderKeys(credentials: CredentialStore): {
    check: (raw: string) => string | undefined;
    /** Stores an already checked token (cleanPastedToken). */
    paste: (token: string) => void;
    remove: () => boolean;
    kind: () => undefined;
};
/** Pulls the long-lived subscription token out of the CLI's sign-in output. */
export declare const extractToken: (output: string) => string | undefined;
export interface ClaudeProviderOptions {
    runtime: ContainerRuntime;
    credentials: CredentialStore;
    /** The agent's own platform token, which the service in its container checks on every turn. */
    agentToken(agentId: string): string | undefined;
    fetch?: typeof fetch;
    /** Runs the CLI's interactive sign-in and returns what it printed. Injectable for tests. */
    runSignIn?(): Promise<string>;
    /** Fallback when the sign-in tool's output holds no recognisable token (or the tool is missing): asks the owner to paste it. */
    askToken?(): Promise<string | undefined>;
    /** D46: every model call an agent makes through the server, and every refusal (no headers, ever). */
    modelAudit?(agentId: string, detail: string): void;
    /** D46: the provider's API host; a test points it at a fake. */
    modelUpstream?: string;
}
export declare function createClaudeProvider(opts: ClaudeProviderOptions): AiProvider;
type TurnInput = Parameters<AiProvider["runTurn"]>[0];
/** What a turn in an agent container needs; shared by every provider whose CLI runs behind our agent service (Claude, Codex). */
export interface ContainerTurnDeps {
    providerId: string;
    runtime: ContainerRuntime;
    agentToken(agentId: string): string | undefined;
    fetch: typeof fetch;
    /** Per agent, across all its turns. */
    limiter: ModelLimiter;
    /** The stored credential, per model call; may refresh it first (ChatGPT sign-in). */
    credential(): string | undefined | Promise<string | undefined>;
    rules: ModelRules;
    modelAudit?(agentId: string, detail: string): void;
    /** D61: how long the /turn stream may go without a byte (tests shorten it). */
    idleMs?: number;
}
/**
 * D61: the agent service sends a ping line every 30 s, so a live turn is never quiet for long; a stream with nothing for this
 * long (a hung or dead container) ends the turn with TURN_QUIET_ERROR. Node's fetch has its own 5-minute body timeout, which
 * cut long quiet turns ("terminated") before the ping existed; this shorter limit always fires first.
 */
export declare const TURN_IDLE_MS = 120000;
export declare const TURN_QUIET_ERROR = "the agent stopped responding (nothing for 2 minutes)";
/** One turn: POST /turn to the agent's service, then its NDJSON lines (text, tools, usage, tool calls, D46 model calls). */
export declare function runContainerTurn(t: ContainerTurnDeps, input: TurnInput): ReturnType<AiProvider["runTurn"]>;
export {};
