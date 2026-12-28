// The Codex runner (row P, P1): `codex exec --json`, headless, behind the same turn stream, hooks, sweep and model tunnel
// as the Claude runner. Everything that decides what Codex may do is on this command line or in the image's config, never in
// anything the model can influence: the prompt goes through stdin, the profile is the owner's text.
import { spawn } from "node:child_process";
import { lstatSync, rmSync } from "node:fs";
import { join } from "node:path";
import { agentPath, installEnv, GIT_HELPER_ENV, NODE_BIN, ALLOWED_TOOLS, VAULT_TOOL_NAMES, MCP_SERVER_PATH, BROWSER_PIPE_PATH, BROWSER_HELP_TOOL, isBrowserTool, withDecide, validModel, validSession, ranId, validSystem, type Runner, type RunInput, type TurnLine, type HookAccess, type ModelAccess } from "./claude.js";
import { type ConnectorTools, connectorsNote, validConnectorTools } from "./connectors.js";
import { copyTurnSkills, removeTree } from "./skills-copy.js";

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const NAME = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Built-in features switched off (the 0.174 spike, docs ARCHITECTURE row P). `shell_tool` takes away `exec_command` and
 * `write_stdin` (the confirmed hook bypass); one-shot commands come from our MCP `exec` tool instead.
 * `plugins` also stops the curated-plugin sync from github.com/openai/plugins at start-up; `remote_plugin`, `plugin_sharing` and
 * `skill_mcp_dependency_install` are its network-facing neighbours (measured with strace: with these off, the CLI connects only
 * to the tunnel). `memories` is off by default in 0.174 and pinned off anyway (D30: nothing from a tainted turn carries into
 * later threads); codex-gate proves both.
 */
export const CODEX_DISABLED_FEATURES: readonly string[] = ["shell_tool", "multi_agent", "view_image", "apps", "plugins", "remote_plugin", "plugin_sharing",
  "skill_mcp_dependency_install", "memories", "browser_use", "computer_use", "in_app_browser", "image_generation", "goals"];
/**
 * What the PreToolUse hook may allow for a Codex agent (row P, ruling (c)): the platform's MCP tools, as for Claude, plus our
 * one-shot `exec`, which only the Codex runner's MCP server offers. Not Claude's built-ins: Codex reports its own shell to the
 * hook as `Bash`, so leaving those out refuses that shell even if a feature ever brought it back. No web tools (hosted web
 * search is off in P1), no browser tools outside D102 relaxed mode. `apply_patch` is Codex's file edit, allowed like Claude's
 * Write/Edit; the hook's deny and the server's vault-egress rule still refuse it. Default deny for everything else.
 */
export const CODEX_EXEC_TOOL = "mcp__orcie__exec";
// Outside relaxed mode Codex has no vault_get: its exec is decided in the container only, so the server's egress rules after a vault
// get (D37) could not hold. It does get vault_fill, vault_list and vault_request (CODEX_VAULT_TOOLS, D151 Part A); the server decides
// each call per tool. D102: in relaxed mode the owner lifts the vault_get limit too.
export const CODEX_ALLOWED_TOOLS: readonly string[] = [...ALLOWED_TOOLS.filter((t) => t.startsWith("mcp__orcie__") && !VAULT_TOOL_NAMES.includes(t)), CODEX_EXEC_TOOL];
/**
 * D151 Part A: outside relaxed mode Codex gets the vault tools that never put a secret into the model's context. vault_get stays
 * Claude-only (it would, and Codex's post-get lockdown is enforced inside the container). vault_fill is in the list only while
 * VAULT_FILL_ENABLED (ALLOWED_TOOLS); the server decides every call, whatever this list says.
 */
export const CODEX_VAULT_TOOLS: readonly string[] = ALLOWED_TOOLS.filter((t) => t === "mcp__orcie__vault_list" || t === "mcp__orcie__vault_request" || t === "mcp__orcie__vault_fill");
const NO_CONNECTORS: ReadonlySet<string> = new Set();
/**
 * D129: with web and browser on, the browser tools (the same named list as Claude's, never a prefix) and request_browser_help,
 * in any mode: the guard after vault_get is the sidecar's (hold.mjs, egress.mjs), not this runtime's. D102 relaxed mode
 * (owner's #102 and the row's (c)) adds the vault tools. The server still decides every call (/decide).
 */
export const codexToolAllowed = (tool: string, web = false, browser = false, relaxed = false, _limited = false, _skills = false, connectors: ReadonlySet<string> = NO_CONNECTORS) => CODEX_ALLOWED_TOOLS.includes(tool)
  || tool === "apply_patch"
  // #642 slice 4: the turn's ticked connector tools (`mcp__<server>__<tool>`, the name Codex reports), and no others.
  || connectors.has(tool)
  || (web && browser && (isBrowserTool(tool) || tool === BROWSER_HELP_TOOL))
  || (relaxed && VAULT_TOOL_NAMES.includes(tool))
  || CODEX_VAULT_TOOLS.includes(tool);
