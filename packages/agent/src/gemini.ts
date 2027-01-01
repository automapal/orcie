// The Gemini runner (D103): `gemini -p -o stream-json`, headless, behind the same turn stream, hooks, sweep and model tunnel as
// the Claude and Codex runners. What Gemini may do is decided by the settings this runner writes before every start and by the
// image's system settings, never by anything the model can influence: the prompt goes through stdin, the profile is the
// owner's text, and every built-in tool is off (tools.core = []), so the only tools are our MCP server's.
// Written against the pinned CLI (tools/versions.env GEMINI_CLI_VERSION), measured against a mock API.
import { spawn } from "node:child_process";
import { lstatSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentPath, installEnv, GIT_HELPER_ENV, validSkills, NODE_BIN, ALLOWED_TOOLS, BROWSER_HELP_TOOL, BROWSER_PIPE_PATH, BROWSER_TOOLS, VAULT_TOOL_NAMES, MCP_SERVER_PATH, isBrowserTool, withDecide, validModel, validSession, validSystem, type Runner, type RunInput, type TurnLine, type HookAccess, type ModelAccess } from "./claude.js";
import { type ConnectorTools, connectorsNote, validConnectorTools } from "./connectors.js";
import { CODEX_EXEC_TOOL } from "./codex.js";
import { copyTurnSkills, removeTree } from "./skills-copy.js";

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/**
 * What the PreToolUse rule may allow for a Gemini agent (D103, as Codex): the platform's MCP tools and our one-shot `exec`,
 * not the vault tools (the server refuses them for this provider as well), no browser, no web. Default deny.
 */
export const GEMINI_ALLOWED_TOOLS: readonly string[] = [...ALLOWED_TOOLS.filter((t) => t.startsWith("mcp__orcie__") && !VAULT_TOOL_NAMES.includes(t)), CODEX_EXEC_TOOL];
/**
 * D102 relaxed mode, as for Codex (row D103: "D102 applies as it does to Codex"): the vault tools, and with web and browser on the
 * browser tools (the same named list as Claude's, never a prefix) and request_browser_help. The server still decides every call.
 */
export const geminiToolAllowed = (tool: string, web = false, browser = false, relaxed = false, _limited = false, skills = false, connectors: ReadonlySet<string> = NO_CONNECTORS) => GEMINI_ALLOWED_TOOLS.includes(tool)
  // #855: the CLI's skill loader, only on a turn with skills; the service then allows it only for one of the turn's own names.
  || (skills && tool === GEMINI_SKILL_TOOL)
  || (relaxed && (VAULT_TOOL_NAMES.includes(tool) || (web && browser && (isBrowserTool(tool) || tool === BROWSER_HELP_TOOL))))
  // #642 slice 4: the turn's ticked connector tools; the hook reports them as `mcp__<server>__<tool>` (from mcp_context).
  || connectors.has(tool);
const NO_CONNECTORS: ReadonlySet<string> = new Set();
/**
 * #855: the owner's skills, as a Gemini extension in the agent's own Gemini home (`.gemini/extensions/orcie-skills`, copied
 * fresh from the read-only snapshot before every start). The CLI lists them to the model and loads one with `activate_skill`
 * ({name}); it also has bundled skills, so the service allows the call only for a name in the turn's list.
 */
export const GEMINI_SKILL_TOOL = "activate_skill";
export const GEMINI_SKILLS_EXTENSION = "orcie-skills";
/** Whether an activate_skill call's input names one of the turn's own skills. */
export function geminiSkillCallAllowed(input: unknown, skills: readonly string[]): boolean {
  const n = typeof input === "object" && input !== null ? (input as Record<string, unknown>)["name"] : undefined;
  return typeof n === "string" && skills.includes(n);
}
/**
 * #642 slice 4: the turn's connectors, as claudeArgs: none without tools. Throws on a malformed list. Each gets a bridge
 * (mcp.ts in connector mode, the ticked tools only), its CLI names in tools.core and its own --allowed-mcp-server-names.
 */
