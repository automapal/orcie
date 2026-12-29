import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VAULT_FILL_ENABLED } from "./tools.js";
import { type ConnectorTools, connectorToolNames, connectorsNote, validConnectorTools } from "./connectors.js";

/** One line of the agent service's turn stream (newline-delimited JSON). */
export type TurnLine =
  | { type: "toolcall"; id: string; name: string; args: unknown }
  | { type: "session"; id: string }
  /** A restricted turn only: the tool names the CLI's own init line listed (always empty on a turn that ran). For the real-CLI check's evidence; consumers ignore it. */
  | { type: "init"; tools: string[] }
  | { type: "text"; text: string }
  /** The model's reasoning for this step (DSH assistant message reasoning block); shown as a Think row, never posted. */
  | { type: "thinking"; text: string }
  /** `host`: for WebFetch, the page's host name only; the URL itself never leaves the container in a turn line. */
  /**
   * D150: `input` is the call's arguments as JSON text, bounded by TOOL_IO_MAX, for the owner's on-demand detail (D77). Only a
   * runner that has them (the DeepSeek Harness runner) sets it; the server redacts it before storing, as for a platform call.
   */
  | { type: "tool"; name: string; summary: string; host?: string; id?: string; input?: string }
  /**
   * How a tool call from the stream ended (`id` from its `tool` line). `refused`: the CLI's permissions or the platform's hook
   * refused it; `error`: the tool ran and failed. D150: `output` is the result's text (bounded by TOOL_IO_MAX) for the owner's
   * on-demand detail; `exitCode` and `signal` are the tool's own end markers (a shell command that exited non-zero or was
   * killed), never parsed from a refusal message; `errorSummary` is the first line of a failed call's result text (never for a
   * refusal), shown in place of the row's summary like dsh's errorSummary.
   */
  | { type: "tool_end"; id: string; ok: boolean; reason?: "refused" | "error"; output?: string; exitCode?: number; signal?: string; errorSummary?: string }
  /** #374: raw token buckets: uncached input, cache write, cache read and output. */
  | { type: "usage"; inputTokens: number; cacheWriteTokens: number; cacheReadTokens: number; outputTokens: number; estimated?: boolean }
  /** #454: a model the CLI says it ran (init line, an assistant message). */
  | { type: "ran"; model: string }
  /** #454: the result line's `modelUsage`: the four buckets of each model that ran the turn. */
  | { type: "models"; models: { model: string; inputTokens: number; cacheWriteTokens: number; cacheReadTokens: number; outputTokens: number }[] }
  /** `code` only from the provider's own structured error field, never from message text (P0b). */
  | { type: "error"; message: string; code?: "model_not_found" };

const MODEL = /^[A-Za-z0-9][A-Za-z0-9._\-/:[\]]{0,63}$/; // OpenRouter ids have a slash and a tag: openai/gpt-5, x/y:free
const SESSION = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;

export const validModel = (m: unknown): m is string => typeof m === "string" && MODEL.test(m);
export const validSession = (s: unknown): s is string => typeof s === "string" && SESSION.test(s);

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
/** The host name of an http(s) URL, or undefined. */
export function hostOf(url: unknown): string | undefined {
  if (typeof url !== "string" || url.length > 4096) return undefined;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.hostname : undefined;
  } catch { return undefined; }
}

const TOOL_USE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * One safe detail for the owner's activity line, from an allow-list per built-in tool (the owner: tool calls showed no
 * details). A file tool shows its path (its last three parts), Bash shows the CLI's own one-line description and never the
 * command (a command can hold a token; with no description, only the program name, see programName), Grep and Glob their
 * pattern, a sub-agent its description. Anything else shows
 * nothing. Sent whole up to TOOL_DETAIL_MAX: the server runs the vault redactor on it first and only then shortens it (a path to
 * its last three parts, the rest to the line's width), so a secret is never cut in two before the redactor sees it (QA).
 */
export const TOOL_DETAIL_MAX = 1000;
/** D150: the most characters of a provider call's input or result text sent in a turn line for the owner's detail (the server
 *  redacts it, then cuts it to ACTIVITY_DETAIL_MAX_BYTES). Well under the agent stream's 1 MB line limit. */
export const TOOL_IO_MAX = 32_000;
/** D150: at most this many characters of text, counted as code points (a surrogate pair is never cut in half). */
export const capChars = (s: string, max: number): string => { const chars = [...s]; return chars.length <= max ? s : chars.slice(0, max).join(""); };
/** D150: the first non-empty line of a tool's result text, as one bounded line (dsh's errorSummary). Empty when there is none. */
export function errorLine(text: string): string {
  for (const l of text.split("\n")) {
    const t = l.replace(/\s+/g, " ").trim();
    if (t !== "") return capChars(t, 200);
  }
  return "";
}
/**
 * D150: whether a tool's own arguments and result text may travel as detail (provider built-ins only). Never a web or browser
 * call (a URL's path or query can hold a token and the page is untrusted: only its host leaves the container) and never a
 * platform tool (the server records that call from the call itself).
 */
export function ioDetailTool(name: string): boolean {
  return !(name === "WebFetch" || name === "WebSearch" || name.startsWith("mcp__browser__") || name.startsWith("mcp__orcie__"));
}
const DETAIL_FIELD: Readonly<Record<string, string>> = {
  Read: "file_path", Write: "file_path", Edit: "file_path", MultiEdit: "file_path", NotebookEdit: "notebook_path",
  Bash: "description", Grep: "pattern", Glob: "pattern", Task: "description", Agent: "description",
};
/** A plain program name: letters, digits and . _ + -, at most 40 characters. Anything else (a quote, a $, a path) shows nothing. */
const PROGRAM = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,39}$/;
/**
 * Owner (activity visibility): a Bash call with no description shows the program it runs, the first word of the command
 * (`git`, `npm`), never the rest. Leading `NAME=value` settings are skipped, and a path gives its last part (`./tools/x.sh` is
 * `x.sh`). A first word that isn't a plain program name shows nothing.
 */
export function programName(command: string): string {
  const words = command.trim().split(/\s+/);
  let i = 0;
  while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]!)) i++;
  const w = words[i] ?? "";
  const base = w.includes("/") ? w.slice(w.lastIndexOf("/") + 1) : w;
  return PROGRAM.test(base) ? base : "";
}
export function toolDetail(name: string, input: unknown): string {
  const field = Object.prototype.hasOwnProperty.call(DETAIL_FIELD, name) ? DETAIL_FIELD[name] : undefined;
  if (name === "Bash" && isObj(input) && !(typeof input["description"] === "string" && input["description"].trim() !== ""))
    return typeof input["command"] === "string" ? programName(input["command"].slice(0, TOOL_DETAIL_MAX)) : "";
  if (!field || !isObj(input) || typeof input[field] !== "string") return "";
  // Sent as written (QA on 98892fd): the server redacts first and only then strips control characters and collapses spaces, so
  // a password holding a tab, a newline or two spaces still matches the redactor.
  const v = input[field] as string;
  return [...v].length > TOOL_DETAIL_MAX ? [...v].slice(0, TOOL_DETAIL_MAX).join("") : v;
}
/**
 * The known texts of a refused call (QA): the CLI's permission check, the CLI's answer for a tool the turn's flags disable
 * (measured in hook-ci on 2.1.335, the same text on 2.1.358: "Error: No such tool available: WebFetch. WebFetch is disabled for this session, …"), and
 * our hook's reason (service.ts). Nothing else counts, so a tool whose output merely says "not allowed" stays an error. Only
 * picks the code; the text goes nowhere.
 */