/**
 * The models a ChatGPT login offers (gpt-6-luna and gpt-5.6-luna measured on the owner's account; gpt-6.3-astra from the 0.180.0
 * catalog, which needs Codex 0.177.0 or later). All are code-mode only; reviewed in D65 (openai-rules.ts).
 */
export const CODEX_MODELS: readonly string[] = ["gpt-6-luna", "gpt-5.6-luna", "gpt-6.3-astra"];

/**
 * A TOML basic string. JSON's escapes are TOML's, except that TOML also refuses a raw DEL and has no lone surrogates: DEL
 * is escaped, a lone surrogate becomes U+FFFD.
 */
export function tomlString(s: string): string {
  const fixed = s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "�");
  return JSON.stringify(fixed).replace(/\u007f/g, "\\u007F");
}

/** Arguments for one turn. Throws on anything malformed, and without the model tunnel (D46: no key ever enters the container). */
/** `mcpPath` is for tests only (CI has the build in the checkout); the image uses MCP_SERVER_PATH. */
export function codexArgs(input: RunInput, opts: { reaper?: string | undefined; execCwd?: string | undefined; mcpPath?: string | undefined } = {}): string[] {
  // C3/D81: a restricted turn needs the shell, patch and file tools off, which this runner cannot guarantee yet (GAPS); refuse it.
  if ((input as { restricted?: boolean }).restricted === true) throw new Error("restricted turns are not supported by this runner");
  if (!validModel(input.model) || !CODEX_MODELS.includes(input.model)) throw new Error("model not approved for the Codex runner");
  if (input.sessionId !== undefined && !validSession(input.sessionId)) throw new Error("invalid session");
  if (input.system !== undefined && !validSystem(input.system)) throw new Error("invalid system text");
  if (!input.modelAccess) throw new Error("the Codex runner needs the model tunnel");
  if (input.connectorTools !== undefined && !validConnectorTools(input.connectorTools)) throw new Error("invalid connector tools");
  const c = (kv: string) => ["-c", kv];
  // #642 slice 4: one bridge per connector, as claudeArgs: mcp.ts in connector mode, listing only the ticked tools. It gets the
  // turn's tool URL and token only: no ORCIE_LOCAL_EXEC (exec is orcie's) and no hook token. Never without tools.
  const connectors: ConnectorTools = input.tools ? input.connectorTools ?? [] : [];
  const mcpEnv: Record<string, string> = { ORCIE_LOCAL_EXEC: "1", ...(opts.reaper ? { ORCIE_EXEC_REAPER: opts.reaper } : {}), ...(opts.execCwd ? { ORCIE_EXEC_CWD: opts.execCwd } : {}),
    ...(input.tools ? { ORCIE_TOOL_URL: input.tools.url, ORCIE_TURN_TOKEN: input.tools.token } : {}),
    // exec asks /decide itself before it runs (fails closed without these).
    ...(input.hook ? { AGENT_PORT: String(input.hook.port), ORCIE_HOOK_TOKEN: input.hook.token } : {}) };
  const env = Object.entries(mcpEnv).map(([k, v]) => `${k}=${tomlString(v)}`).join(",");
  return ["exec", "--json", "--skip-git-repo-check", "--ignore-user-config",
    // Row P: Codex's own sandbox can't start under Docker's default seccomp, so the hardened container is the boundary and the
    // mode is fixed here. The PreToolUse hook (image config, pre-trusted) decides every call; nothing asks a person.
    "-s", "danger-full-access", ...c('approval_policy="never"'),
    ...CODEX_DISABLED_FEATURES.flatMap((f) => ["--disable", f]),
    ...c('web_search="disabled"'), ...c("analytics.enabled=false"),
    // D46: the model is reached only through this turn's tunnel, with the turn's model key.
    ...c('model_provider="orcie"'),
    ...c(`model_providers.orcie={name="orcie",base_url=${tomlString(`${input.modelAccess.root}/openai/v1`)},wire_api="responses",env_key="ORCIE_MODEL_KEY"}`),
    ...c(`mcp_servers.orcie={command=${tomlString(NODE_BIN)},args=[${tomlString(opts.mcpPath ?? MCP_SERVER_PATH)}],env={${env}}}`),
    // D129: the browser, as Claude's (the pipe to the sidecar's socket), with web and browser on, in any mode.
    ...(input.web === true && input.browser === true ? c(`mcp_servers.browser={command=${tomlString(NODE_BIN)},args=[${tomlString(BROWSER_PIPE_PATH)}]}`) : []),
    ...connectors.flatMap((k) => c(`mcp_servers.${k.server}={command=${tomlString(NODE_BIN)},args=[${tomlString(opts.mcpPath ?? MCP_SERVER_PATH)}],env={${connectorEnv(input.tools!.url, input.tools!.token, k.server, k.tools.map((t) => t.name))}}}`)),
    ...(input.system !== undefined || connectors.length > 0
      ? c(`developer_instructions=${tomlString([input.system, connectors.length > 0 ? connectorsNote(connectors) : undefined].filter((x) => x !== undefined).join("\n\n"))}`) : []),
    "-m", input.model,
    // D63: the turn's images, given to the model as image input (view_image stays off).
    ...(input.images ?? []).flatMap((p) => ["-i", p]),
    ...(input.sessionId ? ["resume", input.sessionId] : []),
    "-"]; // the prompt, from stdin
}

