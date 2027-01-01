// #642 slice 2: the owner's MCP servers, found read-only, and the server's own MCP client for remote (http) connectors
// (docs/design/agent-skills-mcp.md §1, §2.2, §3). Author: [automapal-orcie-be-3].
//
// - Discovery reads `~/.claude.json` (`mcpServers`, and `projects.<folder>.mcpServers` for a folder the owner names) and
//   `<folder>/.mcp.json`. It never writes them. `env` and `headers` are read as names only: their values are never kept.
// - The client speaks MCP's streamable HTTP transport (JSON-RPC over POST; the answer is JSON or an event stream). It never
//   follows a redirect (the owner's header would go to another host), caps every answer, and runs only for the server: the
//   agent never sees the URL or the header.
import { createHash } from "node:crypto";
import { readFileSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { hideArgSecrets, VIEW_SECRET_SHORT_FLAGS, type ConnectorFailedCode, type McpServerRefusedCode } from "@orcie/contract";
import { CONNECTOR_SERVER, CONNECTOR_TOOL, RESERVED_CONNECTORS, TOOL_NAME_MAX } from "./activity.js";

export const MCP_LIMITS = { configBytes: 4 * 1024 * 1024, answerBytes: 4 * 1024 * 1024, tools: 500, pages: 10, schemaBytes: 32 * 1024, descriptionMax: 1024, outputChars: 100_000, headers: 8 } as const;
export const MCP_PROTOCOL = "2025-06-18";

export type McpTransport = "http" | "sse" | "stdio";
export type McpSource = { readonly kind: "user" } | { readonly kind: "folder"; readonly folder: string };
export interface FoundMcp {
  readonly name: string;
  readonly transport: McpTransport;
  /** The https host only (a URL's path or query can hold a token); undefined for stdio. */
  readonly host?: string;
  readonly envNames: readonly string[];
  readonly headerNames: readonly string[];
  readonly source: McpSource;
  /** Why it can't be connected (shown, never hidden). */
  readonly refused?: string;
  /** The stable code for `refused` (MCP_SERVER_REFUSED_CODES in the contract). [automapal-orcie-be-3] */
  readonly refusedCode?: McpServerRefusedCode;
  /** stdio: the command and its args, shown to the owner so they approve what runs (#642 slice 3). */
  readonly command?: string;
  readonly args?: readonly string[];
  /** stdio: the pin of {command, args, env names} (see stdioPin). */
  readonly pin?: string;
}
/** The server's own record of a found server: the URL never leaves the server. */
export interface FoundMcpFull extends FoundMcp { readonly url?: string }

// ---- #642 slice 3: local (stdio) servers. Author: [automapal-orcie-be-2] ----
//
// A stdio server runs in the agent's connector sidecar, from the image's own npx/uvx/node/python, never from a path on the
// owner's machine. Each refusal reason reads on its own, so the owner sees why without the others.

/** The commands the connector sidecar can run: the image's own. */
export const STDIO_COMMANDS: ReadonlySet<string> = new Set(["npx", "uvx", "uv", "node", "python3", "python"]);
export const STDIO_LIMITS = { args: 32, argChars: 512, envNames: 16 } as const;
export const STDIO_REFUSED = {
  noCommand: "it has no command to run",
  commandPath: "the command is a path on your machine: Orcie runs only npx, uvx, uv, node or python from its own plugin image",
  commandUnknown: "Orcie runs only npx, uvx, uv, node or python from its own plugin image",
  pathArg: "an argument is a path on your machine, and the plugin sidecar can't see your files",
  filesystem: "a filesystem server needs your files, and plugins that read your files aren't supported",
  git: "a git server needs your repositories, and plugins that read your files aren't supported",
  tooManyArgs: `more than ${STDIO_LIMITS.args} arguments, or an argument over ${STDIO_LIMITS.argChars} characters`,
  tooManyEnv: `more than ${STDIO_LIMITS.envNames} env values`,
} as const;

/** The stable code of each STDIO_REFUSED text (MCP_SERVER_REFUSED_CODES in the contract). */
const STDIO_REFUSED_CODE: Readonly<Record<keyof typeof STDIO_REFUSED, McpServerRefusedCode>> = {
  noCommand: "no_command", commandPath: "command_path", commandUnknown: "command_unknown", pathArg: "path_arg",
  filesystem: "filesystem", git: "git", tooManyArgs: "too_many_args", tooManyEnv: "too_many_env",
};
/** The code for a stdioRefusal text. */
export function stdioRefusedCode(refused: string): McpServerRefusedCode {
  const key = (Object.keys(STDIO_REFUSED) as (keyof typeof STDIO_REFUSED)[]).find((k) => STDIO_REFUSED[k] === refused);
  return key ? STDIO_REFUSED_CODE[key] : "command_unknown";
}

/** A value that names a place on the owner's disk: /x, ~, ~/x, C:\x, \\host, or key=/x. */
const isPathArg = (a: string) => /^(?:\/|~|[A-Za-z]:[\\/]|\\\\)/.test(a) || /=(?:\/|~)/.test(a) || /^\.\.?(?:[\\/]|$)/.test(a);
/** The bare package name of an arg (`@scope/name@1.2` → `name`, `name==1.0` → `name`, `git+https://…` → itself). */
const packageName = (a: string) => a.replace(/^@[^/]+\//, "").replace(/(?:@|==|>=|<=|~=)[^/]*$/, "").toLowerCase();
const FS_SERVER = /(?:^|[-_.])(?:filesystem|fs)(?:[-_.]|$)/;
const GIT_SERVER = /(?:^|[-_.])git(?:[-_.]|$)/;

/** Why a stdio definition is refused, or undefined when it may run in the sidecar. */
export function stdioRefusal(command: unknown, args: readonly unknown[], envNames: readonly string[]): string | undefined {
  if (typeof command !== "string" || !command.trim()) return STDIO_REFUSED.noCommand;
  if (/[\\/]/.test(command) || command.startsWith("~") || command.startsWith(".")) return STDIO_REFUSED.commandPath;
  if (!STDIO_COMMANDS.has(command)) return STDIO_REFUSED.commandUnknown;
  if (args.length > STDIO_LIMITS.args || args.some((a) => typeof a !== "string" || a.length > STDIO_LIMITS.argChars || a.includes("\0"))) return STDIO_REFUSED.tooManyArgs;
  if (envNames.length > STDIO_LIMITS.envNames) return STDIO_REFUSED.tooManyEnv;
  const strs = args as readonly string[];
  // The server's own name is checked before path args, so `server-filesystem <a home folder>` says "filesystem", the real reason.
  const pkgs = strs.filter((a) => !a.startsWith("-")).map(packageName);
  if (pkgs.some((p) => FS_SERVER.test(p))) return STDIO_REFUSED.filesystem;
  if (pkgs.some((p) => GIT_SERVER.test(p) || /^git\+/.test(p))) return STDIO_REFUSED.git;
  if (strs.some(isPathArg)) return STDIO_REFUSED.pathArg;
  return undefined;
}

/** The pin the owner approves: SHA-256 of {command, args, env names}. A change to any of them is a new pin. */
export function stdioPin(command: string, args: readonly string[], envNames: readonly string[]): string {
  return createHash("sha256").update(JSON.stringify({ command, args: [...args], env: [...envNames].sort() })).digest("hex");
}

/** `$CLAUDE_CONFIG_DIR/.claude.json` if the owner set one, else `~/.claude.json`. */
export function claudeJsonPath(env: NodeJS.ProcessEnv = process.env): string {
  return env["CLAUDE_CONFIG_DIR"] ? join(env["CLAUDE_CONFIG_DIR"], ".claude.json") : join(homedir(), ".claude.json");
}

const obj = (v: unknown): Record<string, unknown> | undefined => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
function readJsonFile(path: string): Record<string, unknown> | undefined {
  try {
    const st = lstatSync(path);
    if (!st.isFile() || st.size > MCP_LIMITS.configBytes) return undefined;
    return obj(JSON.parse(readFileSync(path, "utf8")));
  } catch { return undefined; } // missing or not JSON: nothing found there
}

/** An https URL without user-info, or undefined. */
export function connectorUrl(v: unknown): URL | undefined {
  if (typeof v !== "string" || v.length > 2048) return undefined;
  try { const u = new URL(v); return u.protocol === "https:" && !u.username && !u.password && u.hostname ? u : undefined; } catch { return undefined; }
}

const names = (v: unknown): string[] => Object.keys(obj(v) ?? {}).filter((k) => /^[A-Za-z0-9_.-]{1,128}$/.test(k)).sort();

function oneServer(name: string, def: unknown, source: McpSource): FoundMcpFull {
  const d = obj(def) ?? {};
  const type = typeof d["type"] === "string" ? d["type"] : (d["url"] !== undefined ? "http" : "stdio");
  const transport: McpTransport = type === "sse" ? "sse" : type === "http" || type === "streamable-http" ? "http" : "stdio";
  const envNames = names(d["env"]), headerNames = names(d["headers"]);
  const base = { name, transport, envNames, headerNames, source };
  const no = (refusedCode: McpServerRefusedCode, refused: string) => ({ refused, refusedCode });
  const nameRefused = !CONNECTOR_SERVER.test(name) || name.endsWith("_") || name.includes("__") ? no("bad_name", "a name must be lower-case letters, digits, - or _ (at most 32)")
    : RESERVED_CONNECTORS.has(name) ? no("reserved_name", "this name is Orcie's own") : undefined;
  if (transport === "stdio") {
    const rawArgs = Array.isArray(d["args"]) ? d["args"] as unknown[] : [];
    const command = typeof d["command"] === "string" ? d["command"].slice(0, 256) : undefined;
    const shownArgs = rawArgs.slice(0, STDIO_LIMITS.args).map((a) => (typeof a === "string" ? a.slice(0, STDIO_LIMITS.argChars) : String(a).slice(0, 40)));
    const shown = { ...base, ...(command !== undefined ? { command } : {}), args: shownArgs };
    const stdioNo = stdioRefusal(d["command"], rawArgs, envNames);
    const refused = nameRefused ?? (stdioNo !== undefined ? no(stdioRefusedCode(stdioNo), stdioNo) : undefined);
    if (refused) return { ...shown, ...refused };
    return { ...shown, pin: stdioPin(command!, shownArgs, envNames) };
  }
  const u = connectorUrl(d["url"]);
  if (!u) return { ...base, ...(nameRefused ?? no("bad_url", "the URL must be https, without a user name or password")) };
  const withHost = { ...base, host: u.hostname.toLowerCase(), url: u.toString() };
  if (nameRefused) return { ...withHost, ...nameRefused };
  if (transport === "sse") return { ...withHost, ...no("sse", "the older SSE transport isn't supported yet: use the server's streamable http URL") };
  if (headerNames.length > MCP_LIMITS.headers) return { ...withHost, ...no("too_many_headers", `more than ${MCP_LIMITS.headers} headers`) };
  return withHost;
}

/**
 * The owner's MCP servers: the user's `mcpServers`, then for each folder (absolute) its `projects.<folder>.mcpServers` and its
 * `.mcp.json`. A name found again later is shown as refused, so the owner sees which one Orcie uses.
 */
export function discoverMcp(src: { claudeJson?: string; folders?: readonly string[] } = {}): FoundMcpFull[] {
  const cj = readJsonFile(src.claudeJson ?? claudeJsonPath());
  const out: FoundMcpFull[] = [];
  const seen = new Set<string>();
  const add = (servers: unknown, source: McpSource) => {
    for (const [name, def] of Object.entries(obj(servers) ?? {})) {
      const f = oneServer(name, def, source);
      if (seen.has(name)) { out.push({ ...f, refused: "another server already uses this name", refusedCode: "duplicate_name" }); continue; }
      seen.add(name);
      out.push(f);
    }
  };
  add(cj?.["mcpServers"], { kind: "user" });
  for (const folder of src.folders ?? []) {
    if (!isAbsolute(folder)) continue;
    add(obj(obj(cj?.["projects"])?.[folder])?.["mcpServers"], { kind: "folder", folder });
    add(readJsonFile(join(folder, ".mcp.json"))?.["mcpServers"], { kind: "folder", folder });
  }
  return out;
}

/** The view of a found server: without its URL, and its args with their secrets hidden (#191; the pin is of the real args). */
export const foundView = ({ url: _url, ...f }: FoundMcpFull): FoundMcp => (f.args ? { ...f, args: hideArgSecrets(f.args, { secretShortFlags: VIEW_SECRET_SHORT_FLAGS }) } : f);

// ---- the client ----

/** A connector failure: `message` is English (for logs and the agent), `code` is what a screen shows (CONNECTOR_FAILED_CODES). */
export class McpError extends Error {
  constructor(message: string, readonly code: ConnectorFailedCode) { super(message); }
}
export interface McpTool { readonly name: string; readonly description?: string; readonly inputSchema: unknown; readonly annotations?: unknown }
export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; redirect: "error"; signal?: AbortSignal }) => Promise<Response>;