export function geminiConnectors(input: RunInput): ConnectorTools {
  if (input.connectorTools !== undefined && !validConnectorTools(input.connectorTools)) throw new Error("invalid plugin tools");
  return input.tools ? input.connectorTools ?? [] : [];
}
/** The CLI's name for a connector tool. Built directly: a server name may hold `_`, which cliName's pattern does not take. */
const connectorCliName = (server: string, tool: string) => `mcp_${server}_${tool}`;
const cliName = (t: string) => t.replace(/^mcp__([A-Za-z0-9-]+)__/, "mcp_$1_");
/** The tool names the CLI is told about for a turn (tools.core): ours, and in relaxed mode the vault and, with a browser, its tools. */
export function geminiCoreTools(input: { relaxed?: boolean | undefined; web?: boolean | undefined; browser?: boolean | undefined }): string[] {
  const out = [...GEMINI_ALLOWED_TOOLS];
  if (input.relaxed === true) {
    out.push(...VAULT_TOOL_NAMES);
    if (input.web === true && input.browser === true) out.push(BROWSER_HELP_TOOL, ...BROWSER_TOOLS);
  }
  return [...new Set(out)].map(cliName);
}
/** The models the pinned CLI knows (the server narrows this to what the signed-in account offers). */
export const GEMINI_MODELS: readonly string[] = ["gemini-2.5-pro", "gemini-2.5-flash", "gemini-3-pro-preview", "gemini-3-flash-preview"];

/**
 * How the CLI is configured: its API-key mode, pointed at the model tunnel, with the turn's tunnel key as the "API key" (D46: no
 * Google credential ever enters the container). The CLI's own "Login with Google" mode can't be used in the container: it calls
 * Google's token-info and user-info endpoints directly (measured on 0.73), which the container can't reach. The server holds the
 * owner's Google sign-in and turns the tunnelled call into the account's Code Assist call (server/adapters/gemini-*.ts).
 */
export const GEMINI_AUTH_TYPE = "gemini-api-key";

/** The names the CLI gives our MCP tools (mcp_<server>_<tool>): the only tools it is told about (tools.core is an allowlist). */
export const GEMINI_CORE_TOOLS: readonly string[] = GEMINI_ALLOWED_TOOLS.map((t) => t.replace(/^mcp__orcie__/, "mcp_orcie_"));
/**
 * The BeforeTool hook, as in the Claude and Codex images: every call is asked of the agent service. Any non-zero exit is a block
 * (the CLI treats exit 1 as "don't block"), the timeout is well above the hook's own 10 s (the CLI fails open on a timeout), and
 * node runs without the variables a planted file could have set.
 */
export const GEMINI_HOOK_COMMAND = "/usr/bin/env -u NODE_OPTIONS -u NODE_PATH -u LD_PRELOAD -u LD_LIBRARY_PATH /usr/local/bin/node /app/dist/gemini-hook.js || exit 2";
export const geminiHooks = (command = GEMINI_HOOK_COMMAND) => ({ BeforeTool: [{ matcher: ".*", hooks: [{ type: "command", command, timeout: 30_000 }] }] });
export const GEMINI_HOOKS = geminiHooks();

export interface GeminiOpts { /** Tests only (the checkout has no /app): the hook command. */ hookCommand?: string | undefined; /** Tests only: the browser pipe command's arguments. */ browserPipeArgs?: readonly string[] | undefined; reaper?: string | undefined; execCwd?: string | undefined; mcpPath?: string | undefined; /** Tests only: the skills snapshot (the image mounts it at SKILLS_DIR). */ skillsDir?: string | undefined }

