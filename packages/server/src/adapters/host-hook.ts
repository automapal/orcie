// D114 slice 2: the host agents' hook decision endpoint. Author: automapal-backend-dev.
// Claude Code's PreToolUse hook (host-agents/hooks/pre-tool.cjs, written by host-wiring) asks Orcie before every tool call, over
// the loopback listener, with the session's own tunnel key. Orcie allows a call only when all of these hold:
//   - the key belongs to a running host agent and the switch is on;
//   - an Orcie turn of that agent is running now (the owner typing straight into the tmux pane gets no tools);
//   - the tool is on HOST_TOOLS, by exact name;
//   - the turn's own decision allows it (the guest refusal and the D69 post-vault_get egress lockdown, as for a container agent).
// Anything else refuses, and so does the hook on any error, timeout or malformed answer (it allows only on `allow: true`).
import { existsSync, lstatSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { DecideTool, ToolDecisionResult } from "../ports.js";
import type { HostKeys } from "./host-tunnel.js";

/**
 * Claude Code's file tools, allowed only on a path inside the agent's own folder (lead, 2026-12-14): the real path of the target
 * (or of its nearest existing parent, for a new file) must be inside the folder's real path and not in Orcie's data folder.
 * Bash stays refused: it can't be confined to a folder, and on a host agent it runs with the owner's full rights (request #128).
 */
export const HOST_FILE_TOOLS: readonly string[] = ["Read", "Write", "Edit"];

/**
 * The tools a host agent may call, by exact name: the file tools above (inside its folder) and Orcie's own tools. No Bash, no
 * vault (its lockdown is a guard against mistakes on the Mac, not a wall), no hiring, no Orcie files, no web and no browser.
 */
export const HOST_TOOLS: readonly string[] = [
  ...HOST_FILE_TOOLS,
  "ToolSearch",
  "mcp__orcie__remember", "mcp__orcie__recall", "mcp__orcie__read_room", "mcp__orcie__send_message",
  "mcp__orcie__remind_me", "mcp__orcie__still_working", "mcp__orcie__task_next", "mcp__orcie__task_add", "mcp__orcie__task_finish",
  "mcp__orcie__list_reminders", "mcp__orcie__cancel_reminder",
  "mcp__orcie__promise_add", "mcp__orcie__promise_list", "mcp__orcie__promise_done", "mcp__orcie__promise_cancel",
  "mcp__orcie__ask_owner", "mcp__orcie__check_request", "mcp__orcie__use_approval",
];

/** The running turn of each host agent: its decision, from the router (taint, guests, the vault lockdown). */
export interface HostTurns {
  /** Marks a turn as running; the returned function ends it (only that turn: a later turn's entry is left alone). */
  begin(agentId: string, decide: DecideTool | undefined): () => void;
  current(agentId: string): { decide: DecideTool | undefined } | undefined;
}

export function createHostTurns(): HostTurns {
  const running = new Map<string, { decide: DecideTool | undefined }>();
  return {
    begin(agentId, decide) {
      const entry = { decide };
      running.set(agentId, entry);
      return () => { if (running.get(agentId) === entry) running.delete(agentId); };
    },
    current: (agentId) => running.get(agentId),
  };
}

const inside = (child: string, parent: string) => { const r = relative(parent, child); return r === "" || (!r.startsWith("..") && !isAbsolute(r)); };
const realOr = (p: string) => { try { return realpathSync(p); } catch { return undefined; } };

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
  if (!HOST_TOOLS.includes(tool)) return refuse(`${label} is not available to agents on this Mac`);
  if (HOST_FILE_TOOLS.includes(tool)) {
    const where = d.files(agentId);
    const inp = b["input"];
    const path = typeof inp === "object" && inp !== null ? (inp as Record<string, unknown>)["file_path"] : undefined;
    const why = where ? hostFileRefusal(path, where) : "this agent's folder is missing";
    if (why) return refuse(why);
  }
  let r: ToolDecisionResult;
  try { r = turn.decide ? turn.decide(tool, b["input"] ?? null) : { allow: true }; } catch { r = { allow: false, reason: "the platform could not decide" }; }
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
