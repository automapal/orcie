// D150: the DeepSeek Harness runner. A `deepseek` agent's container runs dsh (the SDK stdio profile, `sdk-minimal`) instead of
// Claude Code: same turn contract, same hooks and MCP servers, same model tunnel. This file owns the per-turn launch patch, the
// tiny JSON-RPC client over the child's stdio and the mapping from the harness's session events to Orcie's turn lines.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ALLOWED_TOOLS, BROWSER_HELP_TOOL, BROWSER_PIPE_PATH, BROWSER_TOOLS, MCP_SERVER_PATH, NODE_BIN, TOOL_DETAIL_MAX, TOOL_IO_MAX, VAULT_TOOL_NAMES,
  agentPath, capChars, errorLine, installEnv, isBrowserTool, programName, ranId, validModel, validSession, validSystem, withDecide,
  type HookAccess, type ModelAccess, type Runner, type RunInput, type TurnLine,
} from "./claude.js";

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
/** A dsh tool name: words, dots, dashes and underscores; the platform's own names are longer but match this. */
const TOOL_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
/** A tool call id as dsh makes them, the same shape Claude's are. */
const TOOL_USE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Orcie's output-token ceiling; dsh's own default (256 000) is over it and the model proxy refuses such a body. */
export const DSH_MAX_TOKENS = 128_000;
/**
 * When dsh condenses a deepseek-flash conversation (1,048,576 context): the shipped 0.8 threshold would wait for ~839k, so a
 * long turn re-sent an ever-larger context on every step (fe-3's 52-step turn reached ~80k in ten minutes). Compact at ~262k,
 * keep the newest 8% (~74k) verbatim.
 */
export const DSH_COMPACT_THRESHOLD_RATIO = 0.25;
export const DSH_COMPACT_RETAIN_RATIO = 0.08;
export const DSH_PROFILE = "sdk-minimal";
/** The built-in tools a dsh turn has: what Claude's Read/Write/Edit/Glob/Grep/Bash do, plus `apply_patch` and `read_image`. */
export const DSH_BUILTIN_TOOLS: readonly string[] = ["bash", "read", "write", "edit", "apply_patch", "glob", "grep", "read_image"];

/** Whether a dsh turn gets the browser: web and browser on and not the held limited turn (same rule as the Claude runner). */
export const dshBrowserOn = (web: boolean, browser: boolean, relaxed: boolean, limited: boolean): boolean =>
  web === true && browser === true && !(limited === true && relaxed !== true);

/** The Orcie tools a dsh turn is offered: the same allowlist as the Claude runner, without the vault tools in a limited turn. */
export function dshOrcieTools(limited = false, relaxed = false, browser = false): string[] {
  const list = ALLOWED_TOOLS.filter((t) => t.startsWith("mcp__orcie__") && !(limited && !relaxed && VAULT_TOOL_NAMES.includes(t)));
  return browser ? [...list, BROWSER_HELP_TOOL] : list;
}
/** What the /decide hook may allow for a dsh turn: the built-ins, the Orcie tools, and the safe browser tools when browser is on. */
export function dshToolAllowed(tool: string, web = false, browser = false, relaxed = false, limited = false): boolean {
  const browserOn = dshBrowserOn(web, browser, relaxed, limited);
  if (browserOn && isBrowserTool(tool)) return BROWSER_TOOLS.includes(tool); // the denied three stay denied
  if (DSH_BUILTIN_TOOLS.includes(tool)) return true;
  return dshOrcieTools(limited, relaxed, browserOn).includes(tool);
}

/**
 * What a shell command runs, for the activity line: up to three distinct program names from its `&&`/`||`/`;`/`|`/newline
 * segments. A leading `cd …` is a prefix, not the job: reading only the first word turned every `cd /x && grep …` into
 * "bash cd" (50 such lines in one fe-3 turn looked like a loop). Only plain program names leave here, never arguments.
 */
