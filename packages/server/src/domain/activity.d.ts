/**
 * Live activity lines for the owner (web-ui design §6 and §8.3). The summary is built here, from the tool name and an explicit
 * allow-list of argument fields per platform tool. Tool output, message text, notes and anything from the vault are never used,
 * and a tool that is not listed shows its name only.
 */
export declare const ACTIVITY_SUMMARY_MAX = 120;
/** A tool name fit to show: platform tools lose their MCP prefix; anything odd becomes "tool". */
export declare function toolLabel(name: string): string;
/** True for a provider stream event that reports a platform tool call; those are shown from the call itself, not twice. */
export declare const isPlatformToolEvent: (name: string) => boolean;
/** The CLI's own web tools (agent-browser B1). Any call to one taints the rest of the turn. */
export declare const WEB_TOOLS: ReadonlySet<string>;
/** The agent's browser tools (agent-browser B2): the browser MCP server's, all tainting like a web call. */
export declare const BROWSER_TOOL_PREFIX = "mcp__browser__";
export declare const isBrowserTool: (name: string) => boolean;
export declare const isWebTool: (name: string) => boolean;
export declare const safeHost: (h: unknown) => string | undefined;
/** "Searching the web", or "Reading <host>" (host only: a URL's path and query can hold tokens). */
export declare function webSummary(name: string, host?: string): string;
/** "tool" or "tool "argument"", at most ACTIVITY_SUMMARY_MAX characters. */
export declare function activitySummary(name: string, args?: unknown): string;