const REFUSED = /^Claude requested permissions to use |^(?:Error: )?No such tool available: ([\w-]+)\. \1 is disabled for this session\b|\S is not allowed for this agent\b/;
/** A tool result's text blocks joined with newlines (text only; other blocks contribute nothing). */
const resultContent = (c: unknown): string =>
  typeof c === "string" ? c : Array.isArray(c) ? c.map((x) => (isObj(x) && typeof x["text"] === "string" ? x["text"] : "")).filter((t) => t !== "").join("\n") : "";
/** The first 2000 characters of a result's text: enough to tell a refusal from an error, never stored. */
const resultText = (c: unknown): string => resultContent(c).slice(0, 2000);
const isRefusal = (t: string): boolean => REFUSED.test(t.replace(/^\s*<tool_use_error>\s*/, "").replace(/^PreToolUse:\S+ hook (?:error|blocking error)[^:\n]*:\s*/, ""));

/** #454: a model id as the CLI names it: short, no spaces; anything else (the "<synthetic>" placeholder, junk) is not a model. */
export const ranId = (v: unknown): string | undefined => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,119}$/.test(v) ? v : undefined;

/** Maps one line of the Claude CLI's stream-json output to turn lines. Unknown shapes give nothing. */
export function parseClaudeLine(line: string, o: { serverTools?: boolean } = {}): TurnLine[] {
  let j: unknown;
  try { j = JSON.parse(line); } catch { return []; }
  if (!isObj(j)) return [];
  const out: TurnLine[] = [];
  if (j["type"] === "system" && j["subtype"] === "init" && validSession(j["session_id"])) { out.push({ type: "session", id: j["session_id"] }); const m = ranId(j["model"]); if (m) out.push({ type: "ran", model: m }); }
  // The CLI marks a model the API doesn't know with `"error": "model_not_found"` on a synthetic assistant message (seen with
  // claude 2.x: api_error_status 404, terminal_reason api_error). That field, not the text, is what we read (P0b).
  else if (j["type"] === "assistant" && j["error"] === "model_not_found") out.push({ type: "error", message: "the provider reports that this model doesn't exist", code: "model_not_found" });
  else if (j["type"] === "assistant" && isObj(j["message"]) && Array.isArray(j["message"]["content"])) {
    const ranM = ranId(j["message"]["model"]); if (ranM) out.push({ type: "ran", model: ranM });
    for (const b of j["message"]["content"] as unknown[]) {
      if (!isObj(b)) continue;
      if (b["type"] === "text" && typeof b["text"] === "string" && b["text"] !== "") out.push({ type: "text", text: b["text"] });
      else if (b["type"] === "tool_use" && typeof b["name"] === "string") {
        const host = (b["name"] === "WebFetch" || b["name"] === `${BROWSER_SERVER}__browser_navigate`) && isObj(b["input"]) ? hostOf(b["input"]["url"]) : undefined;
        const id = typeof b["id"] === "string" && TOOL_USE_ID.test(b["id"]) ? b["id"] : undefined;
        // D150: the call's own arguments travel as detail for the owner's on-demand view (never for web/browser calls; the router
        // drops those too). The server redacts and scrubs whatever it stores.
        const rawInput = b["input"] !== undefined ? JSON.stringify(b["input"]) : undefined;
        const input = ioDetailTool(b["name"]) && typeof rawInput === "string" && rawInput !== "" ? capChars(rawInput, TOOL_IO_MAX) : undefined;
        out.push({ type: "tool", name: b["name"], summary: toolDetail(b["name"], b["input"]), ...(host ? { host } : {}), ...(id ? { id } : {}), ...(input !== undefined ? { input } : {}) });
      }
      // Anthropic's own web search and fetch run on its servers and show up as `server_tool_use`, not `tool_use`. A restricted turn
      // counts them as tool events (QA: the real-CLI gate must see a built-in fetch); an ordinary turn's activity log is unchanged.
      else if (o.serverTools === true && b["type"] === "server_tool_use" && typeof b["name"] === "string") {
        const id = typeof b["id"] === "string" && TOOL_USE_ID.test(b["id"]) ? b["id"] : undefined;
        out.push({ type: "tool", name: b["name"], summary: "", ...(id ? { id } : {}) });
      }
    }
  } else if (j["type"] === "user" && isObj(j["message"]) && Array.isArray(j["message"]["content"])) {
    // The result of each call, so a refused one shows as failed in the activity log (owner's HR report: ToolSearch was refused
    // by --allowedTools and showed as ok).
    for (const b of j["message"]["content"] as unknown[]) {
      if (!isObj(b) || b["type"] !== "tool_result" || typeof b["tool_use_id"] !== "string" || !TOOL_USE_ID.test(b["tool_use_id"])) continue;
      // D150: the result's text travels, bounded, for the owner's detail and (on a failure) the row's error first line.
      const text = resultContent(b["content"]);
      const output = text !== "" ? capChars(text, TOOL_IO_MAX) : undefined;
      if (b["is_error"] !== true) { out.push({ type: "tool_end", id: b["tool_use_id"], ok: true, ...(output !== undefined ? { output } : {}) }); continue; }
      const refused = isRefusal(resultText(b["content"]));
      const errText = output !== undefined && !refused ? errorLine(output) : "";
      out.push({ type: "tool_end", id: b["tool_use_id"], ok: false, reason: refused ? "refused" : "error", ...(output !== undefined ? { output } : {}), ...(errText !== "" ? { errorSummary: errText } : {}) });
    }
  } else if (j["type"] === "result") {
    if (validSession(j["session_id"])) out.push({ type: "session", id: j["session_id"] });
    if (isObj(j["usage"])) {
      // #374: report the four buckets as the CLI gives them (Anthropic reports cache tokens apart from `input_tokens`); pricing
      // and legacy totals are derived once on the server, not folded into inputTokens here.
      const u = j["usage"];
      out.push({ type: "usage", inputTokens: num(u["input_tokens"]), cacheWriteTokens: num(u["cache_creation_input_tokens"]), cacheReadTokens: num(u["cache_read_input_tokens"]), outputTokens: num(u["output_tokens"]) });
    }
    if (isObj(j["modelUsage"])) {
      const models = Object.entries(j["modelUsage"]).slice(0, 8).flatMap(([k, v]) => { const m = ranId(k); return m && isObj(v)
        ? [{ model: m, inputTokens: num(v["inputTokens"]), cacheWriteTokens: num(v["cacheCreationInputTokens"]), cacheReadTokens: num(v["cacheReadInputTokens"]), outputTokens: num(v["outputTokens"]) }] : []; });
      if (models.length > 0) out.push({ type: "models", models });
    }
    if (j["is_error"] === true) out.push({ type: "error", message: typeof j["result"] === "string" ? j["result"].slice(0, 500) : "turn failed" });
  }
  return out;
}