export function dshBashSummary(command: string): string {
  const names: string[] = [];
  for (const part of command.slice(0, TOOL_DETAIL_MAX).split(/&&|\|\||[;|\n]/)) {
    const p = programName(part.trim());
    if (p === "" || p === "cd") continue;
    if (!names.includes(p)) names.push(p);
    if (names.length >= 3) break;
  }
  return names.length > 0 ? names.join(" · ") : programName(command.slice(0, TOOL_DETAIL_MAX));
}

/**
 * The files a patch names, from its header lines (dsh's patch syntax: `*** Add File: p`, `*** Update File: p`, `*** Delete File: p`,
 * and `*** Move to: q` after an update). A move reads `p → q`; paths as the model wrote them, joined with ", ". Empty when the
 * patch names none (or is not text yet).
 */
export function dshPatchFiles(patch: string): string {
  const files: Array<{ path: string; move?: string }> = [];
  for (const raw of patch.slice(0, TOOL_DETAIL_MAX * 8).split("\n")) {
    const line = raw.trimEnd();
    const head = ["*** Add File: ", "*** Update File: ", "*** Delete File: "].find((h) => line.startsWith(h));
    if (head !== undefined) {
      const p = line.slice(head.length).trim();
      if (p !== "") files.push({ path: p });
      continue;
    }
    if (line.startsWith("*** Move to: ") && files.length > 0 && files[files.length - 1]!.move === undefined) {
      const to = line.slice("*** Move to: ".length).trim();
      if (to !== "") files[files.length - 1]!.move = to;
    }
  }
  return capChars(files.map((f) => (f.move === undefined ? f.path : `${f.path} → ${f.move}`)).join(", "), TOOL_DETAIL_MAX);
}

/** A safe one-line activity detail for a dsh built-in (the same field choices Claude's own tools use; dsh's own row model). */
export function dshToolDetail(name: string, input: unknown): string {
  if (name === "bash") {
    if (!isObj(input)) return "";
    // dsh's own bash summary: the model's description (a required argument of its bash tool, already paid for in tokens), else
    // the programs its command runs.
    const description = typeof input["description"] === "string" ? input["description"].trim() : "";
    if (description !== "") return capChars(description, TOOL_DETAIL_MAX);
    return typeof input["command"] === "string" ? dshBashSummary(input["command"]) : "";
  }
  if (name === "apply_patch") return isObj(input) && typeof input["input"] === "string" ? dshPatchFiles(input["input"]) : "";
  const field = name === "read" || name === "write" || name === "edit" || name === "read_image" ? "file_path" : name === "glob" || name === "grep" ? "pattern" : undefined;
  if (field === undefined || !isObj(input) || typeof input[field] !== "string") return "";
  const v = input[field] as string;
  return [...v].length > TOOL_DETAIL_MAX ? [...v].slice(0, TOOL_DETAIL_MAX).join("") : v;
}

/** The text blocks of one tool result message, joined the way dsh's own result text is; a coded failure with no text reads as
 *  "Name: CODE" (dsh's `resultText`). */
function dshResultText(content: unknown, error?: unknown): string {
  const parts: string[] = [];
  if (Array.isArray(content)) {
    for (const b of content) if (isObj(b) && b["type"] === "text" && typeof b["text"] === "string") parts.push(b["text"]);
  }
  if (parts.length === 0 && isObj(error) && typeof error["name"] === "string" && typeof error["code"] === "string") parts.push(`${error["name"]}: ${error["code"]}`);
  return parts.reduce((all, p, i) => all + (i === 0 || all.endsWith("\n") ? "" : "\n") + p, "");
}

/**
 * D150: a bash call's end status from dsh's own result markers (`tool-bash/render.ts`), anchored at the very end as dsh's
 * `parseExitStatus` does: `[killed by signal: S]`, or `[exit code: N]` for a non-zero exit. dsh settles a failing command as a
 * completed call with the marker in its result text, so the runner turns it into ok: false with the code; a zero exit or any
 * other tool's text is returned unchanged. Only the marker is read, never the output around it.
 */