/** Headers the owner may not map a secret to: the transport's own. */
const OWN_HEADERS = new Set(["host", "content-type", "content-length", "accept", "mcp-session-id", "mcp-protocol-version", "connection", "transfer-encoding", "cookie"]);
export const headerNameOk = (h: string) => /^[A-Za-z0-9-]{1,64}$/.test(h) && !OWN_HEADERS.has(h.toLowerCase());

async function readCapped(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MCP_LIMITS.answerBytes) { void reader.cancel(); throw new McpError("the plugin's answer is too large", "too_large"); }
    parts.push(value);
  }
  return Buffer.concat(parts).toString("utf8");
}

/** The JSON-RPC message with `id` in a JSON body or an event stream. */
function pickAnswer(text: string, eventStream: boolean, id: number): Record<string, unknown> {
  const msgs: unknown[] = [];
  if (eventStream) {
    for (const ev of text.replace(/\r\n?/g, "\n").split("\n\n")) {
      const data = ev.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).replace(/^ /, "")).join("\n");
      if (data) { try { msgs.push(JSON.parse(data)); } catch { /* not JSON: skipped */ } }
    }
  } else {
    try { const j = JSON.parse(text) as unknown; msgs.push(...(Array.isArray(j) ? j : [j])); } catch { throw new McpError("the plugin's answer is not JSON", "not_json"); }
  }
  const m = msgs.map(obj).find((x) => x !== undefined && x["id"] === id);
  if (!m) throw new McpError("the plugin sent no answer", "no_answer");
  const err = obj(m["error"]);
  if (err) throw new McpError(`the plugin refused: ${typeof err["message"] === "string" ? err["message"].slice(0, 200) : "error"}`, "rpc_error");
  return obj(m["result"]) ?? {};
}

