/**
 * Live activity lines for the owner (web-ui design §6 and §8.3). The summary is built here, from the tool name and an explicit
 * allow-list of argument fields per platform tool. Tool output, message text, notes and anything from the vault are never used,
 * and a tool that is not listed shows its name only. Every shown value also goes through the token scrubber (scrubTokens), a
 * net for keys and tokens that are not vault entries (a `ghp_…` pasted into a Bash description).
 */
import { scrubTokens } from "./scrub-tokens.js";

export const ACTIVITY_SUMMARY_MAX = 120;

/** The one argument field shown for each platform tool; the rest of the arguments are never read. */
const SHOWN_ARG: Readonly<Record<string, string | undefined>> = {
  recall: "query",
  read_room: "conversationId",
  send_message: "conversationId",
  hire_agent: "name",
  create_room: "title",
  set_agent_org: "agent",
};

const PLATFORM_PREFIX = "mcp__orcie__";
const SAFE_NAME = /^[A-Za-z0-9_.-]{1,64}$/;

/** #642 slice 2: names an owner's MCP server may not take (they are Orcie's own bridges). */
export const RESERVED_CONNECTORS: ReadonlySet<string> = new Set(["orcie", "browser"]);
export const CONNECTOR_SERVER = /^[a-z0-9][a-z0-9_-]{0,31}$/;
/**
 * #642 slice 4: the providers whose container turns get connector bridges: Claude Code, Codex (openai) and Gemini, whose runners
 * keep vault_get out. Not DeepSeek or OpenRouter (limited: connectors hold vault secrets, design §3). Host agents get them
 * separately, through their per-connector entries on /host-mcp/c/<server> (the router checks providerId "host"). [automapal-orcie-be-4]
 */
export const CONNECTOR_PROVIDERS: ReadonlySet<string> = new Set(["claude", "openai", "gemini"]);
export const CONNECTOR_TOOL = /^[A-Za-z0-9_-]{1,64}$/;
/** The longest full tool name (`mcp__<server>__<tool>`) a connector tool may have (docs/design/agent-skills-mcp.md §2.2). */
export const TOOL_NAME_MAX = 64;
const CONNECTOR_NAME = /^mcp__([a-z0-9][a-z0-9_-]{0,31})__([A-Za-z0-9_-]{1,64})$/;

/**
 * #642 slice 2: the server and tool of an owner's connector tool name (`mcp__notion__search`), or undefined for anything else
 * (Orcie's own `mcp__orcie__`/`mcp__browser__` tools, a name over 64 characters, odd characters). Author: [automapal-orcie-be-3].
 */
export function connectorName(name: string): { server: string; tool: string } | undefined {
  if (name.length > TOOL_NAME_MAX) return undefined;
  const m = CONNECTOR_NAME.exec(name);
  if (!m || RESERVED_CONNECTORS.has(m[1]!) || m[1]!.endsWith("_") || m[1]!.includes("__")) return undefined; // "a__b__c" splits one way only
  return { server: m[1]!, tool: m[2]! };
}

/** A tool name fit to show: platform tools lose their MCP prefix, connector tools show as `server.tool`; anything odd becomes "tool". */
export function toolLabel(name: string): string {
  const c = connectorName(name);
  if (c) return `${c.server}.${c.tool}`;
  const n = name.startsWith(PLATFORM_PREFIX) ? name.slice(PLATFORM_PREFIX.length) : name;
  return SAFE_NAME.test(n) ? n : "tool";
}

/**
 * True for a provider stream event that reports a tool call the server itself runs (platform tools, and #642 connector tools);
 * those are shown and counted from the call itself, not twice.
 */
export const isPlatformToolEvent = (name: string) => name.startsWith(PLATFORM_PREFIX) || connectorName(name) !== undefined;

const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();

function cut(s: string, max: number): string {
  const chars = [...s];
  return chars.length <= max ? s : chars.slice(0, Math.max(0, max - 1)).join("").trimEnd() + "…";
}