export function dshBashOutcome(line: Extract<TurnLine, { type: "tool_end" }>): TurnLine {
  if (!line.ok || typeof line.output !== "string") return line;
  const signal = /\n\[killed by signal: ([^\]\n]+)\]$/.exec(line.output);
  if (signal?.[1] !== undefined) {
    const s = capChars(signal[1].trim(), 32);
    return s === "" ? line : { ...line, ok: false, reason: "error", signal: s };
  }
  const exit = /\n\[exit code: (-?\d+)\]$/.exec(line.output);
  if (exit?.[1] !== undefined) {
    const code = Number(exit[1]);
    if (Number.isSafeInteger(code) && code !== 0) return { ...line, ok: false, reason: "error", exitCode: code };
  }
  return line;
}

/**
 * Maps one dsh session-log event (the `event` of a `session.event` notification) to Orcie's turn lines. Text comes from the
 * committed assistant message; a tool call is reported from `tool/call` (never from the message's own block, which would double
 * it); `tool/result` closes it; `assistant/message.usage` is this codebase's usage line; a failed turn is an error line. Unknown
 * event types and shapes give nothing, the way the Claude CLI's stream parser treats its unknowns.
 */
export function parseDshEvent(event: unknown): TurnLine[] {
  if (!isObj(event) || typeof event["type"] !== "string" || !isObj(event["data"])) return [];
  const data = event["data"];
  switch (event["type"]) {
    case "assistant/message": {
      const out: TurnLine[] = [];
      const message = isObj(data["message"]) ? data["message"] : undefined;
      const ranM = ranId(message?.["model"]) ?? ranId(data["model"]); // #454: the model the harness says answered
      if (ranM) out.push({ type: "ran", model: ranM });
      const content = message && Array.isArray(message["content"]) ? message["content"] : [];
      for (const b of content) {
        // DSH puts the step's reasoning in the same assistant message, before its text/tool-call blocks: show it as a Think row.
        if (isObj(b) && b["type"] === "reasoning" && typeof b["text"] === "string" && b["text"] !== "") out.push({ type: "thinking", text: b["text"] });
      }
      for (const b of content) {
        if (isObj(b) && b["type"] === "text" && typeof b["text"] === "string" && b["text"] !== "") out.push({ type: "text", text: b["text"] });
      }
      const usage = isObj(data["usage"]) ? data["usage"] : undefined;
      if (usage) {
        // #374: report all four buckets as DSH gives them; the server derives the legacy and priced totals.
        out.push({ type: "usage", inputTokens: num(usage["inputTokens"]), cacheWriteTokens: num(usage["cacheWriteTokens"]), cacheReadTokens: num(usage["cacheReadTokens"]), outputTokens: num(usage["outputTokens"]) });
      }
      return out;
    }
    case "tool/call": {
      const name = data["name"];
      if (typeof name !== "string" || !TOOL_NAME.test(name)) return [];
      const raw = typeof data["arguments"] === "string" ? data["arguments"] : undefined;
      let args: unknown;
      try { args = JSON.parse(raw ?? ""); } catch { args = undefined; }
      const id = typeof data["callId"] === "string" && TOOL_USE_ID.test(data["callId"]) ? data["callId"] : undefined;
      // The arguments travel as detail for the owner's on-demand view (D77); the server redacts them before storing.
      const input = raw !== undefined && raw !== "" ? capChars(raw, TOOL_IO_MAX) : undefined;
      return [{ type: "tool", name, summary: dshToolDetail(name, args), ...(id !== undefined ? { id } : {}), ...(input !== undefined ? { input } : {}) }];
    }
    case "tool/result": {
      const message = isObj(data["message"]) ? data["message"] : undefined;
      const id = message && typeof message["toolCallId"] === "string" && TOOL_USE_ID.test(message["toolCallId"]) ? message["toolCallId"] : undefined;
      if (id === undefined) return [];
      const error = isObj(data["error"]) ? data["error"] : undefined;
      const text = dshResultText(message?.["content"], error);
      const output = text !== "" ? capChars(text, TOOL_IO_MAX) : undefined;
      if (message?.["isError"] !== true) return [{ type: "tool_end", id, ok: true, ...(output !== undefined ? { output } : {}) }];
      // The hooks bridge's PreToolUse/PostToolUse refusal and other denials carry this error code.
      const refused = error?.["code"] === "HOOK_DENIED" || error?.["code"] === "HOOK_BLOCKED";
      // D150: a failed call's first result line (dsh's errorSummary) when it is not a refusal; a bash exit marker keeps the row's
      // summary and shows the exit pill instead (dshBashOutcome adds the code later, and the page prefers it).
      const errText = output !== undefined && !refused ? errorLine(output) : "";
      return [{ type: "tool_end", id, ok: false, reason: refused ? "refused" : "error", ...(output !== undefined ? { output } : {}), ...(errText !== "" ? { errorSummary: errText } : {}) }];
    }
    case "turn/end": {
      const reason = isObj(data["reason"]) ? data["reason"] : undefined;
      if (reason?.["kind"] === "error") {
        const failure = isObj(reason["error"]) ? reason["error"] : undefined;
        return [{ type: "error", message: typeof failure?.["message"] === "string" ? failure["message"].slice(0, 500) : "turn failed" }];
      }
      if (reason?.["kind"] === "interrupted") return [{ type: "error", message: "the turn was interrupted" }];
      return [];
    }
    default:
      return [];
  }
}

