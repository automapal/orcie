import { agentPath, GIT_HELPER_ENV, installEnv } from "./claude.js";
import { spawn } from "node:child_process";

/**
 * P1 (row P, ruling (c)): the one-shot command tool that replaces Codex's own shell. Codex runs with shell_tool off, so this
 * is its only way to run a command, and the call reaches the PreToolUse hook as `mcp__orcie__exec`, under the same /decide
 * policy as Claude's Bash. One call, one process tree, nothing left behind:
 * - `sh -c <command>`, stdin closed, so no later call can feed a running process (the write_stdin gap);
 * - under exec-reaper (reaper/reaper.c) in the container: a child subreaper, so whatever the command starts, after setsid or a
 *   double fork too, stays its descendant and is stopped and killed when sh exits, at the timeout or if this server dies.
 *   Without the reaper (a developer's machine) only the process group is killed, which a setsid child escapes;
 * - a minimal environment: PATH, HOME, LANG and TERM, plus the turn's hook port and token (as Claude's Bash has them), so git's
 *   credential helper (git-credential-orcie, D66) can ask for a granted code-host credential. The provider's token never
 *   reaches the command;
 * - output capped, in the workspace folder.
 */
export const EXEC_TOOL = {
  name: "exec",
  description: "Run one shell command in your workspace and get its output. Stdin is closed and every process it starts is stopped when it ends, so start nothing that has to keep running.",
  inputSchema: { type: "object", properties: {
    command: { type: "string", description: "The command, run with sh -c.", maxLength: 16_000 },
    timeoutSec: { type: "integer", minimum: 1, maximum: 600, description: "Stop it after this many seconds (default 120)." },
  }, required: ["command"], additionalProperties: false },
} as const;

export const EXEC_OUTPUT_MAX = 64 * 1024;
export interface ExecResult { text: string; isError: boolean }
const live = new Set<number>();

/**
 * The command's environment: never the parent's, so no provider token or key can leak into it. Only the turn's hook port and
 * token pass, well formed: git-credential-orcie needs them, and the server answers it only for a host the owner granted. With
 * them, git's helper list is fixed to that helper alone (GIT_HELPER_ENV, D66).
 */
export function execEnv(src: NodeJS.ProcessEnv, home: string): NodeJS.ProcessEnv {
  const port = src["AGENT_PORT"] ?? "", token = src["ORCIE_HOOK_TOKEN"] ?? "";
  const hook = /^\d{2,5}$/.test(port) && /^[A-Za-z0-9_-]{16,256}$/.test(token) ? { AGENT_PORT: port, ORCIE_HOOK_TOKEN: token, ...GIT_HELPER_ENV } : {};
  return { PATH: agentPath(src["PATH"]) ?? "/usr/local/bin:/usr/bin:/bin", HOME: home, LANG: src["LANG"] ?? "C.UTF-8", TERM: "dumb", ...installEnv(src), ...hook };
}

const killGroup = (pid: number) => { try { process.kill(-pid, "SIGKILL"); } catch { /* already gone */ } };
/** Kill every command still running; for the MCP server's exit. */
export function killAll() { for (const pid of live) killGroup(pid); live.clear(); }

export function runExec(args: unknown, opts: { cwd: string; env?: NodeJS.ProcessEnv; maxOut?: number; reaper?: string }): Promise<ExecResult> {
  const a = (args ?? {}) as Record<string, unknown>;
  const command = a["command"];
  if (typeof command !== "string" || command.length === 0 || command.length > 16_000 || command.includes("\u0000")) return Promise.resolve({ text: "command must be a non-empty string", isError: true });
  const t = a["timeoutSec"] ?? 120;
  if (typeof t !== "number" || !Number.isInteger(t) || t < 1 || t > 600) return Promise.resolve({ text: "timeoutSec must be 1 to 600", isError: true });
  const max = opts.maxOut ?? EXEC_OUTPUT_MAX;
  return new Promise((resolve) => {
    const [bin, argv] = opts.reaper ? [opts.reaper, [String(t), command]] : ["/bin/sh", ["-c", command]];
    const child = spawn(bin, argv, { cwd: opts.cwd, env: opts.env ?? execEnv(process.env, opts.cwd), stdio: ["ignore", "pipe", "pipe"], detached: true });
    const pid = child.pid;
    if (pid !== undefined) live.add(pid);
    let out = "", cut = false, timedOut = false;
    const take = (d: Buffer) => { if (out.length >= max) { cut = true; return; } out += d.toString(); if (out.length > max) { out = out.slice(0, max); cut = true; } };
    child.stdout.on("data", take); child.stderr.on("data", take);
    // The reaper keeps its own time (exit 124) and sweeps; this timer is the backstop: SIGTERM makes the reaper sweep too.
    const timer = setTimeout(() => { timedOut = true; if (pid === undefined) return; if (opts.reaper) { try { process.kill(pid, "SIGTERM"); } catch { /* gone */ } setTimeout(() => killGroup(pid), 3000).unref(); } else killGroup(pid); }, (t + (opts.reaper ? 5 : 0)) * 1000);
    const done = (code: number | null, err?: Error) => {
      clearTimeout(timer);
      // Whatever the command left running in its group goes with it.
      if (pid !== undefined) { killGroup(pid); live.delete(pid); }
      if (err) return resolve({ text: `could not run: ${err.message}`, isError: true });
      const reaperNote = opts.reaper && code === 126 ? "\n[some processes it started could not be stopped]" : opts.reaper && code === 143 && !timedOut ? "\n[stopped by the platform]" : "";
      const tail = `${cut ? `\n[output cut at ${max} bytes]` : ""}${timedOut ? `\n[stopped after ${t} s]` : ""}${reaperNote}\n[exit ${code ?? "killed"}]`;
      resolve({ text: out + tail, isError: timedOut || code !== 0 });
    };
    child.on("error", (e) => done(null, e));
    // sh exits first; a background child would keep the pipes (and "close") open, so its group is killed right then.
    let code: number | null = null;
    child.on("exit", (c) => { code = c; if (opts.reaper && c === 124) timedOut = true; if (pid !== undefined) killGroup(pid); });
    child.on("close", () => done(code));
  });
}
