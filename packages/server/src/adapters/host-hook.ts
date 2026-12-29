// D114 slice 2: the host agents' hook decision endpoint. Author: automapal-backend-dev.
// Claude Code's PreToolUse hook (host-agents/hooks/pre-tool.cjs, written by host-wiring) asks Orcie before every tool call, over
// the loopback listener, with the session's own tunnel key. Orcie allows a call only when all of these hold:
//   - the key belongs to a running host agent and the switch is on;
//   - an Orcie turn of that agent is running now (the owner typing straight into the tmux pane gets no tools);
//   - the tool is on HOST_TOOLS, by exact name;
//   - the turn's own decision allows it (the guest refusal and the D69 post-vault_get egress lockdown, as for a container agent).
// Anything else refuses, and so does the hook on any error, timeout or malformed answer (it allows only on `allow: true`).
import { existsSync, lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ConnectorTools, DecideTool, ToolDecisionResult, ToolHandler } from "../ports.js";
import { connectorName } from "../domain/activity.js";
import type { HostKeys } from "./host-tunnel.js";

/**
 * Claude Code's file tools, allowed only on a path inside the agent's own folder (lead, 2026-12-14): the real path of the target
 * (or of its nearest existing parent, for a new file) must be inside the folder's real path and not in Orcie's data folder.
 * Bash stays refused: it can't be confined to a folder, and on a host agent it runs with the owner's full rights (request #128).
 */
export const HOST_FILE_TOOLS: readonly string[] = ["Read", "Write", "Edit", "MultiEdit", "NotebookEdit"];
/** The file tools that change files: also refused under .git/, .claude/ and on .mcp.json (lead, 2026-12-14). */
export const HOST_WRITE_TOOLS: readonly string[] = ["Write", "Edit", "MultiEdit", "NotebookEdit"];
/**
 * The search tools, with the same folder check on their `path` (lead, 2026-12-14): the pattern (and Grep's `glob`) may not be
 * absolute or hold `..`, and the search folder is walked first: a symlink in it that leads out of the folder, a file with another
 * hard link, or more than HOST_SEARCH_MAX entries refuses the call (the hook sees the call, never its results).
 */
export const HOST_SEARCH_TOOLS: readonly string[] = ["Glob", "Grep"];
export const HOST_SEARCH_MAX = 10_000;

/**
 * The tools a host agent may call, by exact name: the file tools above (inside its folder) and Orcie's own tools. No Bash, no
 * vault (its lockdown is a guard against mistakes on the Mac, not a wall), no hiring, no Orcie files, no web and no browser.
 */
export const HOST_TOOLS: readonly string[] = [
  ...HOST_FILE_TOOLS, ...HOST_SEARCH_TOOLS,
  "ToolSearch",
  "mcp__orcie__remember", "mcp__orcie__recall", "mcp__orcie__read_room", "mcp__orcie__list_rooms", "mcp__orcie__send_message",
  "mcp__orcie__remind_me", "mcp__orcie__still_working", "mcp__orcie__task_next", "mcp__orcie__task_add", "mcp__orcie__task_finish", "mcp__orcie__self_update", "mcp__orcie__runbook_list", "mcp__orcie__runbook_read", "mcp__orcie__runbook_write", "mcp__orcie__runbook_delete",
  "mcp__orcie__list_reminders", "mcp__orcie__cancel_reminder",
  "mcp__orcie__promise_add", "mcp__orcie__promise_list", "mcp__orcie__promise_done", "mcp__orcie__promise_cancel",
  "mcp__orcie__ask_owner", "mcp__orcie__check_request", "mcp__orcie__use_approval", "mcp__orcie__report_status",
  // #1669: personal to-dos for a person in the room (never an approval, grants nothing).
  "mcp__orcie__list_todo_recipients", "mcp__orcie__assign_todo", "mcp__orcie__check_todo", "mcp__orcie__withdraw_todo",
];

/** The running turn of each host agent: its decision, from the router (taint, guests, the vault lockdown). */
export interface HostTurns {
  /**
   * Marks a turn as running; the returned function ends it. QA on 025dcd19: the router may run turns of one agent in several
   * conversations at once, but its one tmux session takes one turn at a time; a second begin while a turn is running returns
   * undefined and leaves the first turn's entry (its handler and decision) alone, so its calls never run in another's context.
   */
  begin(agentId: string, decide: DecideTool | undefined, call?: ToolHandler, connectors?: ConnectorTools, skills?: readonly string[]): (() => void) | undefined;
  /** `call` is the turn's own tool handler (slice 2b: Orcie's tools over MCP run through it, as a container agent's do). */
  current(agentId: string): HostTurn | undefined;
}
export interface HostTurn {
  readonly decide: DecideTool | undefined; readonly call: ToolHandler | undefined;
  /** #642 [automapal-orcie-be-4]: the full names (`mcp__<server>__<tool>`) of the connector tools the router offered this turn. */
  readonly connectors: ReadonlySet<string>;
  /** #642 slice 4 [automapal-orcie-be-4]: the skills the router passed this turn (none on a restricted turn). */
  readonly skills: readonly string[];
}