/** The settings file for one turn. Throws on anything malformed, and without the model tunnel (no credential ever enters the container). */
export function geminiSettings(input: RunInput, opts: GeminiOpts = {}): Record<string, unknown> {
  if ((input as { restricted?: boolean }).restricted === true) throw new Error("restricted turns are not supported by this runner");
  if (!validModel(input.model) || !GEMINI_MODELS.includes(input.model)) throw new Error("model not approved for the Gemini runner");
  if (input.sessionId !== undefined && !validSession(input.sessionId)) throw new Error("invalid session");
  if (input.system !== undefined && !validSystem(input.system)) throw new Error("invalid system text");
  if (!input.modelAccess) throw new Error("the Gemini runner needs the model tunnel");
  const env: Record<string, string> = { ORCIE_LOCAL_EXEC: "1", ...(opts.reaper ? { ORCIE_EXEC_REAPER: opts.reaper } : {}), ...(opts.execCwd ? { ORCIE_EXEC_CWD: opts.execCwd } : {}),
    ...(input.tools ? { ORCIE_TOOL_URL: input.tools.url, ORCIE_TURN_TOKEN: input.tools.token } : {}),
    // exec asks /decide itself before it runs (fails closed without these).
    ...(input.hook ? { AGENT_PORT: String(input.hook.port), ORCIE_HOOK_TOKEN: input.hook.token } : {}) };
  const connectors = geminiConnectors(input);
  if (input.skills !== undefined && !validSkills(input.skills)) throw new Error("invalid skills");
  const skills = input.skills ?? [];
  return {
    // An allowlist: only our MCP tools (the platform's, and exec), so no shell, no file tools, no web, no memory, no sub-agents,
    // and the model is not even told about the vault or the browser (measured: with core set, the model is offered exactly these).
    // #855: with skills, activate_skill too, in `allowed` as well: the CLI's headless policy otherwise denies it before any hook
    // runs (policies/write.toml, interactive=false). `allowed` only skips the CLI's own confirmation; the BeforeTool hook still
    // decides the call (measured on 0.73 with the real CLI, gemini.test.ts).
    tools: { core: [...geminiCoreTools(input), ...connectors.flatMap((k) => k.tools.map((t) => connectorCliName(k.server, t.name))), ...(skills.length ? [GEMINI_SKILL_TOOL] : [])],
      ...(skills.length ? { allowed: [GEMINI_SKILL_TOOL] } : {}) },
    hooks: opts.hookCommand ? geminiHooks(opts.hookCommand) : GEMINI_HOOKS, hooksConfig: { enabled: true }, security: { auth: { selectedType: GEMINI_AUTH_TYPE }, folderTrust: { enabled: false } },
    mcpServers: { orcie: { command: NODE_BIN, args: [opts.mcpPath ?? MCP_SERVER_PATH], env, trust: true },
      // D102 (c), as for Codex: the browser through the pipe to the sidecar's socket, only in relaxed mode with web and browser on.
      ...(input.relaxed === true && input.web === true && input.browser === true ? { browser: { command: NODE_BIN, args: [...(opts.browserPipeArgs ?? [BROWSER_PIPE_PATH])], trust: true } } : {}),
      // #642 slice 4: the turn's tool URL and token only: no ORCIE_LOCAL_EXEC (exec is orcie's) and no hook token.
      ...Object.fromEntries(connectors.map((k) => [k.server, { command: NODE_BIN, args: [opts.mcpPath ?? MCP_SERVER_PATH],
        env: { ORCIE_TOOL_URL: input.tools!.url, ORCIE_TURN_TOKEN: input.tools!.token, ORCIE_CONNECTOR: k.server, ORCIE_TOOL_ALLOW: k.tools.map((t) => t.name).join(",") }, trust: true }])) },
    privacy: { usageStatisticsEnabled: false },
    telemetry: { enabled: false },
  };
}

// No system-settings layer: the CLI's GEMINI_CLI_SYSTEM_SETTINGS_PATH file had no effect in 0.73 (measured: neither tools.core
// nor hooks from it applied), so nothing relies on one. The per-turn settings below are rewritten before every start, replacing
// whatever the agent left in the home; the hook and the server's refusals are the gates.

/** Arguments for one turn. The prompt comes from stdin; the profile is in the context file (see writeGeminiHome). */
export function geminiArgs(input: RunInput): string[] {
  if (!validModel(input.model) || !GEMINI_MODELS.includes(input.model)) throw new Error("model not approved for the Gemini runner");
  if (input.sessionId !== undefined && !validSession(input.sessionId)) throw new Error("invalid session");
  return ["-m", input.model, "-o", "stream-json", "--skip-trust", "--approval-mode", "default", "--allowed-mcp-server-names", "orcie",
    ...(input.relaxed === true && input.web === true && input.browser === true ? ["--allowed-mcp-server-names", "browser"] : []),
    ...geminiConnectors(input).flatMap((k) => ["--allowed-mcp-server-names", k.server]),
    ...(input.sessionId ? ["--resume", input.sessionId] : []), "-p", ""];
}