/**
 * Tools an agent may use in a headless turn (D29, default deny): the built-in file and shell tools it needs inside its own
 * container, plus the platform's MCP tools by exact name. Anything else is refused. Never a bypass or skip-permissions flag.
 */
export const ALLOWED_TOOLS: readonly string[] = [
  "Read", "Write", "Edit", "Glob", "Grep", "Bash",
  // The CLI's loader for deferred MCP tools (owner's HR report, 0.0.52): recent 2.1.x CLIs hold the platform's tools back until
  // the model loads them with ToolSearch. Loading unlocks nothing: every call still goes through this list and the hook.
  "ToolSearch",
  "mcp__orcie__remember", "mcp__orcie__recall", "mcp__orcie__read_room", "mcp__orcie__list_rooms", "mcp__orcie__send_message",
  // D91 point 4: refused by the server in a tainted turn, relaxed or not.
  "mcp__orcie__room_note",
  // Reminders and promises (spec 03.3-03.4): the caller's own only; refused while handling untrusted input.
  "mcp__orcie__remind_me", "mcp__orcie__still_working", "mcp__orcie__task_next", "mcp__orcie__task_add", "mcp__orcie__task_finish",  "mcp__orcie__self_update", "mcp__orcie__runbook_list", "mcp__orcie__runbook_read", "mcp__orcie__runbook_write", "mcp__orcie__runbook_delete", "mcp__orcie__list_reminders", "mcp__orcie__cancel_reminder",
  "mcp__orcie__promise_add", "mcp__orcie__promise_list", "mcp__orcie__promise_done", "mcp__orcie__promise_cancel",
  "mcp__orcie__ask_owner", "mcp__orcie__check_request", "mcp__orcie__use_approval", "mcp__orcie__report_status",
  // #1669: personal to-dos for a person in this room; never an approval, so not refused in a tainted turn.
  "mcp__orcie__list_todo_recipients", "mcp__orcie__assign_todo", "mcp__orcie__check_todo", "mcp__orcie__withdraw_todo",
  // Files (D63): fetch_file taints the turn unless the owner uploaded the file; share_file is refused in a tainted turn.
  "mcp__orcie__fetch_file", "mcp__orcie__share_file",
  // HR only: the server refuses them for any other agent and outside an owner-only turn (spec 02.3).
  "mcp__orcie__hire_agent", "mcp__orcie__create_room", "mcp__orcie__propose_plan", "mcp__orcie__set_agent_org",
  // The vault (spec 07.2, D37): refused by the server until VAULT_ENABLED, in a tainted turn, and for an entry not granted.
  "mcp__orcie__vault_list", "mcp__orcie__vault_get",
  // D122: asks the owner for a login (no secret passes through it). With the vault tools for Codex, Gemini and limited turns.
  "mcp__orcie__vault_request",
  // D67: the secret never reaches the model, so it is allowed after browsing and for Codex (not in VAULT_TOOL_NAMES).
  // Only while VAULT_FILL_ENABLED (tools.ts); off, the CLI is never allowed to call it.
  ...(VAULT_FILL_ENABLED ? ["mcp__orcie__vault_fill"] : []),
];
export const VAULT_TOOL_NAMES: readonly string[] = ["mcp__orcie__vault_list", "mcp__orcie__vault_get", "mcp__orcie__vault_request"];
/** #372: the vault tools the Claude runner keeps as MCP tools (D69: the vault kill removes anything started from Bash). */
export const CLAUDE_MCP_TOOLS: readonly string[] = [...VAULT_TOOL_NAMES, ...(VAULT_FILL_ENABLED ? ["mcp__orcie__vault_fill"] : [])];
/** #372: the CLI's own built-in tools; every other platform tool is a shell command (orcie-tool), so no schema rides in the session. */
export const CLAUDE_BUILTIN_TOOLS: readonly string[] = ["Read", "Write", "Edit", "Glob", "Grep", "Bash", "ToolSearch"];
/** #372: one-line list of the shell commands the Claude runner offers, appended to its system prompt (legacy harness/orcie-tool way). */
export const CLI_TOOLS_NOTE = "Platform tools are shell commands in your PATH (not MCP tools): remember, recall, list_rooms, read_room, send_message, room_note, remind_me, still_working, task_next, task_add, task_finish, self_update, runbook_list, runbook_read, runbook_write, runbook_delete, list_reminders, cancel_reminder, promise_add, promise_list, promise_done, promise_cancel, ask_owner, check_request, use_approval, report_status, list_todo_recipients, assign_todo, check_todo, withdraw_todo, fetch_file, share_file, request_browser_help, hire_agent, propose_plan, set_agent_org, create_room. Run `orcie-tool` for every command's usage, or `<command> --help` for one (e.g. remember \"a durable note\", read_room \"#room\", send_message owner \"text\"). Vault tools stay MCP tools: mcp__orcie__vault_list, mcp__orcie__vault_get, mcp__orcie__vault_request.";

/**
 * #642 slice 1: the owner's Claude Code skills, copied by the server into a read-only snapshot (a plugin named SKILLS_PLUGIN)
 * and mounted at SKILLS_DIR. Loaded with `--plugin-dir` only when the turn names its skills; `Skill` is then allowed, and the
 * hook allows it only for `orcie-skills:<name>` with a name in that list (the CLI also offers its own bundled skills).
 */
export const SKILL_TOOL = "Skill";
export const SKILLS_DIR = "/opt/orcie-skills";
export const SKILLS_PLUGIN = "orcie-skills";
export const SKILLS_MAX = 50;
export const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** A turn's skill list: at most SKILLS_MAX distinct names matching SKILL_NAME. */
export const validSkills = (s: unknown): s is readonly string[] =>
  Array.isArray(s) && s.length <= SKILLS_MAX && s.every((n) => typeof n === "string" && SKILL_NAME.test(n)) && new Set(s).size === s.length;