/** #642 slice 4: Claude Code's skill loader and the plugin name of Orcie's snapshot (domain/skills.ts PLUGIN_JSON). */
export const HOST_SKILL_TOOL = "Skill";
export const HOST_SKILLS_PLUGIN = "orcie-skills";
/** Whether a Skill call names one of the turn's skills, as `orcie-skills:<name>` only (a bare name could be a bundled skill). */
export function hostSkillAllowed(input: unknown, skills: readonly string[]): boolean {
  const s = typeof input === "object" && input !== null && !Array.isArray(input) ? (input as Record<string, unknown>)["skill"] : undefined;
  if (typeof s !== "string" || !s.startsWith(`${HOST_SKILLS_PLUGIN}:`)) return false;
  return skills.includes(s.slice(HOST_SKILLS_PLUGIN.length + 1));
}

/** The full connector tool names of a turn's list. */
export const hostConnectorNames = (c: ConnectorTools | undefined): ReadonlySet<string> => new Set((c ?? []).flatMap((s) => s.tools.map((t) => `mcp__${s.server}__${t.name}`)));
/** #642: a server name fit for a connector entry of a host agent's mcp.json (the router's own rules for connector names). */
export const hostConnectorServer = (s: string): boolean => connectorName(`mcp__${s}__x`)?.server === s;

export function createHostTurns(): HostTurns {
  const running = new Map<string, HostTurn>();
  return {
    begin(agentId, decide, call, connectors, skills) {
      if (running.has(agentId)) return undefined;
      const entry: HostTurn = { decide, call, connectors: hostConnectorNames(connectors), skills: [...(skills ?? [])] };
      running.set(agentId, entry);
      return () => { if (running.get(agentId) === entry) running.delete(agentId); };
    },
    current: (agentId) => running.get(agentId),
  };
}

const inside = (child: string, parent: string) => { const r = relative(parent, child); return r === "" || (!r.startsWith("..") && !isAbsolute(r)); };
// .native: the disk's own spelling, so on a Mac (letter case ignored) a path typed in other letter case compares equal to the folder it names.
const realOr = (p: string) => { try { return realpathSync.native(p); } catch { return undefined; } };

/**
 * Why a file tool's path is refused, or undefined when it is inside the folder. A relative path is taken from the folder (Claude
 * Code's working folder). Symlinks are followed: an existing target by its own real path, a new one by its nearest existing
 * parent's (what is left below that parent doesn't exist, so it holds no link). A file with more than one hard link is refused:
 * its other name may be anywhere on the Mac.
 */
export function hostFileRefusal(path: unknown, o: { folder: string; dataDir: string }): string | undefined {
  if (typeof path !== "string" || path.length === 0 || path.length > 4096 || path.includes("\0")) return "the file path could not be read";
  const folder = realOr(o.folder);
  if (!folder) return "this agent's folder is missing";
  const data = realOr(o.dataDir) ?? resolve(o.dataDir);
  const want = resolve(folder, path);
  let at = want; const rest: string[] = [];
  while (!existsSync(at) && !isLink(at)) { const up = dirname(at); if (up === at) return "the file path could not be read"; rest.unshift(at.slice(up.length + (up.endsWith(sep) ? 0 : 1))); at = up; }
  const base = realOr(at);
  if (!base) return "the file path leads nowhere"; // a dangling link
  const real = rest.length ? join(base, ...rest) : base;
  if (!inside(real, folder)) return "files outside this agent's folder are not available to it";
  if (inside(real, data)) return "Orcie's data folder is not available to agents";
  if (rest.length === 0) { try { const st = statSync(real); if (st.isFile() && st.nlink > 1) return "a file with another name elsewhere (a hard link) is not available"; } catch { return "the file could not be checked"; } }
  return undefined;
}
/**
 * Why a write is refused inside the folder: under a `.git` or `.claude` folder at any depth (git hooks; the Claude Code settings
 * and hooks that launch isolation locks out), or a `.mcp.json`. Compared without letter case (a Mac's disk usually ignores it).
 * The accepted risk (lead): .envrc, package.json scripts and Makefiles can still run as the owner later; the Hire warning says so.
 */