/** The CLI's environment: no credential (D46), the turn's tunnel key as its API key, the hook's port and token, Gemini's home. */
export function geminiEnv(src: NodeJS.ProcessEnv, geminiHome: string, hook?: HookAccess, model?: ModelAccess): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const k of ["PATH", "HOME", "LANG", "TERM"]) if (src[k] !== undefined) env[k] = src[k];
  if (env["PATH"] !== undefined) env["PATH"] = agentPath(env["PATH"]);
  Object.assign(env, installEnv(src));
  env["GEMINI_CLI_HOME"] = geminiHome;
  env["GEMINI_FORCE_FILE_STORAGE"] = "true";
  env["GEMINI_CLI_NO_RELAUNCH"] = "true";
  env["NO_BROWSER"] = "true";
  if (hook) { env["AGENT_PORT"] = String(hook.port); env["ORCIE_HOOK_TOKEN"] = hook.token; Object.assign(env, GIT_HELPER_ENV); }
  if (model) { env["GEMINI_API_KEY"] = model.key; env["GOOGLE_GEMINI_BASE_URL"] = `${model.root}/gemini`; }
  return env;
}

/** Maps one line of `gemini -o stream-json` (0.73) to turn lines. Unknown shapes give nothing. */
export function parseGeminiLine(line: string): TurnLine[] {
  let j: unknown;
  try { j = JSON.parse(line); } catch { return []; }
  if (!isObj(j)) return [];
  const t = j["type"];
  if (t === "init") return validSession(j["session_id"]) ? [{ type: "session", id: j["session_id"] }] : [];
  if (t === "message") return j["role"] === "assistant" && typeof j["content"] === "string" && j["content"] !== "" ? [{ type: "text", text: j["content"] }] : [];
  if (t === "tool_use" && typeof j["tool_name"] === "string" && /^[A-Za-z0-9_.-]{1,100}$/.test(j["tool_name"])) return [{ type: "tool", name: j["tool_name"].replace(/^mcp_orcie_/, "mcp__orcie__"), summary: "" }];
  if (t === "error") return [{ type: "error", message: typeof j["message"] === "string" ? j["message"].slice(0, 500) : "turn failed" }];
  if (t === "result") {
    const out: TurnLine[] = [];
    if (j["status"] === "error") out.push({ type: "error", message: isObj(j["error"]) && typeof j["error"]["message"] === "string" ? j["error"]["message"].slice(0, 500) : "turn failed" });
    if (isObj(j["stats"])) {
      // #374: the CLI's stream-json stats (convertToStreamStats) send input_tokens = the whole prompt including cached tokens,
      // `cached` = the cached part and `input` = prompt minus cached. With `cached` present, cache read is `cached` and the
      // uncached input is `input` (or input_tokens - cached, never negative); else fall back to other cache field names, else 0.
      const st = j["stats"];
      const cacheWrite = num(st["cache_creation_input_tokens"]) || num(st["cache_write_tokens"]);
      const cached = num(st["cached"]);
      const cacheRead = cached || num(st["cached_tokens"]) || num(st["cache_read_input_tokens"]) || num(st["cached_content_token_count"]);
      const inputTokens = cached > 0 ? (typeof st["input"] === "number" ? num(st["input"]) : Math.max(0, num(st["input_tokens"]) - cached)) : num(st["input_tokens"]);
      out.push({ type: "usage", inputTokens, cacheWriteTokens: cacheWrite, cacheReadTokens: cacheRead, outputTokens: num(st["output_tokens"]) });
    }
    return out;
  }
  return [];
}

/**
 * Writes this turn's files into Gemini's home: the settings (replacing whatever the agent left there), the profile as the global
 * context file.
 * Removes a planted `.env` first, as the Codex runner does (the CLI loads `.env` files from its home and the working folder).
 */