/** Whether a Skill call's input names one of the turn's own skills (`orcie-skills:<name>` only: a bare name could be a bundled one). */
export function skillCallAllowed(input: unknown, skills: readonly string[]): boolean {
  const s = typeof input === "object" && input !== null ? (input as Record<string, unknown>)["skill"] : undefined;
  if (typeof s !== "string") return false;
  const name = s.startsWith(`${SKILLS_PLUGIN}:`) ? s.slice(SKILLS_PLUGIN.length + 1) : undefined;
  return name !== undefined && skills.includes(name);
}
/** The system-prompt line naming the turn's skills, so the agent doesn't have to guess. */
export const skillsNote = (skills: readonly string[]) => `Skills you have (load one with the Skill tool, as ${SKILLS_PLUGIN}:<name>): ${skills.join(", ")}. Other skills are refused.`;

/** The CLI's web tools, added to the allowlist only for an agent whose profile has web on (agent-browser B1). */
export const WEB_TOOLS: readonly string[] = ["WebSearch", "WebFetch"];
/** The browser MCP server (agent-browser B2): only for an agent with its browser on; the whole server is denied otherwise. */
export const BROWSER_SERVER = "mcp__browser";
/**
 * Its tools, by name (backend on 6709669): never a prefix. Not browser_run_code_unsafe (code in the MCP server's process,
 * RCE-equivalent), browser_file_upload or browser_drop (they send files from the sidecar to a page). The sidecar's bridge
 * enforces the same list (packages/browser/src/main.mjs BROWSER_TOOLS).
 */
export const BROWSER_TOOLS: readonly string[] = ["browser_close", "browser_resize", "browser_console_messages", "browser_handle_dialog", "browser_emulate_media",
  "browser_evaluate", "browser_find", "browser_fill_form", "browser_press_key", "browser_type", "browser_navigate", "browser_navigate_back",
  "browser_network_requests", "browser_network_request", "browser_take_screenshot", "browser_snapshot", "browser_click", "browser_drag",
  "browser_hover", "browser_select_option", "browser_tabs", "browser_wait_for"].map((t) => `${BROWSER_SERVER}__${t}`);
/** Always denied by name, even with the browser on. */
export const BROWSER_DENIED: readonly string[] = ["browser_run_code_unsafe", "browser_file_upload", "browser_drop"].map((t) => `${BROWSER_SERVER}__${t}`);
export const isBrowserTool = (tool: string) => BROWSER_TOOLS.includes(tool);
export const BROWSER_PIPE_PATH = "/app/dist/browser-pipe.js";

/** How the MCP tool process reaches this service during one turn (loopback inside the container, a per-turn token). */
export interface ToolAccess { url: string; token: string }
/**
 * How the CLI's PreToolUse and PostToolUse hooks (managed settings, D39) reach this service during one turn: the port and a
 * per-turn hook token, in the CLI's environment. `onPid` and `onToolResult` tell the service the CLI's pid (kept by the sweep)
 * and when an allowed call's tool_result appeared in the stream (it counts as finished).
 */
export interface HookAccess { port: number; token: string; onPid?: (pid: number) => void; onToolResult?: (id: string) => void }
/** D46: where the CLI sends its model calls (the agent service's tunnel) and the per-turn key it uses there. Never a real key. */
/** D46: the turn's model tunnel. `root` is http://127.0.0.1:<port>/model; each runner adds its provider (/anthropic, /openai). */
export interface ModelAccess { root: string; key: string }
export interface RunInput { prompt: string; model: string; /** D63: images of this turn, saved in the agent's storage. */ images?: readonly string[] | undefined; sessionId?: string | undefined; tools?: ToolAccess | undefined; system?: string | undefined; web?: boolean | undefined; browser?: boolean | undefined; hook?: HookAccess | undefined; modelAccess?: ModelAccess | undefined; /** C3/D81: a restricted turn runs with no built-in tools and the one platform tool `still_working`. */ restricted?: boolean | undefined; /** D102: the owner's relaxed mode is on for this turn (the server decides; the Codex runner widens its rule by it). */ relaxed?: boolean | undefined; /** D112: a turn on a model that is not Anthropic's (OpenRouter), run by this runner: no vault tools and no browser unless relaxed (D102), whatever the Claude rules say. */ limited?: boolean | undefined; /** #642: the names of the agent's skills in the SKILLS_DIR snapshot; none (or empty) loads no plugin and allows no Skill. */ skills?: readonly string[] | undefined; /** #642 slice 2: the owner's ticked connector tools (server-side MCP clients), one bridge entry per server; none for a limited turn outside relaxed mode. */ connectorTools?: ConnectorTools | undefined }

/** Whether the hook may allow this tool in a turn (the same list the CLI gets; D39 adds the holds-a-secret rules with V). */
/** B4: asking the owner for help in the browser; a platform tool, only for an agent with its browser on (it does not taint). */
export const BROWSER_HELP_TOOL = "mcp__orcie__request_browser_help";
/** #634: appended to CLI_TOOLS_NOTE when the browser is on (the MCP twin of the request_browser_help command). */
export const BROWSER_HELP_MCP_NOTE = " With your browser on, request_browser_help is also the MCP tool mcp__orcie__request_browser_help: use that one after vault_get, when shell commands are refused.";
/** D112: what a limited turn (see RunInput.limited) is refused unless relaxed: the vault tools, the browser tools and the browser help. */
/** #642: connector tools too: they are served with vault-held headers, the same rule as `held` (design §3). */
const limitedRefuses = (tool: string, connectors: ReadonlySet<string>) => VAULT_TOOL_NAMES.includes(tool) || isBrowserTool(tool) || tool === BROWSER_HELP_TOOL || connectors.has(tool);
const NO_CONNECTORS: ReadonlySet<string> = new Set();
export const toolAllowed = (tool: string, web: boolean, browser = false, relaxed = false, limited = false, skills = false, connectors: ReadonlySet<string> = NO_CONNECTORS) => !(limited && !relaxed && limitedRefuses(tool, connectors)) && (ALLOWED_TOOLS.includes(tool) || (skills && tool === SKILL_TOOL) || connectors.has(tool) || (web && WEB_TOOLS.includes(tool)) || (web && browser && (isBrowserTool(tool) || tool === BROWSER_HELP_TOOL)));

/** The ids of tool_result blocks in one stream-json line (a "user" message), for in-flight tracking. */
export function toolResultIds(line: string): string[] {
  let j: unknown;
  try { j = JSON.parse(line); } catch { return []; }
  if (!isObj(j) || j["type"] !== "user" || !isObj(j["message"]) || !Array.isArray(j["message"]["content"])) return [];
  return (j["message"]["content"] as unknown[]).flatMap((b) => (isObj(b) && b["type"] === "tool_result" && typeof b["tool_use_id"] === "string" ? [b["tool_use_id"]] : []));
}