export function hostProtectedWrite(path: string, folder: string): string | undefined {
  const parts = relative(realOr(folder) ?? folder, path).split(sep).map((x) => x.toLowerCase());
  if (parts.slice(0, -1).some((x) => x === ".git" || x === ".claude") || parts.at(-1) === ".git" || parts.at(-1) === ".claude") return "files under .git or .claude are not available to agents on this Mac";
  if (parts.at(-1) === ".mcp.json") return ".mcp.json is not available to agents on this Mac";
  return undefined;
}

/** Why a search pattern is refused: absolute, from home, or with a `..` part. */
function patternRefusal(p: unknown): string | undefined {
  if (p === undefined) return undefined;
  if (typeof p !== "string" || p.length > 2000 || p.includes("\0")) return "the search pattern could not be read";
  if (isAbsolute(p) || p.startsWith("~") || p.split(/[\\/]/).includes("..")) return "a search pattern must stay inside this agent's folder";
  return undefined;
}

/** Walks the search folder without following links: a link out, a hard-linked file or too many entries refuses the search. */
export function hostSearchRefusal(input: Record<string, unknown>, tool: string, o: { folder: string; dataDir: string }, max = HOST_SEARCH_MAX): string | undefined {
  const pat = tool === "Glob" ? patternRefusal(input["pattern"] ?? "") : patternRefusal(input["glob"]);
  if (pat) return pat;
  const dir = input["path"] === undefined || input["path"] === null || input["path"] === "" ? o.folder : input["path"];
  const why = hostFileRefusal(dir, o);
  if (why) return why;
  const folder = realOr(o.folder)!; const data = realOr(o.dataDir) ?? resolve(o.dataDir);
  const start = realOr(resolve(folder, dir as string))!;
  let seen = 0; const todo = [start];
  while (todo.length) {
    const at = todo.pop()!;
    let names: string[]; try { names = readdirSync(at); } catch { continue; }
    for (const n of names) {
      if (++seen > max) return `the search folder has more than ${max} entries; search a smaller folder`;
      const p = join(at, n);
      let st; try { st = lstatSync(p); } catch { continue; }
      if (st.isSymbolicLink()) {
        const real = realOr(p);
        if (real && (!inside(real, folder) || inside(real, data))) return "the search folder holds a link that leads out of this agent's folder";
      } else if (st.isDirectory()) todo.push(p);
      else if (st.isFile() && st.nlink > 1) return "the search folder holds a file with another name elsewhere (a hard link)";
    }
  }
  return undefined;
}

/** The target's real path for the protected-path check (its nearest existing parent's, for a new file). */
function resolvedTarget(path: string, folder: string): string {
  let at = resolve(realOr(folder) ?? folder, path); const rest: string[] = [];
  while (!existsSync(at)) { const up = dirname(at); if (up === at) break; rest.unshift(at.slice(up.length + (up.endsWith(sep) ? 0 : 1))); at = up; }
  return join(realOr(at) ?? at, ...rest);
}
const isLink = (p: string) => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };

export interface HostHookDeps {
  keys: Pick<HostKeys, "who">;
  /** The agent's own folder and Orcie's data folder, for the file tools. */
  files(agentId: string): { folder: string; dataDir: string } | undefined;
  turns: HostTurns;
  enabled(): boolean;
  /** Whether the agent is a host agent now (laid off or not host: refused). */
  isHost(agentId: string): boolean;
  audit(agentId: string, detail: string): void;
  /** #642: the connector tools the agent has ticked now, for each connector's MCP entry's tools/list. Absent: none. */
  connectors?(agentId: string): ConnectorTools;
}

export const HOST_HOOK_MAX = 1024 * 1024;

