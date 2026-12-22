// D37 egress after a `vault get`, and redaction (spec 07.2; docs/design/local-capabilities.md, V).
//
// One decision point for every tool call: the server, asked by the agent's PreToolUse hook (through the agent service and the
// turn's own stream), by the fake provider before its own tools, and by the router before a platform tool runs. Once a turn has
// fetched a secret, and for as long as that turn is in flight, the agent may:
// - reach the web or the browser only at the https host of the entry it fetched (an entry without a URL allows none, and with
//   several entries held, a host must be every entry's host); a browser step on the open page only if it acts as a user would
//   or reads the page (no page script, request bodies, other tabs or going back);
// - not use Bash (except to run request_browser_help alone, #634), file writes or edits, its exec tool, web search, or `remember`;
// - use only tools known to be harmless (reading files, its own memory and rooms, sending messages, which are redacted).
// The rule is agent-wide while a holding turn runs: every turn of an agent shares one container and one user, so another turn's
// shell could read the holding turn's process. Refusals are audited as vault.egress_refused, with the tool name only.
import { isBrowserTool } from "./activity.js";

/** Provider-native tools allowed after a get (anything else native is refused: default deny). ToolSearch only loads deferred
 *  tool definitions in the CLI and sends nothing out; each tool it loads is decided here again when called (QA, 0.0.80 audit). */
const NATIVE_SAFE: ReadonlySet<string> = new Set(["Read", "Glob", "Grep", "LS", "TodoWrite", "ToolSearch"]);
/**
 * Browser steps on the open page allowed after a get: the lead's exact list (QA on D37, 0.0.80), what a sign-in needs (type the
 * password, press sign in, answer a dialog) and looking at the page. Everything else is refused, an unknown name too:
 * browser_evaluate and browser_run_code_unsafe (page script can fetch anywhere with the password), browser_network_request(s)
 * (request bodies), browser_console_messages (a page can log it), browser_file_upload, browser_drag, browser_drop, and
 * browser_tabs (the agent service passes no arguments for a step without a URL, so a new tab can't be told from a list), and
 * browser_navigate_back until D69's proxy hold is in (QA: going back can reload a page on another host from earlier). A step
 * that names a URL is held to the entry's host. The page's own loads are the proxy hold's (D69). The browser sidecar's MCP bridge
 * enforces the same list itself while held (packages/browser/src/hold.mjs SAFE_AFTER_GET; a test keeps the two equal).
 */
export const BROWSER_SAFE_AFTER_GET: ReadonlySet<string> = new Set(["click", "type", "fill_form", "press_key", "select_option", "hover", "wait_for",
  "handle_dialog", "snapshot", "take_screenshot"]);
/** Platform tools refused after a get. Every other platform tool is allowed (they never write outside the platform). */
// share_file (D63): a file is not redacted the way a message is, so after vault_get it is refused outright (its secret check also applies).
const PLATFORM_REFUSED: ReadonlySet<string> = new Set(["remember", "exec", "share_file"]);
const PLATFORM_PREFIX = "mcp__orcie__";
/**
 * #634: the one shell command allowed after a get. For the Claude runner request_browser_help is a shell command (#372), so a
 * Bash refusal also refused handing the browser to the owner, which sends no secret. Only the command alone, with one quoted
 * literal reason, is allowed: no second command, pipe, redirection, expansion or substitution. The command resolves to the
 * root-owned /usr/local/bin link (root-owned directories come first on the container's PATH). The CLI's own platform call is
 * decided again under its name. The agent service sends `{cli: "request_browser_help"}` for such a command (never the command
 * itself, packages/agent/src/service.ts, the same pattern); the fake provider sends the call's own `{command}`.
 */