/** A connector bridge's env, as a TOML inline table body. Server names are bare-key safe (CONNECTOR_SERVER); values are quoted. */
const connectorEnv = (url: string, token: string, server: string, tools: readonly string[]) =>
  Object.entries({ ORCIE_TOOL_URL: url, ORCIE_TURN_TOKEN: token, ORCIE_CONNECTOR: server, ORCIE_TOOL_ALLOW: tools.join(",") }).map(([k, v]) => `${k}=${tomlString(v)}`).join(",");

/** The CLI's environment: no provider key (D46), the turn's model key, the hook's port and token, Codex's home. */
export function codexEnv(src: NodeJS.ProcessEnv, codexHome: string, hook?: HookAccess, model?: ModelAccess): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const k of ["PATH", "HOME", "LANG", "TERM"]) if (src[k] !== undefined) env[k] = src[k];
  if (env["PATH"] !== undefined) env["PATH"] = agentPath(env["PATH"]);
  Object.assign(env, installEnv(src));
  env["CODEX_HOME"] = codexHome;
  if (hook) { env["AGENT_PORT"] = String(hook.port); env["ORCIE_HOOK_TOKEN"] = hook.token; Object.assign(env, GIT_HELPER_ENV); }
  if (model) env["ORCIE_MODEL_KEY"] = model.key;
  return env;
}

/** Maps one line of `codex exec --json` (0.174) to turn lines. Unknown shapes give nothing. */
export function parseCodexLine(line: string): TurnLine[] {
  let j: unknown;
  try { j = JSON.parse(line); } catch { return []; }
  if (!isObj(j)) return [];
  const t = j["type"];
  // #454: a line that names the model (when this CLI version does) says which one ran.
  const ranM = ranId(j["model"]);
  const model: TurnLine[] = ranM ? [{ type: "ran", model: ranM }] : [];
  if (t === "thread.started") return [...model, ...(validSession(j["thread_id"]) ? [{ type: "session" as const, id: j["thread_id"] as string }] : [])];
  if (t === "turn.completed") {
    if (!isObj(j["usage"])) return model;
    const u = j["usage"];
    // Codex (OpenAI Responses): `input_tokens` is the TOTAL input, and `cached_input_tokens` is the subset served from cache
    // (#374: uncached input = input_tokens - cached_input_tokens; cacheRead = cached_input_tokens).
    const input = Math.max(0, num(u["input_tokens"]));
    const cached = Math.max(0, num(u["cached_input_tokens"]));
    return [...model, { type: "usage", inputTokens: Math.max(0, input - cached), cacheWriteTokens: 0, cacheReadTokens: cached, outputTokens: num(u["output_tokens"]) }];
  }
  if (t === "turn.failed") return [{ type: "error", message: isObj(j["error"]) && typeof j["error"]["message"] === "string" ? j["error"]["message"].slice(0, 500) : "turn failed" }];
  if (t === "error") return [{ type: "error", message: typeof j["message"] === "string" ? j["message"].slice(0, 500) : "turn failed" }];
  const item = j["item"];
  if (!isObj(item)) return [];
  if (t === "item.completed" && item["type"] === "agent_message") return typeof item["text"] === "string" && item["text"] !== "" ? [{ type: "text", text: item["text"] }] : [];
  if (t === "item.started" && item["type"] === "mcp_tool_call" && typeof item["server"] === "string" && NAME.test(item["server"]) && typeof item["tool"] === "string" && NAME.test(item["tool"]))
    return [{ type: "tool", name: `mcp__${item["server"]}__${item["tool"]}`, summary: "" }];
  if (t === "item.started" && item["type"] === "file_change") return [{ type: "tool", name: "apply_patch", summary: "" }];
  return [];
}