/** The framed profile from the platform (spec 02.3): text only, bounded, no NUL. */
export const SYSTEM_MAX = 8000;
export const validSystem = (s: unknown): s is string => typeof s === "string" && s.length > 0 && s.length <= SYSTEM_MAX && !s.includes("\u0000");
/** The hook's tool rule: whether a tool may run in a turn with this web and browser setting (and D102 relaxed mode). */
export type Decide = (tool: string, web: boolean, browser: boolean, relaxed?: boolean, limited?: boolean, /** #642: the turn has skills (Claude only). */ skills?: boolean, /** #642 slice 2: the turn's full connector tool names (Claude only). */ connectors?: ReadonlySet<string>) => boolean;
export type TurnFn = (input: RunInput, signal: AbortSignal) => AsyncIterable<TurnLine>;
/**
 * A runner is its turn function and its own tool rule (lead on 9f58cc3): the service takes the rule from the runner it is
 * given, never a default, so a Codex runner can't end up with Claude's list (which allows `Bash`, Codex's own shell).
 */
export type Runner = TurnFn & { readonly decide: Decide; /** C3/D81: true only for a runner that can run a restricted turn (no built-in tools). */ readonly restricted?: boolean;
  /**
   * #642 slice 4: true for a runner that only an un-limited provider's account can reach (Codex: OpenAI, Gemini: Google). The
   * server marks every non-Claude turn `limited`; for these runners that means "not Claude", not "DeepSeek or OpenRouter", and
   * their own tool lists keep `vault_get` out, so their turns keep their connector bridges. [automapal-orcie-be-4]
   */
  readonly connectorsWhenLimited?: boolean };
export const withDecide = (fn: TurnFn, decide: Decide, extra: { restricted?: boolean; connectorsWhenLimited?: boolean } = {}): Runner => Object.assign(fn, { decide }, extra);

/**
 * D71: PATH with every folder the agent can write (its storage /data, /tmp, anything relative) moved after the system folders,
 * so a `node`, `sh` or `git` it installs there (with or without sudo) never comes before the image's own. Order kept otherwise.
 */
export function agentPath(path: string | undefined): string | undefined {
  if (path === undefined) return undefined;
  const parts = path.split(":").filter((p) => p !== "");
  const agents = (p: string) => !p.startsWith("/") || /^\/(data|tmp|home|root|var\/tmp|dev\/shm)(\/|$)/.test(p);
  return [...parts.filter((p) => !agents(p)), ...parts.filter(agents)].join(":");
}
/**
 * D71: where the agent's own installs go (npm -g, pip, go, cargo), set by the image (packages/agent/Dockerfile) and passed on to
 * the CLI and every command it runs. Fixed names, never a credential; without them `npm install -g` and `pip install` fail
 * without root.
 */
export const INSTALL_ENV = ["NPM_CONFIG_PREFIX", "PIP_BREAK_SYSTEM_PACKAGES", "GOPATH", "CARGO_HOME"] as const;
export function installEnv(src: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const k of INSTALL_ENV) { const v = src[k]; if (v !== undefined && /^[A-Za-z0-9/._-]{1,200}$/.test(v)) env[k] = v; }
  return env;
}
/**
 * D66: git's credential helpers, as command-line config (read after the system, global and repository files). The empty value
 * clears every helper named before it, url-scoped ones too, so only ours is left. Without this, a tainted turn could write
 * `credential.helper=store` (or a `!command` helper) into /data/.gitconfig or a repository's .git/config, and git would hand the
 * token to it after the next clean turn's authentication succeeded: git passes a working credential to every helper it knows.
 * Set wherever the hook token is (the helper needs it); a value from the service's environment never replaces it. git >= 2.31.
 */
export const GIT_HELPER_ENV: Readonly<Record<string, string>> = {
  GIT_CONFIG_COUNT: "2",
  GIT_CONFIG_KEY_0: "credential.helper", GIT_CONFIG_VALUE_0: "",
  GIT_CONFIG_KEY_1: "credential.helper", GIT_CONFIG_VALUE_1: "/usr/local/bin/git-credential-orcie",
};

/** The image's node, for the MCP servers the CLI starts (never looked up on PATH): the service's own. */
export const NODE_BIN = process.execPath;

/**
 * The environment the CLI gets: PATH (agentPath), HOME, LANG, TERM and GIT_TERMINAL_PROMPT (D66), the install locations (INSTALL_ENV), the hook's port and per-turn token with git's helper list (GIT_HELPER_ENV), and (D46) the tunnel's base URL
 * with the turn's model key. No provider credential is ever passed on: the container has none, and any key or token in the
 * service's own environment is dropped.
 */
export function claudeEnv(src: NodeJS.ProcessEnv, hook?: HookAccess, model?: ModelAccess, only?: string, tools?: ToolAccess): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const k of ["PATH", "HOME", "LANG", "TERM", "GIT_TERMINAL_PROMPT"]) if (src[k] !== undefined) env[k] = src[k];
  if (env["PATH"] !== undefined) env["PATH"] = agentPath(env["PATH"]);
  Object.assign(env, installEnv(src));
  if (hook) { env["AGENT_PORT"] = String(hook.port); env["ORCIE_HOOK_TOKEN"] = hook.token; Object.assign(env, GIT_HELPER_ENV); }
  // #372: the orcie-tool CLI in Bash reads these two, as the MCP server did from its own config.
  if (tools) { env["ORCIE_TOOL_URL"] = tools.url; env["ORCIE_TURN_TOKEN"] = tools.token; }
  if (model) { env["ANTHROPIC_BASE_URL"] = `${model.root}/anthropic`; env["ANTHROPIC_API_KEY"] = model.key; }
  // D112: on another provider's models the CLI's own family names (and its small model for titles) all mean the hired model: the tunnel allows no other.
  if (only !== undefined) for (const k of ["ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_SMALL_FAST_MODEL"]) env[k] = only;
  return env;
}

export const MCP_SERVER_PATH = "/app/dist/mcp.js";

/** Every built-in tool the CLI has, for a restricted turn's deny list (belt and braces beside `--tools ""`). */
export const RESTRICTED_DENIED: readonly string[] = ["Bash", "Read", "Write", "Edit", "MultiEdit", "NotebookEdit", "Glob", "Grep", "LS", "Task", "TodoWrite", "ToolSearch", "WebFetch", "WebSearch", "KillShell", "BashOutput", "ExitPlanMode", SKILL_TOOL, BROWSER_SERVER];

/**
 * A restricted turn (C3 peer turns, D81 guest turns): the CLI starts with no built-in tools at all and no MCP server at all,
 * so the `tools` list in its init line is empty and a turn that shows anything else is refused (see `restricted-gate.ts`).
 * No browser, never a resumed session, no settings from the container. Built from nothing else, so a restricted turn can't
 * pick up a tool a normal turn gets. `--strict-mcp-config` with an empty server list makes the CLI ignore every other MCP config.
 * `--no-session-persistence` (#199): the transcript is never written under ~/.claude, so a later or concurrent ordinary turn of the
 * agent, whose shell shares the container's home, can't read the peer's or guest's text from disk.
 */