export function writeGeminiHome(geminiHome: string, input: RunInput, opts: GeminiOpts = {}): void {
  const dir = join(geminiHome, ".gemini");
  for (const p of [join(geminiHome, ".env"), join(dir, ".env")]) {
    try { rmSync(p, { recursive: true, force: true }); } catch { /* checked below */ }
    try { lstatSync(p); throw new Error("refused: Gemini's .env could not be removed"); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, "settings.json"), JSON.stringify(geminiSettings(input, opts)), { mode: 0o600 });
  const connectors = geminiConnectors(input);
  writeFileSync(join(dir, "GEMINI.md"), [input.system, connectors.length > 0 ? connectorsNote(connectors) : undefined].filter((x) => x !== undefined).join("\n\n"), { mode: 0o600 });
  for (const f of ["oauth_creds.json", "google_accounts.json", "gemini-credentials.json"]) rmSync(join(dir, f), { force: true });
  writeGeminiSkills(geminiHome, input, opts.skillsDir);
}

/**
 * #855: the turn's skills as the one extension in Gemini's home. Every extension and every user skill folder the CLI reads
 * (`.gemini/extensions`, `.gemini/skills`, `.agents/skills`) is removed first, so nothing the agent left there loads (an
 * extension could bring its own MCP servers, hooks or context). With no skills there is no extension. The copy takes no hooks
 * and no .mcp.json, and the manifest is ours, so the extension brings skills only. Throws if a folder can't be removed.
 */
export function writeGeminiSkills(geminiHome: string, input: RunInput, src?: string): void {
  if ((input as { restricted?: boolean }).restricted === true) throw new Error("restricted turns are not supported by this runner");
  if (input.skills !== undefined && !validSkills(input.skills)) throw new Error("invalid skills");
  const exts = join(geminiHome, ".gemini", "extensions");
  for (const p of [exts, join(geminiHome, ".gemini", "skills"), join(geminiHome, ".agents", "skills")]) {
    removeTree(p);
    try { lstatSync(p); throw new Error("refused: an old Gemini extension or skill could not be removed"); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  }
  if (!input.skills?.length) return;
  const ext = join(exts, GEMINI_SKILLS_EXTENSION);
  mkdirSync(ext, { recursive: true, mode: 0o700 });
  writeFileSync(join(ext, "gemini-extension.json"), JSON.stringify({ name: GEMINI_SKILLS_EXTENSION, version: "1.0.0" }), { mode: 0o400 });
  copyTurnSkills(join(ext, "skills"), input.skills, src);
}

/** `geminiHome` is Gemini's state directory (sessions and the files written before each turn). */
export function createGeminiRunner(opts: GeminiOpts & { bin?: string; cwd?: string; geminiHome: string; env?: NodeJS.ProcessEnv; binArgs?: string[] }): Runner {
  return withDecide(async function* (input, signal) {
    try { writeGeminiHome(opts.geminiHome, input, opts); } catch (e) { yield { type: "error", message: e instanceof Error ? e.message : "refused" }; return; }
    const child = spawn(opts.bin ?? "gemini", [...(opts.binArgs ?? []), ...geminiArgs(input)], { cwd: opts.cwd, env: geminiEnv(opts.env ?? process.env, opts.geminiHome, input.hook, input.modelAccess) });
    if (child.pid !== undefined) input.hook?.onPid?.(child.pid);
    const kill = () => child.kill("SIGTERM");
    signal.addEventListener("abort", kill, { once: true });
    child.stdin.end(input.prompt);
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => { stderr = (stderr + d.toString()).slice(-2000); });
    const exited = new Promise<number>((res) => child.on("close", (c) => res(c ?? 1)));
    let buf = "";
    let failed = false;
    const lines = function* (line: string) { for (const l of parseGeminiLine(line)) { if (l.type === "error") failed = true; yield l; } };
    try {
      for await (const chunk of child.stdout) {
        buf += (chunk as Buffer).toString();
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, nl); buf = buf.slice(nl + 1); yield* lines(line); }
      }
      if (buf.trim()) yield* lines(buf);
      const code = await exited;
      if (code !== 0 && !failed && !signal.aborted) yield { type: "error", message: `gemini exited with code ${code}${stderr ? `: ${stderr.trim().split("\n").pop()}` : ""}` };
    } finally {
      signal.removeEventListener("abort", kill);
      kill();
    }
  }, geminiToolAllowed, { connectorsWhenLimited: true });
}
