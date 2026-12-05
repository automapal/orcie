/** One line of the agent service's turn stream (newline-delimited JSON). */
export type TurnLine = {
    type: "toolcall";
    id: string;
    name: string;
    args: unknown;
} | {
    type: "session";
    id: string;
} | {
    type: "text";
    text: string;
}
/** `host`: for WebFetch, the page's host name only; the URL itself never leaves the container in a turn line. */
 | {
    type: "tool";
    name: string;
    summary: string;
    host?: string;
    id?: string;
}
/**
 * How a tool call from the stream ended (`id` from its `tool` line). `refused`: the CLI's permissions or the platform's hook
 * refused it; `error`: the tool ran and failed. Only those words, never the result's own text.
 */
 | {
    type: "tool_end";
    id: string;
    ok: boolean;
    reason?: "refused" | "error";
} | {
    type: "usage";
    inputTokens: number;
    outputTokens: number;
}
/** `code` only from the provider's own structured error field, never from message text (P0b). */
 | {
    type: "error";
    message: string;
    code?: "model_not_found";
};
export declare const validModel: (m: unknown) => m is string;
export declare const validSession: (s: unknown) => s is string;
/** The host name of an http(s) URL, or undefined. */
export declare function hostOf(url: unknown): string | undefined;
/** Maps one line of the Claude CLI's stream-json output to turn lines. Unknown shapes give nothing. */
export declare function parseClaudeLine(line: string): TurnLine[];
/**
 * Tools an agent may use in a headless turn (D29, default deny): the built-in file and shell tools it needs inside its own
 * container, plus the platform's MCP tools by exact name. Anything else is refused. Never a bypass or skip-permissions flag.
 */
export declare const ALLOWED_TOOLS: readonly string[];
/** The CLI's web tools, added to the allowlist only for an agent whose profile has web on (agent-browser B1). */
export declare const WEB_TOOLS: readonly string[];
/** The browser MCP server (agent-browser B2): only for an agent with its browser on; the whole server is denied otherwise. */
export declare const BROWSER_SERVER = "mcp__browser";
/**
 * Its tools, by name (backend on 6709669): never a prefix. Not browser_run_code_unsafe (code in the MCP server's process,
 * RCE-equivalent), browser_file_upload or browser_drop (they send files from the sidecar to a page). The sidecar's bridge
 * enforces the same list (packages/browser/src/main.mjs BROWSER_TOOLS).
 */
export declare const BROWSER_TOOLS: readonly string[];
/** Always denied by name, even with the browser on. */
export declare const BROWSER_DENIED: readonly string[];
export declare const isBrowserTool: (tool: string) => boolean;
export declare const BROWSER_PIPE_PATH = "/app/dist/browser-pipe.js";
/** How the MCP tool process reaches this service during one turn (loopback inside the container, a per-turn token). */
export interface ToolAccess {
    url: string;
    token: string;
}
/**
 * How the CLI's PreToolUse and PostToolUse hooks (managed settings, D39) reach this service during one turn: the port and a
 * per-turn hook token, in the CLI's environment. `onPid` and `onToolResult` tell the service the CLI's pid (kept by the sweep)
 * and when an allowed call's tool_result appeared in the stream (it counts as finished).
 */
export interface HookAccess {
    port: number;
    token: string;
    onPid?: (pid: number) => void;
    onToolResult?: (id: string) => void;
}
/** D46: where the CLI sends its model calls (the agent service's tunnel) and the per-turn key it uses there. Never a real key. */
/** D46: the turn's model tunnel. `root` is http://127.0.0.1:<port>/model; each runner adds its provider (/anthropic, /openai). */
export interface ModelAccess {
    root: string;
    key: string;
}
export interface RunInput {
    prompt: string;
    model: string;
    sessionId?: string | undefined;
    tools?: ToolAccess | undefined;
    system?: string | undefined;
    web?: boolean | undefined;
    browser?: boolean | undefined;
    hook?: HookAccess | undefined;
    modelAccess?: ModelAccess | undefined;
}
/** Whether the hook may allow this tool in a turn (the same list the CLI gets; D39 adds the holds-a-secret rules with V). */
/** B4: asking the owner for help in the browser; a platform tool, only for an agent with its browser on (it does not taint). */
export declare const BROWSER_HELP_TOOL = "mcp__orcie__request_browser_help";
export declare const toolAllowed: (tool: string, web: boolean, browser?: boolean) => boolean;
/** The ids of tool_result blocks in one stream-json line (a "user" message), for in-flight tracking. */
export declare function toolResultIds(line: string): string[];
/** The framed profile from the platform (spec 02.3): text only, bounded, no NUL. */
export declare const SYSTEM_MAX = 8000;
export declare const validSystem: (s: unknown) => s is string;
/** The hook's tool rule: whether a tool may run in a turn with this web and browser setting. */
export type Decide = (tool: string, web: boolean, browser: boolean) => boolean;
export type TurnFn = (input: RunInput, signal: AbortSignal) => AsyncIterable<TurnLine>;
/**
 * A runner is its turn function and its own tool rule (lead on 9f58cc3): the service takes the rule from the runner it is
 * given, never a default, so a Codex runner can't end up with Claude's list (which allows `Bash`, Codex's own shell).
 */
export type Runner = TurnFn & {
    readonly decide: Decide;
};
export declare const withDecide: (fn: TurnFn, decide: Decide) => Runner;
/**
 * The environment the CLI gets: PATH, HOME, LANG and TERM, the hook's port and per-turn token, and (D46) the tunnel's base URL
 * with the turn's model key. No provider credential is ever passed on: the container has none, and any key or token in the
 * service's own environment is dropped.
 */
export declare function claudeEnv(src: NodeJS.ProcessEnv, hook?: HookAccess, model?: ModelAccess): NodeJS.ProcessEnv;
export declare const MCP_SERVER_PATH = "/app/dist/mcp.js";
export declare function claudeArgs(input: RunInput): string[];
/** `extraArgs` is for the local hook test only (it passes `--settings`, as it cannot write managed settings); main.ts never sets it. */
export declare function createClaudeRunner(opts?: {
    bin?: string;
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    extraArgs?: readonly string[];
}): Runner;