export function restrictedClaudeArgs(input: RunInput): string[] {
  if (!validModel(input.model)) throw new Error("invalid model");
  if (input.sessionId !== undefined) throw new Error("a restricted turn is never resumed");
  // #642: no --plugin-dir ever, and --disable-slash-commands as a backstop, so no skill loads in a restricted turn.
  return ["-p", "--output-format", "stream-json", "--verbose", "--setting-sources", "", "--tools", "", "--strict-mcp-config", "--no-session-persistence", "--disable-slash-commands",
    "--disallowedTools", RESTRICTED_DENIED.join(","), "--model", input.model,
    ...(input.system !== undefined ? (validSystem(input.system) ? ["--append-system-prompt", input.system] : (() => { throw new Error("invalid system text"); })()) : []),
    "--mcp-config", JSON.stringify({ mcpServers: {} })];
}

/**
 * The token window at which Claude Code auto-compacts a resumed session (the CLI's minimum). Bounding it caps the cached
 * transcript that is re-sent on every model call — the dominant, previously-invisible Claude input cost. Only Anthropic's own
 * models use it; `limited` providers (DeepSeek, OpenRouter) keep their own larger windows and default compaction.
 */
export const CLAUDE_AUTOCOMPACT_TOKENS = 100_000;

export function claudeArgs(input: RunInput): string[] {
  if (input.restricted === true) return restrictedClaudeArgs(input);
  if (!validModel(input.model)) throw new Error("invalid model");
  if (input.sessionId !== undefined && !validSession(input.sessionId)) throw new Error("invalid session");
  // The prompt goes through stdin, never argv. Headless runs cannot ask for permission, so the tools are an explicit allowlist (D29).
  // No user, project or local settings: the agent can write those files, so only managed settings (the hooks, D39) apply.
  if (input.skills !== undefined && !validSkills(input.skills)) throw new Error("invalid skills");
  const skills = input.skills ?? []; // #642: skills are text, so a limited turn keeps them
  if (input.connectorTools !== undefined && !validConnectorTools(input.connectorTools)) throw new Error("invalid connector tools");
  const held = input.limited === true && input.relaxed !== true; // D112: a limited turn outside relaxed mode has no vault and no browser
  const browser = input.web === true && input.browser === true && !held;
  const denied = [...(input.web === true ? [] : WEB_TOOLS), ...(browser ? BROWSER_DENIED : [BROWSER_SERVER]), ...(held ? VAULT_TOOL_NAMES : [])];
  // #372: the orcie MCP server now carries only the vault tools (D69); the rest are shell commands (orcie-tool) in the CLI's PATH.
  // #634: with the browser on, request_browser_help is an MCP tool too. Bash (its shell command) is refused after vault_get, and a
  // sign-in that stalls after vault_get is exactly when the agent needs the owner; the MCP call is decided as a platform tool.
  const mcpTools = [...CLAUDE_MCP_TOOLS, ...(browser ? [BROWSER_HELP_TOOL] : [])];
  const mcpAllow = mcpTools.map((t) => t.slice("mcp__orcie__".length));
  // #642 slice 2: one bridge entry per connector (mcp.ts lists that server's tools from the service); none without platform
  // tools or in a held turn. The server re-checks every call against the owner's current ticks.
  const connectors = input.tools && !held ? input.connectorTools ?? [] : [];
  const connectorNames = connectorToolNames(connectors);
  const servers: Record<string, unknown> = {
    ...Object.fromEntries(connectors.map((c) => [c.server, { command: NODE_BIN, args: [MCP_SERVER_PATH], env: { ORCIE_TOOL_URL: input.tools!.url, ORCIE_TURN_TOKEN: input.tools!.token, ORCIE_CONNECTOR: c.server, ORCIE_TOOL_ALLOW: c.tools.map((t) => t.name).join(",") } }])),
    ...(input.tools && !held ? { orcie: { command: NODE_BIN, args: [MCP_SERVER_PATH], env: { ORCIE_TOOL_URL: input.tools.url, ORCIE_TURN_TOKEN: input.tools.token, ORCIE_TOOL_ALLOW: mcpAllow.join(",") } } } : {}),
    ...(browser ? { browser: { command: NODE_BIN, args: [BROWSER_PIPE_PATH] } } : {}),
  };
  return ["-p", "--output-format", "stream-json", "--verbose", "--setting-sources", "",
    // Bound the re-sent cached transcript: only Anthropic's own models compact here (DeepSeek/OpenRouter, `limited`, keep their
    // own larger windows and default compaction). The CLI's minimum is 100k tokens.
    ...(input.limited !== true ? ["--autocompact", String(CLAUDE_AUTOCOMPACT_TOKENS)] : []),
    "--allowedTools", [...CLAUDE_BUILTIN_TOOLS, ...(held ? [] : mcpTools), ...(input.web === true ? WEB_TOOLS : []), ...(browser ? BROWSER_TOOLS : []), ...(skills.length ? [SKILL_TOOL] : []), ...connectorNames].join(","),
    ...(skills.length ? ["--plugin-dir", SKILLS_DIR] : []),
    ...(denied.length ? ["--disallowedTools", denied.join(",")] : []), "--model", input.model,
    ...(input.sessionId ? ["--resume", input.sessionId] : []),
    // Appended on every call, resumed ones too, so the current profile always applies. argv without a shell: no quoting issues.
    ...(input.system !== undefined ? (validSystem(input.system) ? ["--append-system-prompt", input.tools ? `${input.system}\n\n${CLI_TOOLS_NOTE}${browser ? BROWSER_HELP_MCP_NOTE : ""}${skills.length ? `\n${skillsNote(skills)}` : ""}${connectors.length ? `\n${connectorsNote(connectors)}` : ""}` : input.system] : (() => { throw new Error("invalid system text"); })()) : []),
    ...(Object.keys(servers).length ? ["--mcp-config", JSON.stringify({ mcpServers: servers })] : [])];
}

/** Claude sees an image when it opens the file with Read: the turn says where each one is. */
export function imagesNote(images: readonly string[] | undefined): string {
  if (!images || images.length === 0) return "";
  return `\n\n[platform note] The images attached above are saved in your storage: ${images.join(", ")}. Open each with Read to see it before you answer.`;
}

/** The CLI's init line: `{"type":"system","subtype":"init","tools":[...]}`. Returns its tool names, or undefined for any other line. */
export function initTools(line: string): string[] | undefined {
  let j: unknown;
  try { j = JSON.parse(line); } catch { return undefined; }
  if (typeof j !== "object" || j === null) return undefined;
  const o = j as { type?: unknown; subtype?: unknown; tools?: unknown };
  if (o.type !== "system" || o.subtype !== "init") return undefined;
  return Array.isArray(o.tools) ? o.tools.map((t) => String(t)) : ["<unreadable tool list>"];
}