/** One decision. `key` is the bearer the hook sent; `body` is {tool, input}. Never throws. */
export function hostHookDecide(d: HostHookDeps, key: string | undefined, body: unknown): ToolDecisionResult & { status: number } {
  const agentId = key ? d.keys.who(key) : undefined;
  if (!agentId) return { status: 401, allow: false, reason: "not a key of a running host agent" };
  const b = (typeof body === "object" && body !== null && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
  const tool = b["tool"];
  if (typeof tool !== "string" || tool.length === 0 || tool.length > 200) return { status: 400, allow: false, reason: "the call could not be read" };
  const label = tool.slice(0, 80);
  const refuse = (reason: string) => { d.audit(agentId, `refused ${label}: ${reason}`); return { status: 200, allow: false, reason }; };
  if (!d.enabled()) return refuse("host agents are turned off in Settings");
  if (!d.isHost(agentId)) return refuse("this agent is not a host agent");
  const turn = d.turns.current(agentId);
  if (!turn) return refuse("tools run only inside an Orcie turn");
  // #642 [automapal-orcie-be-4]: an owner's connector tool only when the router offered it this turn (ticked, an allowed provider,
  // not a restricted turn); the call itself is re-checked by the router (still ticked) when it comes in over MCP.
  const isConnector = connectorName(tool) !== undefined && turn.connectors.has(tool);
  // #642 slice 4 [automapal-orcie-be-4]: Skill only for one of the turn's own skills (the CLI also offers its bundled ones).
  if (tool === HOST_SKILL_TOOL) {
    if (!hostSkillAllowed(b["input"], turn.skills)) return refuse("that skill is not one of this agent's skills");
  } else if (!HOST_TOOLS.includes(tool) && !isConnector) return refuse(`${label} is not available to agents on this Mac`);
  const inp = (typeof b["input"] === "object" && b["input"] !== null && !Array.isArray(b["input"]) ? b["input"] : {}) as Record<string, unknown>;
  if (HOST_FILE_TOOLS.includes(tool) || HOST_SEARCH_TOOLS.includes(tool)) {
    const where = d.files(agentId);
    if (!where) return refuse("this agent's folder is missing");
    if (HOST_SEARCH_TOOLS.includes(tool)) {
      const why = hostSearchRefusal(inp, tool, where);
      if (why) return refuse(why);
    } else {
      const path = tool === "NotebookEdit" ? inp["notebook_path"] : inp["file_path"];
      const why = hostFileRefusal(path, where);
      if (why) return refuse(why);
      if (HOST_WRITE_TOOLS.includes(tool)) {
        const prot = hostProtectedWrite(resolvedTarget(path as string, where.folder), where.folder);
        if (prot) return refuse(prot);
      }
    }
  }
  // QA on b3f8d5fd: no decision function (a wiring slip) refuses; the router always passes one.
  if (!turn.decide) return refuse("the platform could not decide");
  let r: ToolDecisionResult;
  try { r = turn.decide(tool, b["input"] ?? null); } catch { r = { allow: false, reason: "the platform could not decide" }; }
  if (r.allow !== true) return refuse(typeof r.reason === "string" ? r.reason.slice(0, 300) : "refused by the platform");
  return { status: 200, allow: true };
}

/**
 * The PreToolUse hook script (run by the node Orcie names, never the folder's). It allows a call only on Orcie's explicit
 * `allow: true`; a refusal, a timeout, no answer, a bad answer or a crash blocks it (exit 2, the reason on stderr). The URL and
 * key come from the session's env (ORCIE_HOST_HOOK, ANTHROPIC_API_KEY), set by Orcie at launch.
 */
export const HOST_PRE_HOOK = `"use strict";
const block = (why) => { process.stderr.write("Orcie: " + why + "\\n"); process.exit(2); };
process.on("uncaughtException", () => block("the tool check failed"));
process.on("unhandledRejection", () => block("the tool check failed"));
const url = process.env.ORCIE_HOST_HOOK, key = process.env.ANTHROPIC_API_KEY;
if (!url || !/^http:\\/\\/127\\.0\\.0\\.1:\\d{2,5}\\/host-hook\\/decide$/.test(url) || !key) block("the tool check is not available");
const parts = []; let size = 0;
const t = setTimeout(() => block("the tool check could not read the call"), 5000);
process.stdin.on("data", (c) => { size += c.length; if (size > ${HOST_HOOK_MAX}) block("the call is too large"); parts.push(c); });
process.stdin.on("end", async () => {
  clearTimeout(t);
  let input; try { input = JSON.parse(Buffer.concat(parts).toString("utf8")); } catch { block("the tool check could not read the call"); }
  if (!input || typeof input.tool_name !== "string") block("the tool check could not read the call");
  const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), 10000);
  let d;
  try {
    const r = await fetch(url, { method: "POST", signal: ac.signal, headers: { authorization: "Bearer " + key, "content-type": "application/json" }, body: JSON.stringify({ tool: input.tool_name, input: input.tool_input ?? null }) });
    d = await r.json();
  } catch { block("the tool check did not answer"); } finally { clearTimeout(timer); }
  if (d && d.allow === true) { process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", permissionDecisionReason: "allowed by Orcie" } })); process.exit(0); }
  block(d && typeof d.reason === "string" ? d.reason.slice(0, 300) : "refused by Orcie");
});
`;