/** What a dsh turn has after its images were saved: read_image opens them (Claude's Read did). */
export function dshImagesNote(images: readonly string[] | undefined): string {
  if (!images || images.length === 0) return "";
  return `\n\n[platform note] The images attached above are saved in your storage: ${images.join(", ")}. Open each with read_image to see it before you answer.`;
}

/**
 * The hook command shape the image's managed settings use: no ambient Node/user preload can change what the hook runs.
 * DSH's hooks bridge runs a command through its scrubbed shell service, which does not inherit our hook token/port, so they
 * are written into the command itself (single-quoted). The hooks file sits in this turn's 0700 temp folder.
 */
export function dshHookCommand(nodeBin: string, script: string, block = false, hook?: Pick<HookAccess, "port" | "token">): string {
  const q = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;
  const env = hook === undefined ? "" : `AGENT_PORT=${q(String(hook.port))} ORCIE_HOOK_TOKEN=${q(hook.token)} `;
  return `${env}/usr/bin/env -u NODE_OPTIONS -u NODE_PATH -u LD_PRELOAD -u LD_LIBRARY_PATH ${q(nodeBin)} ${q(script)}${block ? " || exit 2" : ""}`;
}

/** The Claude-Code hooks file handed to dsh-hooks-claude-code: the same pretool/posttool scripts and the same payload. */
export function dshHooksConfig(o: { nodeBin: string; pretoolPath: string; posttoolPath: string; hook?: Pick<HookAccess, "port" | "token"> }): unknown {
  return { hooks: {
    PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: dshHookCommand(o.nodeBin, o.pretoolPath, true, o.hook), timeout: 30 }] }],
    PostToolUse: [{ matcher: "*", hooks: [{ type: "command", command: dshHookCommand(o.nodeBin, o.posttoolPath, false, o.hook), timeout: 10 }] }],
  } };
}

export interface DshPaths {
  nodeBin?: string;
  mcpPath?: string;
  pretoolPath?: string;
  posttoolPath?: string;
  hooksPath?: string;
  /** The hooks bridge module: a package name, or an absolute path / file URL (the image resolves it from its dsh install). */
  hooksPlugin?: string;
}
/** Where the image installs the hooks bridge (pinned by packages/agent/image/dsh/package-lock.json). */
export const DSH_HOOKS_PLUGIN_PATH = "/opt/dsh/node_modules/@deepseek-ai/dsh-hooks-claude-code/lib/index.js";
const dshPaths = (o: DshPaths) => ({
  nodeBin: o.nodeBin ?? NODE_BIN,
  mcpPath: o.mcpPath ?? MCP_SERVER_PATH,
  pretoolPath: o.pretoolPath ?? "/app/dist/pretool-hook.js",
  posttoolPath: o.posttoolPath ?? "/app/dist/posttool-hook.js",
  hooksPlugin: o.hooksPlugin ?? DSH_HOOKS_PLUGIN_PATH,
  ...(o.hooksPath !== undefined ? { hooksPath: o.hooksPath } : {}),
});