export interface McpSession {
  request(method: string, params: unknown): Promise<Record<string, unknown>>;
}

/** Opens a session (initialize, then notifications/initialized) on `url` with the owner's `headers`. */
export async function openMcp(fetchFn: Fetch, url: string, headers: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<McpSession> {
  let sessionId: string | undefined;
  let nextId = 1;
  const post = async (payload: Record<string, unknown>): Promise<Response> => {
    const h: Record<string, string> = { ...headers, "content-type": "application/json", accept: "application/json, text/event-stream" };
    if (sessionId) h["mcp-session-id"] = sessionId;
    if (payload["method"] !== "initialize") h["mcp-protocol-version"] = MCP_PROTOCOL;
    let res: Response;
    try { res = await fetchFn(url, { method: "POST", headers: h, body: JSON.stringify({ jsonrpc: "2.0", ...payload }), redirect: "error", ...(signal ? { signal } : {}) }); } catch (e) {
      if (signal?.aborted) throw new McpError("the plugin timed out", "timeout");
      throw new McpError(`the plugin can't be reached${e instanceof Error && /redirect/i.test(e.message) ? " (it redirected)" : ""}`, "unreachable");
    }
    if (res.status === 401 || res.status === 403) throw new McpError(`the plugin refused the secret (HTTP ${res.status})`, "secret_refused");
    if (res.status >= 300) throw new McpError(`the plugin answered HTTP ${res.status}`, "http_error");
    return res;
  };
  const request = async (method: string, params: unknown) => {
    const id = nextId++;
    const res = await post({ id, method, params });
    const sid = res.headers.get("mcp-session-id");
    if (sid && /^[\x21-\x7e]{1,256}$/.test(sid)) sessionId = sid;
    const ct = res.headers.get("content-type") ?? "";
    return pickAnswer(await readCapped(res), ct.includes("text/event-stream"), id);
  };
  await request("initialize", { protocolVersion: MCP_PROTOCOL, capabilities: {}, clientInfo: { name: "orcie", version: "1" } });
  const n = await post({ method: "notifications/initialized" });
  await n.body?.cancel();
  return { request };
}

const cutChars = (s: string, max: number) => ([...s].length > max ? [...s].slice(0, max).join("") : s);

/** The connector's tools, checked: a name that is odd or too long as `mcp__<server>__<tool>`, or an oversized schema, is dropped. */
export async function listMcpTools(fetchFn: Fetch, server: string, url: string, headers: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<{ tools: McpTool[]; dropped: string[] }> {
  return listToolsOn(await openMcp(fetchFn, url, headers, signal), server);
}

/** listMcpTools on an open session (http or stdio). */
export async function listToolsOn(s: McpSession, server: string): Promise<{ tools: McpTool[]; dropped: string[] }> {
  const tools: McpTool[] = [], dropped: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MCP_LIMITS.pages; page++) {
    const r = await s.request("tools/list", cursor ? { cursor } : {});
    for (const t of Array.isArray(r["tools"]) ? r["tools"] : []) {
      const o = obj(t);
      const name = typeof o?.["name"] === "string" ? o["name"] : "";
      const schema = obj(o?.["inputSchema"]) ?? { type: "object" };
      const fits = CONNECTOR_TOOL.test(name) && `mcp__${server}__${name}`.length <= TOOL_NAME_MAX && JSON.stringify(schema).length <= MCP_LIMITS.schemaBytes;
      if (!fits || tools.some((x) => x.name === name) || tools.length >= MCP_LIMITS.tools) { dropped.push(cutChars(name.replace(/[^\x20-\x7e]/g, "?"), 80)); continue; }
      const description = typeof o?.["description"] === "string" ? cutChars(o["description"].replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " "), MCP_LIMITS.descriptionMax) : undefined;
      const ann = obj(o?.["annotations"]);
      const annotations = ann ? Object.fromEntries(["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"].filter((k) => typeof ann[k] === "boolean").map((k) => [k, ann[k]])) : undefined;
      tools.push({ name, inputSchema: schema, ...(description ? { description } : {}), ...(annotations && Object.keys(annotations).length ? { annotations } : {}) });
    }
    cursor = typeof r["nextCursor"] === "string" && r["nextCursor"] ? r["nextCursor"] : undefined;
    if (!cursor) break;
  }
  return { tools, dropped };
}