/** The CLI's own web tools (agent-browser B1). Any call to one taints the rest of the turn. */
export const WEB_TOOLS: ReadonlySet<string> = new Set(["WebSearch", "WebFetch"]);
/** The agent's browser tools (agent-browser B2): the browser MCP server's, all tainting like a web call. */
export const BROWSER_TOOL_PREFIX = "mcp__browser__";
export const isBrowserTool = (name: string) => name.startsWith(BROWSER_TOOL_PREFIX);
export const isWebTool = (name: string) => WEB_TOOLS.has(name) || isBrowserTool(name);
/** A bare host name (letters, digits, dots, hyphens), at most 253 characters; anything else is not shown. */
const HOST = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;
export const safeHost = (h: unknown): string | undefined => (typeof h === "string" && HOST.test(h) ? h.toLowerCase() : undefined);

/** "Searching the web", or "Reading <host>" (host only: a URL's path and query can hold tokens). */
export function webSummary(name: string, host?: string): string {
  if (name === "WebSearch") return "Searching the web";
  if (isBrowserTool(name)) { const h = safeHost(host); return h ? cut(`Browsing ${h}`, ACTIVITY_SUMMARY_MAX) : "Using the browser"; }
  const h = safeHost(host);
  return h ? cut(`Reading ${h}`, ACTIVITY_SUMMARY_MAX) : "Reading a web page";
}

/** "tool" or "tool "argument"", at most ACTIVITY_SUMMARY_MAX characters. */
export function activitySummary(name: string, args?: unknown): string {
  const label = toolLabel(name);
  const field = Object.prototype.hasOwnProperty.call(SHOWN_ARG, label) ? SHOWN_ARG[label] : undefined;
  let shown = "";
  if (field && typeof args === "object" && args !== null && !Array.isArray(args)) {
    const v = (args as Record<string, unknown>)[field];
    if (typeof v === "string") shown = clean(scrubTokens(v.slice(0, 1000)));
  }
  if (!shown) return cut(label, ACTIVITY_SUMMARY_MAX);
  const room = ACTIVITY_SUMMARY_MAX - [...label].length - 3; // space and two quotes
  return room < 2 ? cut(label, ACTIVITY_SUMMARY_MAX) : `${label} "${cut(shown, room)}"`;
}

/**
 * A provider's own tool (Read, Bash, …) with the one detail its runner picked (a path, Bash's description, a pattern):
 * 'Read "src/app.ts"'. The detail is untrusted text from the container: control characters go, it is cut, and the caller
 * has already passed it through the vault redactor. No detail gives the name alone.
 */
const PATH_TOOLS = new Set(["Read", "Write", "Edit", "MultiEdit", "NotebookEdit"]);
/** A path's last three parts, so a long workspace path still shows the file. */
const lastParts = (v: string): string => {
  // Agents run in Linux containers, so a path is POSIX. Only a Windows drive path (C:\work\a.ts) splits on a backslash too, as a
  // backslash in a POSIX file name is legal and must stay.
  const parts = (/^[A-Za-z]:[\\/]/.test(v) ? v.split(/[\\/]/) : v.split("/")).filter(Boolean);
  return (parts.length > 3 ? "…/" : "") + parts.slice(-3).join("/");
};
export function builtinSummary(name: string, detail: string): string {
  const label = toolLabel(name);
  // `detail` arrives whole (up to 1000) and already redacted, so shortening it here never splits a secret the redactor missed.
  const cleaned = clean(scrubTokens(detail.slice(0, 1000)));
  const shown = cleaned && PATH_TOOLS.has(name) ? lastParts(cleaned) : cleaned;
  if (!shown) return cut(label, ACTIVITY_SUMMARY_MAX);
  const room = ACTIVITY_SUMMARY_MAX - [...label].length - 3;
  return room < 2 ? cut(label, ACTIVITY_SUMMARY_MAX) : `${label} "${cut(shown, room)}"`;
}