/**
 * The per-turn patch over the shipped `sdk-minimal` profile: file and search tools on (a restricted turn: all of them off and no
 * MCP/hook at all); the Orcie MCP server; the Claude-Code hooks bridge; and the plugin-package inventory extension off (its
 * `dsh_plugin_packages` field is not in the platform's allowed request body).
 */
export function dshPatch(input: RunInput, o: DshPaths = {}): unknown[] {
  const p = dshPaths(o);
  // The package-inventory extension adds `dsh_plugin_packages` (not a body field the platform allows); mcp-resources adds three
  // MCP-resource tools outside the Orcie roster (no MCP server here exposes resources). Both rows are off for every dsh turn.
  const off = [{ id: "plugin-package-inventory-deepseek", disabled: true }, { id: "mcp-resources", disabled: true }];
  if (input.restricted === true) {
    return [
      { id: "tool-fs", config: { read: false, readImage: false, write: false, edit: false, applyPatch: false } },
      { id: "persistent-bash", disabled: true },
      { id: "persistent-pwsh", disabled: true },
      ...off,
    ];
  }
  const inserts: unknown[] = [
    { id: "tool-fs-search", name: "@deepseek-ai/dsh-tool-fs-search", config: { sampleOverCapGlobResults: true } },
  ];
  const browserOn = dshBrowserOn(input.web === true, input.browser === true, input.relaxed === true, input.limited === true);
  if (input.tools) {
    const allow = dshOrcieTools(input.limited === true, input.relaxed === true, browserOn).map((t) => t.slice("mcp__orcie__".length));
    inserts.push({ id: "mcp-orcie", name: "@deepseek-ai/dsh-mcp-client", config: {
      serverName: "orcie", transport: "stdio", command: p.nodeBin, args: [p.mcpPath],
      env: { ORCIE_TOOL_URL: input.tools.url, ORCIE_TURN_TOKEN: input.tools.token, ORCIE_TOOL_ALLOW: allow.join(",") },
    } });
  }
  if (browserOn) {
    // The browser sidecar's MCP server (the same stdio pipe the Claude runner starts): it already lists only BROWSER_TOOLS.
    inserts.push({ id: "mcp-browser", name: "@deepseek-ai/dsh-mcp-client", config: {
      serverName: "browser", transport: "stdio", command: p.nodeBin, args: [BROWSER_PIPE_PATH],
    } });
  }
  if (input.hook && p.hooksPath !== undefined) {
    // The Claude-Code hooks bridge runs its command hooks through ctx.shell; sdk-minimal has the persistent bash tool but not
    // the shell service it needs. dsh-bash-local is the plain command executor (the bundle graph already carries it).
    inserts.push({ id: "orcie-hook-shell", name: "@deepseek-ai/dsh-bash-local" });
    inserts.push({ id: "orcie-hooks", name: p.hooksPlugin, config: { configPath: p.hooksPath, defaultTimeoutMs: 30_000 } });
  }
  return [
    { id: "tool-fs", config: { read: true, readImage: true, write: true, edit: true, applyPatch: true } },
    ...off,
    { id: "compaction-basic", config: { thresholdRatio: DSH_COMPACT_THRESHOLD_RATIO, retainRatio: DSH_COMPACT_RETAIN_RATIO } },
    { insert: inserts },
  ];
}