/** A short, stable fingerprint of an argument list: the real-CLI run saves it with each turn, so what was asked of the CLI is on the record. */
export const argvDigest = (args: readonly string[]): string => createHash("sha256").update(JSON.stringify(args)).digest("hex").slice(0, 16);

export const RESTRICTED_GATE_REFUSED = "restricted turn refused: the CLI did not confirm an empty tool list";

/** `extraArgs` is for the local hook test only (it passes `--settings`, as it cannot write managed settings); main.ts never sets it. */
/** Posted (as the agent's tainted reply) when a restricted reply held nothing but fake tool-call markup. */
export const RESTRICTED_NO_TOOLS_REPLY = "I can't run commands or use tools in this room. I can only answer in words.";
/** Posted (tainted) when a restricted turn hit its idle or total limit. Any partial text is discarded. */
export const RESTRICTED_TIMEOUT_REPLY = "I couldn't finish my answer in time. Please ask again.";
/** True unless the text is only identifier fragments: some token has no underscore. "_to_user" is a fragment; "👍" and "…" are answers, kept as written. */
export function readsAsProse(text: string): boolean {
  return text.split(/\s+/).some((w) => w !== "" && !w.includes("_"));
}
/** The tag names a tool call written as text can use. The strip, the check and the tests all read this one list. */
export const FAKE_CALL_TAGS = ["invoke", "function_calls", "function_results", "parameter", "tool_use", "tool_call", "tool_result"] as const;
const NAME_CHAR = /[A-Za-z0-9_:.-]/;
const isNameChar = (c: string | undefined) => c !== undefined && NAME_CHAR.test(c);
interface TagAt { end: number; closing: boolean; selfClosing: boolean; partial: boolean }
/** The fake-call tag starting at s[i] (a "<"), or undefined. Namespaces (x:invoke), any case and spaces after "<" or "</" are allowed. A "<" that runs off the end of the text as a prefix of a tag name is a partial tag. Linear in the tag's length. */
function tagAt(s: string, i: number): TagAt | undefined {
  let j = i + 1;
  while (s[j] === " " || s[j] === "\t" || s[j] === "\n" || s[j] === "\r") j++;
  let closing = false;
  if (s[j] === "/") { closing = true; j++; while (s[j] === " " || s[j] === "\t" || s[j] === "\n" || s[j] === "\r") j++; }
  const n0 = j;
  while (isNameChar(s[j])) j++;
  const name = s.slice(n0, j).toLowerCase();
  const local = name.slice(name.lastIndexOf(":") + 1);
  // Listed names, and any other name that looks like tool syntax: it has a namespace prefix ("x:name") or an underscore ("reply_to_user").
  const toolish = name.includes(":") || name.includes("_");
  if (j >= s.length) { // the text ends inside what could be a tag name
    return (local !== "" && FAKE_CALL_TAGS.some((t) => t.startsWith(local))) || (name !== "" && toolish) ? { end: s.length, closing, selfClosing: false, partial: true } : undefined;
  }
  if (!(FAKE_CALL_TAGS as readonly string[]).includes(local) && !toolish) return undefined;
  const gt = s.indexOf(">", j);
  if (gt < 0) return { end: s.length, closing, selfClosing: false, partial: true }; // an opening tag that never ends
  return { end: gt + 1, closing, selfClosing: s[gt - 1] === "/", partial: false };
}
/** True if the text holds anything that reads as a fake tool-call tag. */
export function hasFakeCall(text: string): boolean {
  for (let i = text.indexOf("<"); i >= 0; i = text.indexOf("<", i + 1)) if (tagAt(text, i)) return true;
  return false;
}
const STRIP_PASSES = 50;
/**
 * Removes tool-call markup the model wrote as text: every tag, and everything between an opening tag and its closing tag; an opening
 * tag with no end takes the rest of the text with it. Each pass is linear. Passes repeat while the text shrinks (removing a block can
 * join the halves of a new tag), up to a cap. `ok` is false if the cap was hit or markup is still there: the caller stores the fixed line.
 */
export function stripFakeCalls(text: string, maxPasses = STRIP_PASSES): { text: string; ok: boolean } {
  let t = text;
  for (let pass = 0; pass < maxPasses; pass++) {
    let out = "", depth = 0, keep = 0;
    for (let i = t.indexOf("<"); i >= 0;) {
      const tag = tagAt(t, i);
      if (!tag) { i = t.indexOf("<", i + 1); continue; }
      if (depth === 0) out += t.slice(keep, i);
      if (tag.partial) { depth = 1; keep = t.length; break; }
      if (tag.closing) depth = Math.max(0, depth - 1); else if (!tag.selfClosing) depth++;
      keep = tag.end;
      i = t.indexOf("<", tag.end);
    }
    if (depth === 0) out += t.slice(keep);
    if (out === t) return { text: t.trim(), ok: !hasFakeCall(t) };
    t = out;
  }
  return { text: "", ok: false };
}