/** One tool call: the text of the result (an image or other part is named, not sent). A result marked isError rejects. */
export async function callMcpTool(fetchFn: Fetch, url: string, headers: Readonly<Record<string, string>>, tool: string, args: unknown, signal?: AbortSignal): Promise<string> {
  return callToolOn(await openMcp(fetchFn, url, headers, signal), tool, args);
}

/** callMcpTool on an open session (http or stdio). */
export async function callToolOn(s: McpSession, tool: string, args: unknown): Promise<string> {
  const r = await s.request("tools/call", { name: tool, arguments: obj(args) ?? {} });
  const parts = (Array.isArray(r["content"]) ? r["content"] : []).map((c) => {
    const o = obj(c);
    if (o?.["type"] === "text" && typeof o["text"] === "string") return o["text"];
    return `[${typeof o?.["type"] === "string" ? o["type"].replace(/[^a-z_]/g, "").slice(0, 20) : "part"} not shown]`;
  });
  let text = parts.join("\n");
  if (!text && r["structuredContent"] !== undefined) text = JSON.stringify(r["structuredContent"]);
  text = cutChars(text, MCP_LIMITS.outputChars);
  if (r["isError"] === true) throw new McpError(`the plugin's tool failed: ${cutChars(text, 500) || "no detail"}`, "tool_failed");
  return text;
}