/** The dsh child's environment: the allow-listed base the Claude CLI gets, the DSH home, the turn's tunnel and its hook token. */
export function dshEnv(src: NodeJS.ProcessEnv, dshHome: string, input: Pick<RunInput, "hook" | "modelAccess" | "system">): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const k of ["PATH", "HOME", "LANG", "TERM", "GIT_TERMINAL_PROMPT"]) if (src[k] !== undefined) env[k] = src[k];
  if (env["PATH"] !== undefined) env["PATH"] = agentPath(env["PATH"]);
  Object.assign(env, installEnv(src));
  env["DSH_HOME"] = dshHome;
  env["DSH_TELEMETRY_DISABLED"] = "1";
  // dsh's native-binding loader copies its .node into tmpdir and dlopens it from there. Orcie runs agent containers with a
  // noexec /tmp tmpfs (docker-runtime), so that copy fails ("failed to map segment from shared object"). Loading the binding
  // straight from the installed /opt/dsh path (no cache) works; the env var is the loader's documented switch for that.
  env["NARB_DISABLE_NATIVE_CACHE"] = "1";
  if (input.hook) {
    env["AGENT_PORT"] = String(input.hook.port);
    env["ORCIE_HOOK_TOKEN"] = input.hook.token;
    // dsh's subprocess scrub drops names matching KEY|PASSWORD|SECRET|TOKEN from its children (the terminal bash too), so
    // the git credential helper (D66) would not see ORCIE_HOOK_TOKEN there. This scrub-safe alias carries the same token.
    env["ORCIE_HOOK_TICKET"] = input.hook.token;
  }
  if (input.modelAccess) {
    env["DEEPSEEK_BASE_URL"] = `${input.modelAccess.root}/anthropic`;
    env["DEEPSEEK_API_KEY"] = input.modelAccess.key;
  }
  if (input.system !== undefined) env["DSH_SYSTEM_PROMPT"] = input.system;
  return env;
}

/** A valid Orcie session id for a fresh dsh session (the SDK takes a client-chosen id). */
export const newDshSessionId = (): string => `session-${randomBytes(16).toString("hex")}`;

type RpcError = { code?: unknown; message?: unknown };
interface RpcMessage { id?: unknown; method?: unknown; params?: unknown; result?: unknown; error?: unknown }