export const BROWSER_HELP_COMMAND = /^[ \t]*request_browser_help[ \t]+(?:"[^"$`\\!\r\n]*"|'[^'\r\n]*')[ \t]*$/;
const BROWSER_HELP_COMMAND_MAX = 4000;
export function isBrowserHelpCall(input: unknown): boolean {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return false;
  const o = input as Record<string, unknown>;
  if ("cli" in o) return o["cli"] === "request_browser_help";
  const c = o["command"];
  return typeof c === "string" && c.length <= BROWSER_HELP_COMMAND_MAX && BROWSER_HELP_COMMAND.test(c);
}

export interface Held {
  readonly service: string; readonly secret: string; readonly host: string | undefined;
  /**
   * D67 rule 3 (be-4): set by a vault_fill, whose value went to the page, never to the model. It holds the browser and its proxy
   * to the entry's host like a get's hold, for as long and ended the same way (end), but it doesn't refuse the model's own tools
   * (Bash, writes, remember) and doesn't stop the session being resumed: the model never had the value.
   */
  readonly fill?: true;
}
export interface Decision { readonly allow: boolean; readonly reason?: string }

/** The host of an https URL, lower case, or undefined. Anything else (http, user-info, garbage) has none. */
export function httpsHost(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && u.username === "" && u.password === "" && u.hostname ? u.hostname.toLowerCase() : undefined;
  } catch { return undefined; }
}

/** The URL a web or browser call would reach, if it names one. */
function callUrl(input: unknown): unknown {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return undefined;
  const o = input as Record<string, unknown>;
  return o["url"] ?? o["uri"] ?? o["href"];
}

export interface VaultEgress {
  /** A turn fetched a secret: from now until `end(turnKey)`, the rules apply to every turn of this agent. */
  hold(agentId: string, turnKey: string, h: Held): void;
  /** The turn is over (finished, failed or stopped). */
  end(agentId: string, turnKey: string): void;
  /** Whether this turn fetched a secret (its provider session must then never be resumed). */
  heldBy(turnKey: string): boolean;
  /** Whether any in-flight turn of the agent holds a secret. */
  holding(agentId: string): boolean;
  /** The held entries' hosts for the agent, each once (empty: no hold). The browser sidecar's own hold (D69) uses them. */
  hosts(agentId: string): string[];
  /** The decision for one call of `tool` with `input`, for this agent now. */
  decide(agentId: string, tool: string, input: unknown): Decision;
}

/** `onClear`: the agent's last holding turn ended (its browser sidecar's hold is lifted then, D69). */
export function createVaultEgress(o: { onClear?: (agentId: string) => void } = {}): VaultEgress {
  const byAgent = new Map<string, Map<string, Held[]>>();
  const turnsHolding = new Set<string>();
  const all = (agentId: string): Held[] => [...(byAgent.get(agentId)?.values() ?? [])].flat();
  return {
    hold(agentId, turnKey, h) {
      if (!byAgent.has(agentId)) byAgent.set(agentId, new Map());
      const m = byAgent.get(agentId)!;
      m.set(turnKey, [...(m.get(turnKey) ?? []), h]);
      if (h.fill !== true) turnsHolding.add(turnKey);
    },
    end(agentId, turnKey) {
      const m = byAgent.get(agentId);
      m?.delete(turnKey);
      const cleared = m !== undefined && m.size === 0;
      if (cleared) byAgent.delete(agentId);
      turnsHolding.delete(turnKey);
      if (cleared) o.onClear?.(agentId);
    },
    heldBy: (turnKey) => turnsHolding.has(turnKey),
    holding: (agentId) => all(agentId).length > 0,
    hosts: (agentId) => [...new Set(all(agentId).map((h) => h.host).filter((h): h is string => h !== undefined))],
    decide(agentId, tool, input) {
      const every = all(agentId);
      // A fill's hold (D67 rule 3) counts for the browser only: the web tools and the rest are the model's own, and it never had the value.
      const held = isBrowserTool(tool) ? every : every.filter((h) => h.fill !== true);
      if (held.length === 0) return { allow: true };
      const refuse = (why: string): Decision => ({ allow: false, reason: `${why} (a password is in use in this turn)` });
      if (tool === "WebSearch") return refuse("web search is not allowed after vault_get");
      if (tool === "WebFetch" || isBrowserTool(tool)) {
        // From the agent service: {host} (the https host only, null for anything else); from the fake provider: the call's own
        // arguments with their URL. A browser step that names neither works on the page already open, reached under this rule.
        const o = typeof input === "object" && input !== null && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
        const url = callUrl(input);
        if (url === undefined && !("host" in o) && isBrowserTool(tool)) {
          const step = tool.slice(tool.lastIndexOf("__") + 2).replace(/^browser_/, "");
          return BROWSER_SAFE_AFTER_GET.has(step) ? { allow: true } : refuse(`${step.slice(0, 60)} is not allowed after vault_get`);
        }
        const host = "host" in o ? (typeof o["host"] === "string" ? o["host"].toLowerCase() : undefined) : httpsHost(url);
        const ok = host !== undefined && held.every((h) => h.host !== undefined && h.host === host);
        return ok ? { allow: true } : refuse("only the login's own https host can be reached after vault_get");
      }
      if (tool.startsWith(PLATFORM_PREFIX) || /^[a-z_]+$/.test(tool)) {
        const name = tool.startsWith(PLATFORM_PREFIX) ? tool.slice(PLATFORM_PREFIX.length) : tool;
        return PLATFORM_REFUSED.has(name) ? refuse(`${name} is not allowed after vault_get`) : { allow: true };
      }
      if (tool === "Bash") {
        return isBrowserHelpCall(input) ? { allow: true }
          : refuse(`Bash is not allowed after vault_get; to hand your browser to the owner, run request_browser_help "<reason>" alone in one Bash call`);
      }
      return NATIVE_SAFE.has(tool) ? { allow: true } : refuse(`${tool.slice(0, 60)} is not allowed after vault_get`);
    },
  };
}