// ---- #642 slice 3: the stdio transport. Author: [automapal-orcie-be-2] ----

/** A byte pipe to one stdio server's stdin and stdout (in the sidecar, through `docker exec -i`). */
export interface McpPipe {
  write(d: string): void;
  onData(fn: (d: Buffer) => void): void;
  onEnd(fn: () => void): void;
  close(): void;
}

/**
 * Opens a session over newline-delimited JSON-RPC (MCP's stdio transport): initialize, then notifications/initialized.
 * Each answer is matched by id; notifications and the server's own requests are skipped. A line or the whole stream over
 * answerBytes, the pipe ending, or `signal` firing rejects every open request. close() ends the server.
 */
export function openStdioMcp(pipe: McpPipe, signal?: AbortSignal): Promise<McpSession & { close(): void }> {
  let nextId = 1, buf = "", total = 0, dead: McpError | undefined;
  const waiting = new Map<number, { ok: (r: Record<string, unknown>) => void; fail: (e: McpError) => void }>();
  const die = (e: McpError) => {
    if (dead) return;
    dead = e;
    for (const w of waiting.values()) w.fail(e);
    waiting.clear();
    pipe.close();
  };
  const onLine = (line: string) => {
    let m: Record<string, unknown> | undefined;
    try { m = obj(JSON.parse(line)); } catch { return; } // a log line on stdout: skipped
    if (!m || typeof m["id"] !== "number" || m["method"] !== undefined) return; // a notification or the server's own request
    const w = waiting.get(m["id"]);
    if (!w) return;
    waiting.delete(m["id"]);
    const err = obj(m["error"]);
    if (err) w.fail(new McpError(`the plugin refused: ${typeof err["message"] === "string" ? err["message"].slice(0, 200) : "error"}`, "rpc_error"));
    else w.ok(obj(m["result"]) ?? {});
  };
  pipe.onData((d) => {
    if (dead) return;
    total += d.byteLength;
    buf += d.toString("utf8");
    if (total > MCP_LIMITS.answerBytes * 2 || buf.length > MCP_LIMITS.answerBytes) { die(new McpError("the plugin's answer is too large", "too_large")); return; }
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) onLine(line); }
  });
  pipe.onEnd(() => die(new McpError("the plugin stopped before it answered", "no_answer")));
  const onAbort = () => die(new McpError("the plugin timed out", "timeout"));
  if (signal?.aborted) onAbort(); else signal?.addEventListener("abort", onAbort, { once: true });
  const send = (payload: Record<string, unknown>) => { if (!dead) pipe.write(`${JSON.stringify({ jsonrpc: "2.0", ...payload })}\n`); };
  const request = (method: string, params: unknown) => new Promise<Record<string, unknown>>((ok, fail) => {
    if (dead) { fail(dead); return; }
    const id = nextId++;
    waiting.set(id, { ok, fail });
    send({ id, method, params });
  });
  const close = () => { signal?.removeEventListener("abort", onAbort); if (!dead) { dead = new McpError("closed", "no_answer"); waiting.clear(); pipe.close(); } };
  return request("initialize", { protocolVersion: MCP_PROTOCOL, capabilities: {}, clientInfo: { name: "orcie", version: "1" } })
    .then(() => { send({ method: "notifications/initialized" }); return { request, close }; }, (e) => { close(); throw e; });
}