class DshChannel {
  private buf = "";
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (r: unknown) => void; reject: (e: Error) => void }>();
  readonly notes: Array<{ method: string; params: unknown }> = [];
  private wake: (() => void) | undefined;
  private closed = false;

  constructor(private readonly child: ChildProcessWithoutNullStreams, private readonly onLine?: (line: string) => void) {
    child.stdout.on("data", (d: Buffer) => this.data(d.toString()));
    child.on("close", () => { this.finish(new Error("deepseek harness exited")); });
    child.on("error", (e) => { this.finish(new Error(`deepseek harness could not be started: ${e.message}`)); });
  }

  private finish(err: Error) {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
    const w = this.wake; this.wake = undefined; w?.();
  }
  private data(text: string) {
    this.buf += text;
    let nl: number;
    while ((nl = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, nl); this.buf = this.buf.slice(nl + 1);
      this.onLine?.(line);
      let m: RpcMessage;
      try { m = JSON.parse(line) as RpcMessage; } catch { continue; }
      if (!isObj(m)) continue;
      if (m["id"] !== undefined && m["method"] === undefined) {
        const p = this.pending.get(Number(m["id"]));
        if (!p) continue;
        this.pending.delete(Number(m["id"]));
        if (m["error"] !== undefined) {
          const e = (isObj(m["error"]) ? m["error"] : {}) as RpcError;
          p.reject(new Error(typeof e.message === "string" ? e.message : "deepseek harness answered with an error"));
        } else p.resolve(m["result"]);
        continue;
      }
      if (typeof m["method"] === "string") {
        if (m["id"] !== undefined) {
          // A server -> client request we do not enable (no user-questions capability): refuse it at once, never hang.
          this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: m["id"], error: { code: -32601, message: "method not found" } })}\n`);
          continue;
        }
        this.notes.push({ method: m["method"], params: m["params"] });
        const w = this.wake; this.wake = undefined; w?.();
      }
    }
  }

  /** Resolves once a notification may be in `notes`, or the child has gone; it never consumes a notification. */
  async waitForNote(): Promise<void> {
    if (this.notes.length > 0 || this.closed) return;
    await new Promise<void>((res) => { this.wake = res; });
  }

  /** Wakes a waiting consumer (e.g. the session/wait answer arrived with no new notification). */
  poke(): void { const w = this.wake; this.wake = undefined; w?.(); }

  request(method: string, params: unknown, timeoutMs?: number): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = timeoutMs === undefined ? undefined : setTimeout(() => {
        this.pending.delete(id); reject(new Error(`${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (r) => { if (timer) clearTimeout(timer); resolve(r); },
        reject: (e) => { if (timer) clearTimeout(timer); reject(e); },
      });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) })}\n`);
    });
  }

  get isClosed() { return this.closed; }
  close() { this.finish(new Error("deepseek harness closed")); }
}

export interface DshRunnerOptions {
  /** The dsh executable (the image symlinks it to /usr/local/bin/dsh). */
  bin?: string;
  /** Arguments before the profile flags (tests). */
  binArgs?: readonly string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** dsh's own state directory: sessions and attachments stay on the agent's disk. Default: <cwd>/.dsh. */
  dshHome?: string;
  mcpPath?: string;
  pretoolPath?: string;
  posttoolPath?: string;
  hooksPlugin?: string;
  initTimeoutMs?: number;
  /** Diagnostics only (the live runner's --save-raw equivalent): every raw stdout line and stderr chunk of dsh. */
  onRaw?: (stream: "stdout" | "stderr", text: string) => void;
}

export function createDshRunner(opts: DshRunnerOptions = {}): Runner {
  const cwd = opts.cwd ?? "/data";
  const dshHome = opts.dshHome ?? join(cwd, ".dsh");
  return withDecide(async function* (input, signal) {
    if (!validModel(input.model)) throw new Error("invalid model");
    if (input.sessionId !== undefined && !validSession(input.sessionId)) throw new Error("invalid session");
    if (input.system !== undefined && !validSystem(input.system)) throw new Error("invalid system text");
    if (!input.modelAccess) throw new Error("the DeepSeek Harness runner needs the model tunnel");
    const work = mkdtempSync(join(tmpdir(), "orcie-dsh-"));
    const hooksPath = join(work, "hooks.json");
    const patchPath = join(work, "patch.json");
    const paths: DshPaths = {
      ...(opts.mcpPath !== undefined ? { mcpPath: opts.mcpPath } : {}),
      ...(opts.pretoolPath !== undefined ? { pretoolPath: opts.pretoolPath } : {}),
      ...(opts.posttoolPath !== undefined ? { posttoolPath: opts.posttoolPath } : {}),
      ...(opts.hooksPlugin !== undefined ? { hooksPlugin: opts.hooksPlugin } : {}),
      hooksPath,
    };
    writeFileSync(patchPath, JSON.stringify(dshPatch(input, paths)));
    const p = dshPaths(paths);
    writeFileSync(hooksPath, JSON.stringify(dshHooksConfig({ nodeBin: p.nodeBin, pretoolPath: p.pretoolPath, posttoolPath: p.posttoolPath, ...(input.hook ? { hook: input.hook } : {}) })));

    const child = spawn(opts.bin ?? "dsh", [...(opts.binArgs ?? []), "--profile", DSH_PROFILE, "--patch", patchPath], {
      cwd, env: dshEnv(opts.env ?? process.env, dshHome, input), stdio: ["pipe", "pipe", "pipe"],
    });
    if (child.pid !== undefined) input.hook?.onPid?.(child.pid);
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => { stderr = (stderr + d.toString()).slice(-2000); opts.onRaw?.("stderr", d.toString()); });
    child.stdin.on("error", () => {});
    let exitCode: number | undefined;
    const exited = new Promise<number>((res) => child.on("close", (c) => { exitCode = c ?? 1; res(exitCode); }));
    const kill = (sig: NodeJS.Signals = "SIGTERM") => { try { child.kill(sig); } catch { /* gone */ } };
    const onAbort = () => kill();
    signal.addEventListener("abort", onAbort, { once: true });
    const channel = new DshChannel(child, (line) => opts.onRaw?.("stdout", line));
    let failed = false;

    try {
      try {
        await channel.request("initialize", { cwd, provider: "deepseek-official", model: input.model, maxTokens: DSH_MAX_TOKENS }, opts.initTimeoutMs ?? 30_000);
      } catch (e) {
        failed = true;
        if (!signal.aborted) yield { type: "error", message: `the DeepSeek Harness could not start: ${(e as Error).message.slice(0, 300)}` };
        return;
      }

      let sessionId = input.sessionId;
      if (sessionId !== undefined) {
        try { await channel.request("session/resume", { sessionId }, 30_000); }
        catch { sessionId = undefined; } // missing, unreadable, incompatible or occupied: a fresh session, said below
      }
      if (sessionId === undefined) sessionId = newDshSessionId();
      yield { type: "session", id: sessionId };

      try {
        await channel.request("session/prompt", { sessionId, contentBlocks: [{ type: "text", text: input.prompt + dshImagesNote(input.images) }] }, 30_000);
      } catch (e) {
        failed = true;
        if (!signal.aborted) yield { type: "error", message: (e as Error).message.slice(0, 500) };
        return;
      }

      // Stop waiting for the whole agent (the prompt's own steps) through the protocol's wait; its answer arrives after every
      // notification committed during it, on the same transport, so the notes seen so far are complete when it resolves.
      let waitError: Error | undefined;
      let waitDone = false;
      // D150: the tool each open call id belongs to, so a bash result's exit markers are read only for bash (never for text
      // another tool happened to print).
      const callNames = new Map<string, string>();
      const wait = channel.request("session/wait", { sessionId }).then(
        () => { waitDone = true; channel.poke(); },
        (e: Error) => { waitDone = true; waitError = e; channel.poke(); },
      );
      for (;;) {
        if (channel.notes.length === 0) {
          if (waitDone) break;
          if (channel.isClosed) break;
          await channel.waitForNote();
          continue;
        }
        const note = channel.notes.shift()!;
        if (note.method !== "session.event") continue;
        if (!isObj(note.params) || note.params["sessionId"] !== sessionId) continue;
        for (const whole of parseDshEvent(note.params["event"])) {
          let line = whole;
          if (line.type === "tool" && line.id !== undefined) callNames.set(line.id, line.name);
          else if (line.type === "tool_end") {
            const tool = callNames.get(line.id);
            callNames.delete(line.id);
            if (tool === "bash") line = dshBashOutcome(line);
          }
          if (line.type === "error") failed = true;
          if (line.type === "tool_end") input.hook?.onToolResult?.(line.id);
          yield line;
        }
      }
      await wait;
      if (waitError !== undefined && !signal.aborted && !failed) {
        failed = true;
        yield { type: "error", message: waitError.message.slice(0, 500) };
      }
    } finally {
      signal.removeEventListener("abort", onAbort);
      if (!channel.isClosed) {
        try { await channel.request("shutdown", undefined, 1500); } catch { /* gone or closed */ }
      }
      try { child.stdin.end(); } catch { /* gone */ }
      const stop = new Promise<void>((res) => { void exited.then(() => res()); });
      await Promise.race([stop, new Promise<void>((res) => setTimeout(res, 1500))]);
      if (exitCode === undefined) { kill("SIGTERM"); await Promise.race([stop, new Promise<void>((res) => setTimeout(res, 1000))]); }
      if (exitCode === undefined) kill("SIGKILL");
      channel.close();
      try { rmSync(work, { recursive: true, force: true }); } catch { /* best effort */ }
    }

    if (exitCode !== undefined && exitCode !== 0 && !failed && !signal.aborted) {
      yield { type: "error", message: `dsh exited with code ${exitCode}${stderr ? `: ${stderr.trim().split("\n").pop()}` : ""}` };
    }
  }, dshToolAllowed, { restricted: true });
}