/**
 * Codex loads `$CODEX_HOME/.env` into its own environment at start, even with --ignore-user-config (QA, measured on 0.174), and
 * its PreToolUse hook inherits that environment. The agent can write `$CODEX_HOME`, so a planted `.env` could set
 * NODE_OPTIONS, LD_PRELOAD or a proxy for the hook and for Codex's own traffic. It is removed before every start, whatever it
 * is (file, link or folder); if it can't be, the turn is refused. The end-of-turn sweep has already ended the agent's own
 * processes, so nothing puts it back in between.
 */
export function removeCodexDotenv(codexHome: string): boolean {
  const p = join(codexHome, ".env");
  try { rmSync(p, { recursive: true, force: true }); } catch { /* checked below */ }
  try { lstatSync(p); return false; } catch (e) { return (e as NodeJS.ErrnoException).code === "ENOENT"; }
}

/**
 * `codexHome` is Codex's state directory (sessions, and the image's pre-trusted hook config); `reaper` and `execCwd` go to the
 * MCP server's exec tool. Like the Claude runner, the CLI's pid goes to the service (`hook.onPid`), so the end-of-turn sweep
 * spares a Codex CLI whose turn is still running.
 */
/**
 * #855: Codex reads skills from `$CODEX_HOME/skills/<name>/SKILL.md` (0.174, measured: with --ignore-user-config and plugins off
 * too) and lists them to the model, which reads one through exec. The folder is the turn's skills only, copied fresh from the
 * read-only snapshot before every start (writeCodexSkills); whatever the agent put there is removed first.
 * 0.174 also loads `$HOME/.agents/skills` and `<cwd>/.agents/skills` (measured; not the parent's, not `$HOME/.codex/skills`),
 * so a skill the agent planted there would load next turn: both are removed before every start, and the turn is refused if
 * either is still there.
 */
export const codexSkillsDir = (codexHome: string) => join(codexHome, "skills");
export function writeCodexSkills(codexHome: string, input: RunInput, src?: string, also: { home?: string; cwd?: string } = {}): void {
  if ((input as { restricted?: boolean }).restricted === true) throw new Error("restricted turns are not supported by this runner");
  for (const base of [also.home, also.cwd]) {
    if (!base) continue;
    const p = join(base, ".agents", "skills");
    removeTree(p);
    try { lstatSync(p); throw new Error("refused: an old Codex skill could not be removed"); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  }
  copyTurnSkills(codexSkillsDir(codexHome), input.skills, src);
}

/** `skillsDir` is for tests only (the image mounts the snapshot at SKILLS_DIR). */
export function createCodexRunner(opts: { bin?: string; cwd?: string; codexHome: string; reaper?: string; env?: NodeJS.ProcessEnv; mcpPath?: string; skillsDir?: string }): Runner {
  return withDecide(async function* (input, signal) {
    if (!removeCodexDotenv(opts.codexHome)) { yield { type: "error", message: "refused: Codex's .env could not be removed" }; return; }
    let args: string[];
    try { args = codexArgs(input, { reaper: opts.reaper, execCwd: opts.cwd, mcpPath: opts.mcpPath }); writeCodexSkills(opts.codexHome, input, opts.skillsDir, { home: (opts.env ?? process.env).HOME, cwd: opts.cwd ?? process.cwd() }); } catch (e) { yield { type: "error", message: e instanceof Error ? e.message : "refused" }; return; }
    const child = spawn(opts.bin ?? "codex", args, { cwd: opts.cwd, env: codexEnv(opts.env ?? process.env, opts.codexHome, input.hook, input.modelAccess), stdio: ["pipe", "pipe", "pipe"] });
    if (child.pid !== undefined) input.hook?.onPid?.(child.pid);
    const kill = () => child.kill("SIGTERM");
    signal.addEventListener("abort", kill, { once: true });
    child.stdin.end(input.prompt);
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => { stderr = (stderr + d.toString()).slice(-2000); });
    const exited = new Promise<number>((res) => child.on("close", (c) => res(c ?? 1)));
    let buf = "";
    let failed = false;
    const lines = function* (line: string) { for (const l of parseCodexLine(line)) { if (l.type === "error") failed = true; yield l; } };
    try {
      for await (const chunk of child.stdout) {
        buf += (chunk as Buffer).toString();
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, nl); buf = buf.slice(nl + 1); yield* lines(line); }
      }
      if (buf.trim()) yield* lines(buf);
      const code = await exited;
      if (code !== 0 && !failed && !signal.aborted) yield { type: "error", message: `codex exited with code ${code}${stderr ? `: ${stderr.trim().split("\n").pop()}` : ""}` };
    } finally {
      signal.removeEventListener("abort", kill);
      kill();
    }
  }, codexToolAllowed, { connectorsWhenLimited: true });
}