/** A restricted turn never waits longer than this in total, nor this long without a byte from the CLI. A guest is never left waiting for a hung model call. */
export const RESTRICTED_TOTAL_MS = 35_000, RESTRICTED_IDLE_MS = 30_000, RESTRICTED_KILL_GRACE_MS = 3_000;
export function createClaudeRunner(opts: { bin?: string; cwd?: string; env?: NodeJS.ProcessEnv; extraArgs?: readonly string[]; /** Diagnostics only (the real-CLI script's --save-raw): every raw stdout line and stderr chunk of the CLI. Never set by main.ts. */ onRaw?: (stream: "stdout" | "stderr", text: string) => void; /** Limits of a restricted turn (tests shorten them). */ restrictedLimits?: { totalMs?: number; idleMs?: number; killGraceMs?: number } } = {}): Runner {
  return withDecide(async function* (input, signal) {
    // A restricted turn runs in a fresh empty folder: no CLAUDE.md, .mcp.json or notes of the agent's workspace can reach it.
    // Async: on a loaded disk a sync mkdtemp held the event loop (and every other turn's timers) for seconds. [automapal-orcie-be-2]
    const emptyDir = input.restricted === true ? await mkdtemp(join(tmpdir(), "orcie-restricted-")) : undefined;
    const child = spawn(opts.bin ?? "claude", [...claudeArgs(input), ...(opts.extraArgs ?? [])], { cwd: emptyDir ?? opts.cwd, env: claudeEnv(opts.env ?? process.env, input.hook, input.modelAccess, input.limited === true ? input.model : undefined, input.tools), stdio: ["pipe", "pipe", "pipe"] });
    if (child.pid !== undefined) input.hook?.onPid?.(child.pid);
    // SIGTERM, then SIGKILL after a short grace if the CLI hasn't closed: a stop from the caller (the service aborts when the
    // server drops the request) and our own limits both end a CLI that ignores SIGTERM.
    const kill = () => {
      child.kill("SIGTERM");
      setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); }, opts.restrictedLimits?.killGraceMs ?? RESTRICTED_KILL_GRACE_MS).unref();
    };
    signal.addEventListener("abort", kill, { once: true });
    // A restricted turn has a hard total limit and an idle limit; hitting either ends the CLI and the turn posts the fixed line.
    let limitHit: "total" | "idle" | undefined;
    // Ends the CLI and stops reading: a child it left behind may hold the pipe open, and the guest must not wait for it.
    const stop = () => { kill(); child.stdout.destroy(); };
    let idleTimer: NodeJS.Timeout | undefined, totalTimer: NodeJS.Timeout | undefined;
    const idleMs = opts.restrictedLimits?.idleMs ?? RESTRICTED_IDLE_MS;
    const armIdle = () => { if (input.restricted !== true) return; if (idleTimer) clearTimeout(idleTimer); idleTimer = setTimeout(() => { limitHit ??= "idle"; stop(); }, idleMs); };
    if (input.restricted === true) { totalTimer = setTimeout(() => { limitHit ??= "total"; stop(); }, opts.restrictedLimits?.totalMs ?? RESTRICTED_TOTAL_MS); armIdle(); }
    child.stdin.end(input.restricted === true ? input.prompt : input.prompt + imagesNote(input.images));
    if (emptyDir) child.on("close", () => { try { rmSync(emptyDir, { recursive: true, force: true }); } catch { /* best effort */ } });
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => { stderr = (stderr + d.toString()).slice(-2000); opts.onRaw?.("stderr", d.toString()); });
    // The program may not start at all (missing binary): that is an "error" event and no "close", so it ends the turn here
    // instead of crashing the process or hanging; the stdin write then fails too, which is ignored.
    let spawnError: string | undefined;
    child.stdin.on("error", () => {});
    const exited = new Promise<number>((res) => {
      child.on("close", (c) => res(c ?? 1));
      child.on("error", (e) => { spawnError = e.message; res(127); child.stdout.destroy(); });
    });
    let buf = "";
    let failed = false;
    // A restricted turn runs only if the init line confirms an empty tool list. Until it does, nothing from the CLI is passed on.
    let confirmed = input.restricted !== true;
    let refused = false;
    const heldText: string[] = [];
    // D150: tool name by call id, so a web/browser/platform call's result text never leaves the container in a turn line.
    const callTools = new Map<string, string>();
    const screened = (l: TurnLine): TurnLine => {
      if (l.type === "tool" && l.id !== undefined) callTools.set(l.id, l.name);
      if (l.type === "tool_end") {
        const name = callTools.get(l.id); callTools.delete(l.id);
        if (name !== undefined && !ioDetailTool(name))
          return { type: "tool_end", id: l.id, ok: l.ok, ...(l.reason ? { reason: l.reason } : {}), ...(l.exitCode !== undefined ? { exitCode: l.exitCode } : {}), ...(l.signal !== undefined ? { signal: l.signal } : {}) };
      }
      return l;
    };
    // What a restricted turn posts: the held text with any written tool call removed; the fixed line when nothing clean is left (or `force`).
    const flush = (force: boolean): TurnLine | undefined => {
      const joined = heldText.join("\n\n").trim(); heldText.length = 0;
      if (joined === "") return force ? { type: "text", text: RESTRICTED_NO_TOOLS_REPLY } : undefined;
      if (!hasFakeCall(joined)) return { type: "text", text: readsAsProse(joined) ? joined : RESTRICTED_NO_TOOLS_REPLY };
      const r = stripFakeCalls(joined);
      return { type: "text", text: r.ok && r.text !== "" && !hasFakeCall(r.text) && readsAsProse(r.text) ? r.text : RESTRICTED_NO_TOOLS_REPLY };
    };
    try {
      try {
      for await (const chunk of child.stdout) {
        armIdle();
        buf += (chunk as Buffer).toString();
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
          opts.onRaw?.("stdout", line);
          if (!confirmed) {
            const tools = initTools(line);
            if (tools === undefined) continue; // anything before the init line is dropped, never passed on
            if (tools.length > 0) { refused = true; failed = true; kill(); yield { type: "init", tools }; yield { type: "error", message: `${RESTRICTED_GATE_REFUSED} (it listed: ${tools.slice(0, 5).join(", ")})` }; return; }
            confirmed = true; yield { type: "init", tools }; continue;
          }
          if (input.hook?.onToolResult) for (const id of toolResultIds(line)) input.hook.onToolResult(id);
          for (const raw of parseClaudeLine(line, { serverTools: input.restricted === true })) {
            const l = screened(raw);
            // A restricted reply is held and checked as one text (a call can be split across blocks), then posted once at the end.
            if (input.restricted === true && l.type === "text") { heldText.push(l.text); continue; }
            if (l.type === "error") failed = true; yield l;
          }
        }
      }
      } catch (e) { if (limitHit === undefined) throw e; } // a read cut short by our own limit is the limit, not a failure
      if (limitHit !== undefined && !signal.aborted) {
        // A stalled turn says so, with its own line; any partial text is dropped.
        heldText.length = 0;
        yield { type: "text", text: RESTRICTED_TIMEOUT_REPLY };
        return;
      }
      if (!confirmed && !refused) {
        // No init line at all. If the CLI itself failed (not signed in, missing binary), say that; otherwise it is the gate that refused.
        const code0 = await exited;
        failed = true;
        if (spawnError !== undefined && !signal.aborted) yield { type: "error", message: `claude could not be started: ${spawnError}` };
        else if (code0 !== 0 && !signal.aborted) yield { type: "error", message: `claude exited with code ${code0}${stderr ? `: ${stderr.trim().split("\n").pop()}` : ""}` };
        else yield { type: "error", message: `${RESTRICTED_GATE_REFUSED} (no init line)` };
        return;
      }
      if (buf.trim()) for (const raw of parseClaudeLine(buf, { serverTools: input.restricted === true })) {
        const l = screened(raw);
        if (input.restricted === true && l.type === "text") { heldText.push(l.text); continue; }
        if (l.type === "error") failed = true; yield l;
      }
      { const f = signal.aborted ? undefined : flush(false); if (f) yield f; }
      const code = await exited;
      if (spawnError !== undefined && !signal.aborted) yield { type: "error", message: `claude could not be started: ${spawnError}` };
      else if (code !== 0 && !failed && !signal.aborted) yield { type: "error", message: `claude exited with code ${code}${stderr ? `: ${stderr.trim().split("\n").pop()}` : ""}` };
    } finally {
      if (idleTimer) clearTimeout(idleTimer);
      if (totalTimer) clearTimeout(totalTimer);
      signal.removeEventListener("abort", kill);
      kill();
      // However the turn ended (done, failed, never started, aborted), the restricted turn's folder goes too.
      if (emptyDir) { try { rmSync(emptyDir, { recursive: true, force: true }); } catch { /* best effort */ } }
    }
  }, toolAllowed, { restricted: true });
}
