// D46: the server end of the model tunnel. The agent's container holds no provider credential: its CLI calls the agent service,
// which announces each call on the turn's stream as a `model_request` line. Here the call is checked, its body pulled from the
// container, sent to the provider with the real credential, and the answer streamed back into the container.
// - Strip, then set: nothing the container sends is used as a credential; only FORWARD_HEADERS pass, then the real one is set.
// - Only allow-listed methods and paths on the provider's own host; redirects are never followed.
// - Errors carry no request headers. Every call is audited per agent and rate-limited.

import { resumeLabel } from "../ports.js";

export { resumeLabel };
export const ANTHROPIC_API = "https://api.anthropic.com";
export const MODEL_BODY_MAX = 32 * 1024 * 1024;
export const MODEL_CALLS_PER_MINUTE = 300;
export const MODEL_CONCURRENT_PER_AGENT = 8;
/** The largest max_tokens a request may ask for. */
export const MAX_OUTPUT_TOKENS = 128_000;
const FORWARD_HEADERS = ["content-type", "accept", "anthropic-version", "anthropic-beta"] as const;
/** The OAuth beta that a subscription token (sk-ant-oat…) needs on the API. */
const OAUTH_BETA = "oauth-2025-04-20";

/** Anthropic calls an agent may make: messages, token counting, the model list. Query: nothing, or Claude Code's `beta=true`. */
export function allowedAnthropic(method: string, path: string): boolean {
  if (method === "POST" && /^\/v1\/messages(\/count_tokens)?(\?beta=true)?$/.test(path)) return true;
  return method === "GET" && /^\/v1\/models(\/[A-Za-z0-9._-]{1,100})?(\?beta=true)?$/.test(path);
}

/**
 * The model lock, enforced here because exec can call the tunnel itself with the turn's key (QA on D46). A Claude agent may use
 * the family it was hired with (`sonnet` allows `claude-sonnet-…`; a full id allows only itself) and the Haiku family, which
 * Claude Code uses for background work such as titles. Nothing else.
 */
export function allowedClaudeModel(hired: string, requested: unknown): boolean {
  if (typeof requested !== "string" || !/^claude-[a-z0-9.-]{1,80}$/.test(requested)) return false;
  if (requested === hired) return true;
  const fam = (f: string) => requested.startsWith(`claude-${f}-`) || new RegExp(`^claude-[0-9.-]+-${f}(-|$)`).test(requested);
  return (/^(sonnet|opus|haiku)$/.test(hired) && fam(hired)) || fam("haiku");
}

/**
 * What the pinned Claude Code sends (measured in hook-ci, which fails if the CLI sends anything else): the top-level body keys,
 * plus the plain sampling settings, and its betas. Anything else is refused, so exec can't use the tunnel to switch on
 * Anthropic's server-side tools (MCP connector, code execution, Files) and reach out from Anthropic's side (lead, 00ec362).
 */
export const BODY_KEYS: readonly string[] = ["context_management", "max_tokens", "messages", "metadata", "model", "output_config", "stream", "system", "thinking", "tool_choice", "tools",
  "temperature", "top_p", "top_k", "stop_sequences"];
export const CLIENT_BETAS: readonly string[] = ["advanced-tool-use-2025-11-20", "claude-code-20250219", "context-management-2025-06-27", "effort-2025-11-24", "interleaved-thinking-2025-05-14",
  "mid-conversation-tool-changes-2026-07-01", "per-turn-control-2026-07-01", "structured-outputs-2025-12-15", "thinking-display-updates-2026-08-18", "thinking-token-count-2026-05-13"];
// structured-outputs-2025-12-15 (commander, acceptance 2026-12-14): Claude Code's side calls send it, and every one was refused
// 403. It only constrains the reply's shape (a JSON schema in output_config, `strict` on a client tool): no server tool, no
// fetch from Anthropic's side, no new body key. The body checks below still apply unchanged with it on.
// per-turn-control-2026-07-01: the pinned CLI 2.1.335 started sending it on the owner's 0.0.41 install (2026-12-05), with no
// CLI change, so the CLI turns it on remotely. Every turn was refused (403) until it was on this list.
// 2.1.358 (Opus 5.6, 2026-12-27): re-measured against hook-ci's fake API (a plain, a Bash/Read/ToolSearch and a web/image turn):
// it sends a subset of these lists (no new body key, beta, block or source type), so none changed.
/**
 * Content blocks, at any depth of `messages` and `system`. Measured in hook-ci (text, tool_use, tool_result, image with a
 * base64 source), plus what the CLI echoes back from a real model or a file it reads: thinking, redacted_thinking, web
 * search's own blocks, and a PDF or text document. Sources are base64 or text only: a `url` (or `file`) source would make
 * Anthropic fetch it from its own side, past egress and /decide (QA on 5c82bfe).
 */
export const BLOCK_TYPES: readonly string[] = ["text", "image", "document", "tool_use", "tool_result", "thinking", "redacted_thinking", "server_tool_use", "web_search_tool_result", "web_search_result",
  "tool_reference", "tool_addition", "tool_removal"];
/**
 * `tool_reference` (owner's HR report): what ToolSearch's result hands back, naming a deferred tool the CLI already holds. QA's
 * narrow form: only inside a tool_result's content, exactly {type, tool_name}, and the name is a tool in the same request's
 * `tools`, so a reference can't bring in anything new. Loading a tool unlocks nothing: calls still go through the allowlist
 * and the hook.
 */
const TOOL_REFERENCE = "tool_reference";
export const SOURCE_TYPES: readonly string[] = ["base64", "text"];
const MAX_DEPTH = 32;

/**
 * Walks content (a string, or a list of blocks, whose `content` may nest). Returns why not, or undefined. `toolNames`: the
 * request's tool names, for tool_reference; `inToolResult`: whether `v` is a tool_result's content.
 */
export function contentRefusal(v: unknown, depth = 0, toolNames: ReadonlySet<string> = new Set(), inToolResult = false): string | undefined {
  if (depth > MAX_DEPTH) return "content is nested too deep";
  if (typeof v === "string" || v === undefined || v === null) return undefined;
  if (!Array.isArray(v)) return "content must be text or a list of blocks";
  for (const b of v) {
    if (typeof b !== "object" || b === null || Array.isArray(b)) return "a content block must be an object";
    const o = b as Record<string, unknown>;
    if (typeof o["type"] !== "string" || !BLOCK_TYPES.includes(o["type"])) return `content block ${String(o["type"]).slice(0, 40)} is not allowed through the platform`;
    if (o["type"] === TOOL_REFERENCE) {
      if (!inToolResult) return "a tool_reference is allowed only inside a tool_result";
      if (Object.keys(o).some((k) => k !== "type" && k !== "tool_name")) return "a tool_reference may hold only type and tool_name";
      if (typeof o["tool_name"] !== "string" || !toolNames.has(o["tool_name"])) return "a tool_reference must name a tool in this request";
      continue;
    }
    if (o["type"] === "tool_addition" || o["type"] === "tool_removal") {
      // Mid-conversation tool changes (mid-conversation-tool-changes-2026-07-01, which is on CLIENT_BETAS): DSH emits these when
      // the browser/roster gains or loses tools mid-session. Narrow form, like tool_reference: `{type, tool: {type:
      // "tool_reference", name}}`, and the name must be a tool in this same request, so a change can only re-announce a tool the
      // request already carries.
      if (inToolResult) return "a tool change is not allowed inside a tool_result";
      if (Object.keys(o).some((k) => k !== "type" && k !== "tool")) return "a tool change may hold only type and tool";
      const t = o["tool"];
      if (typeof t !== "object" || t === null || Array.isArray(t)) return "a tool change must hold a tool";
      const tt = t as Record<string, unknown>;
      if (tt["type"] !== "tool_reference") return "a tool change must hold a tool_reference";
      if (Object.keys(tt).some((k) => k !== "type" && k !== "name")) return "a tool change's tool may hold only type and name";
      if (typeof tt["name"] !== "string" || !toolNames.has(tt["name"])) return "a tool change must name a tool in this request";
      continue;
    }
    if (o["source"] !== undefined) {
      const st = typeof o["source"] === "object" && o["source"] !== null ? (o["source"] as Record<string, unknown>)["type"] : undefined;
      if (typeof st !== "string" || !SOURCE_TYPES.includes(st)) return `a ${o["type"]} source of type ${String(st).slice(0, 40)} is not allowed through the platform`;
    }
    const inner = contentRefusal(o["content"], depth + 1, toolNames, o["type"] === "tool_result");
    if (inner) return inner;
  }
  return undefined;
}

/** A tool is a plain client tool (no type, or custom), or Anthropic's web search, which Claude Code's WebSearch uses. */
const WEB_SEARCH_TOOL = /^web_search_\d{8}$/;

/**
 * Betas dropped, never forwarded and never refused (2026-12-05): the CLI turned on `fallback-credit-2026-06-01` remotely, and
 * every turn was refused. Its name says it lets a call fall back to paid credit at the subscription limit; the owner said no
 * spending, so the proxy doesn't opt in on the owner's behalf. Without it, a call at the limit fails with Anthropic's own
 * limit error. These are known drops: audited on the call's line, never told to the owner.
 */
// redact-thinking (commander's walk on eb578929): the CLI asks for thinking blocks to come back redacted; without it they come back
// plain, and Orcie posts only text blocks, so dropping it changes no reply.
export const DROPPED_BETAS: readonly RegExp[] = [/^fallback-credit-\d{4}-\d{2}-\d{2}$/i, /^redact-thinking-\d{4}-\d{2}-\d{2}$/i]; // any letter case (QA)
const knownDrop = (b: string) => DROPPED_BETAS.some((r) => r.test(b));
// [automapal-orcie-be-3] D46 betas amendment (port of PR 97): any beta not on CLIENT_BETAS is taken out of the header and the
// call goes on, instead of a 403 for the whole turn. Body keys, block types and the model lock are checked as before, so a
// beta still unlocks nothing.
const dropped = (b: string) => !CLIENT_BETAS.includes(b);
const betaList = (headers: unknown): string[] => {
  const h = typeof headers === "object" && headers !== null ? (headers as Record<string, unknown>)["anthropic-beta"] : undefined;
  return typeof h === "string" ? h.split(",").map((x) => x.trim()).filter(Boolean) : [];
};

/** How a beta looks: lowercase words and a date (`per-turn-control-2026-07-01`). */
const BETA_SHAPE = /^[a-z][a-z0-9-]{0,48}-\d{4}-\d{2}-\d{2}$/;
/**
 * A dropped beta's name as it may be audited and shown to the owner: the name when it looks like a beta (at most 60
 * characters), otherwise a fixed word. Whatever runs in the container can send any header, so no other text passes.
 */
export function betaName(b: string): string {
  return BETA_SHAPE.test(b) ? b : "(a malformed name)";
}

/** The dropped betas a client header carried, by betaName, for the audit line (QA: shows whether the CLI starts depending on one). */
export function droppedBetas(headers: unknown): string[] {
  return betaList(headers).filter(dropped).map((b) => betaName(b.toLowerCase()));
}

/** The dropped betas that are not known drops (DROPPED_BETAS), by betaName: these are told to the owner (betaDropped). */
export function unknownBetas(headers: unknown): string[] {
  return betaList(headers).filter((b) => dropped(b) && !knownDrop(b)).map((b) => betaName(b.toLowerCase()));
}

/**
 * The header must be text (a repeated header arrives as a list and is refused). A beta that isn't on CLIENT_BETAS is not
 * refused: upstreamHeaders drops it. Returns why not, or undefined.
 */
export function betaRefusal(header: unknown): string | undefined {
  if (header === undefined) return undefined;
  if (typeof header !== "string") return "bad anthropic-beta";
  return undefined;
}

/**
 * Checks a messages or count_tokens body: JSON, only known keys, plain tools (web search only in a turn with web on, as
 * /decide treats WebSearch), the locked model, and a bounded max_tokens. Returns why not, or undefined.
 */
export function bodyRefusal(hired: string, raw: ArrayBuffer, web = false, modelOk: (hired: string, requested: unknown) => boolean = allowedClaudeModel): string | undefined {
  let b: unknown;
  try { b = JSON.parse(Buffer.from(raw).toString("utf8")); } catch { return "the request body is not JSON"; }
  if (typeof b !== "object" || b === null) return "the request body is not a JSON object";
  const o = b as Record<string, unknown>;
  const extra = Object.keys(o).find((k) => !BODY_KEYS.includes(k));
  if (extra !== undefined) return `request field ${extra.slice(0, 40)} is not allowed through the platform`;
  if (o["tools"] !== undefined) {
    if (!Array.isArray(o["tools"])) return "tools must be a list";
    for (const t of o["tools"] as unknown[]) {
      const type = typeof t === "object" && t !== null ? (t as Record<string, unknown>)["type"] : "bad";
      if (type === undefined || type === "custom") continue;
      if (typeof type === "string" && WEB_SEARCH_TOOL.test(type)) { if (web) continue; return "web search is off for this turn"; }
      return `tool type ${String(type).slice(0, 40)} is not allowed through the platform`;
    }
  }
  const toolNames = new Set(Array.isArray(o["tools"]) ? (o["tools"] as unknown[]).flatMap((t) => (typeof t === "object" && t !== null && typeof (t as Record<string, unknown>)["name"] === "string" ? [(t as Record<string, unknown>)["name"] as string] : [])) : []);
  if (o["messages"] !== undefined) {
    if (!Array.isArray(o["messages"])) return "messages must be a list";
    for (const m of o["messages"] as unknown[]) {
      if (typeof m !== "object" || m === null) return "a message must be an object";
      const why = contentRefusal((m as Record<string, unknown>)["content"], 0, toolNames);
      if (why) return why;
    }
  }
  const sys = contentRefusal(o["system"]);
  if (sys) return sys;
  if (!modelOk(hired, o["model"])) return `model ${String(o["model"]).slice(0, 60)} is not this agent's model`;
  if (o["max_tokens"] !== undefined && !(typeof o["max_tokens"] === "number" && Number.isInteger(o["max_tokens"]) && o["max_tokens"] > 0 && o["max_tokens"] <= MAX_OUTPUT_TOKENS)) return `max_tokens must be 1 to ${MAX_OUTPUT_TOKENS}`;
  return undefined;
}

/** Reads a response body, giving up (undefined) past `max` bytes: the cap holds before the whole body is in memory. */
async function readCapped(r: Response, max: number): Promise<ArrayBuffer | undefined> {
  if (Number(r.headers.get("content-length") ?? 0) > max) { await r.body?.cancel(); return undefined; }
  const parts: Uint8Array[] = []; let n = 0;
  for await (const c of r.body as unknown as AsyncIterable<Uint8Array>) {
    n += c.length;
    if (n > max) { await r.body?.cancel().catch(() => undefined); return undefined; }
    parts.push(c);
  }
  const buf = Buffer.concat(parts); // may sit in Node's shared pool: copy out exactly its own bytes
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

/** The headers sent upstream: the forwardable ones from the CLI (no credential among them, CR/LF refused), then the real one. */
export function upstreamHeaders(client: unknown, credential: string): Record<string, string> {
  const out: Record<string, string> = {};
  const c = (typeof client === "object" && client !== null ? client : {}) as Record<string, unknown>;
  for (const h of FORWARD_HEADERS) { const v = c[h]; if (typeof v === "string" && v.length <= 2000 && !/[\r\n\0]/.test(v)) out[h] = v; }
  if (out["anthropic-beta"] !== undefined) {
    const kept = out["anthropic-beta"].split(",").map((s) => s.trim()).filter((b) => b && !dropped(b));
    if (kept.length) out["anthropic-beta"] = kept.join(","); else delete out["anthropic-beta"];
  }
  if (credential.startsWith("sk-ant-oat")) {
    out["authorization"] = `Bearer ${credential}`;
    const betas = (out["anthropic-beta"] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    if (!betas.includes(OAUTH_BETA)) betas.push(OAUTH_BETA);
    out["anthropic-beta"] = betas.join(",");
  } else out["x-api-key"] = credential;
  return out;
}

/**
 * One provider's side of the proxy (D46): which calls may pass, the checks on their headers and body, and where they go with
 * which credential headers. Each provider brings its own; proxyModelCall has no default, so a call is only ever checked by the
 * rules of the provider the agent was hired with.
 */
export interface ModelRules {
  /** The provider segment of /model/<provider>/… this agent may use. */
  provider: "anthropic" | "openai" | "gemini";
  allowed(method: string, path: string): boolean;
  headerRefusal(clientHeaders: Record<string, unknown> | undefined): string | undefined;
  bodyRefusal(hired: string, raw: ArrayBuffer, webAllowed: boolean, path: string): string | undefined;
  /** After the checks pass: the body as sent upstream, if the provider's rules change it (none for Anthropic). */
  rewrite?(raw: ArrayBuffer, path: string, credential: string): ArrayBuffer;
  /** The answer's bytes as passed on, when the provider's call is made in another shape than the container's (Gemini: Code Assist's wrapper). */
  transformResponse?(path: string): TransformStream<Uint8Array, Uint8Array>;
  /** The upstream URL and headers for this stored credential, or a reason it can't be used. */
  upstream(path: string, clientHeaders: unknown, credential: string): { url: string; headers: Record<string, string> } | { refused: string };
}

/** Anthropic (Claude agents). `base` is only for tests (a fake API). */
export function anthropicRules(base = ANTHROPIC_API): ModelRules {
  return {
    provider: "anthropic",
    allowed: allowedAnthropic,
    headerRefusal: (h) => betaRefusal(h?.["anthropic-beta"]),
    bodyRefusal: (hired, raw, web) => bodyRefusal(hired, raw, web),
    upstream: (path, client, credential) => ({ url: `${base}${path}`, headers: upstreamHeaders(client, credential) }),
  };
}

/** D112: OpenRouter's Anthropic-compatible API. */
export const OPENROUTER_API = "https://openrouter.ai/api";
/** The key's shape (OpenRouter's own prefix); nothing else is stored or sent as a bearer. */
export const OPENROUTER_KEY = /^sk-or-v1-[A-Za-z0-9_-]{20,200}$/;
/**
 * D112: the rules for an OpenRouter agent, which runs Claude Code. The container's CLI speaks Anthropic's wire format to the
 * tunnel's `anthropic` segment (the CLI's own), so `provider` is that segment; what differs is where the call goes and with what:
 * only POST /v1/messages, on OpenRouter's host, with the owner's key as the bearer, and no model but the hired one (its id is
 * OpenRouter's, e.g. openai/gpt-5; the CLI is told every family means that model). The key never leaves the server.
 */
export function openrouterRules(base = OPENROUTER_API): ModelRules { return bearerRules(base, OPENROUTER_KEY, "the OpenRouter key is not usable; sign in again"); }

/** The rules of a Claude-Code-compatible API reached with the owner's key as the bearer (OpenRouter, DeepSeek). */
function bearerRules(base: string, keyShape: RegExp, badKey: string): ModelRules {
  return {
    provider: "anthropic",
    allowed: (method, path) => method === "POST" && /^\/v1\/messages(\?beta=true)?$/.test(path),
    headerRefusal: (h) => betaRefusal(h?.["anthropic-beta"]),
    bodyRefusal: (hired, raw, web) => bodyRefusal(hired, raw, web, (h, r) => typeof r === "string" && r === h),
    upstream: (path, client, credential) => {
      if (!keyShape.test(credential)) return { refused: badKey };
      const c = (typeof client === "object" && client !== null ? client : {}) as Record<string, unknown>;
      const headers: Record<string, string> = { authorization: `Bearer ${credential}` };
      for (const h of ["content-type", "accept", "anthropic-version"]) { const v = c[h]; if (typeof v === "string" && v.length <= 200 && !/[\r\n\0]/.test(v)) headers[h] = v; }
      return { url: `${base}${path}`, headers };
    },
  };
}

/** D138: DeepSeek's Anthropic-compatible API. */
export const DEEPSEEK_API = "https://api.deepseek.com/anthropic";
/** The key's shape (DeepSeek's: sk- and 32 characters; the bounds keep a legacy 48-character OpenAI key out); nothing else is stored or sent as a bearer. */
export const DEEPSEEK_KEY = /^sk-[A-Za-z0-9]{24,40}$/;
/** D138: the rules for a DeepSeek agent: OpenRouter's, on DeepSeek's host, with the owner's DeepSeek key. */
export function deepseekRules(base = DEEPSEEK_API): ModelRules { return bearerRules(base, DEEPSEEK_KEY, "the DeepSeek key is not usable; sign in again"); }

/**
 * #558: the rules for a local-model agent: OpenRouter's (POST /v1/messages only, the hired model only), at the endpoint's registered
 * address, with the owner's optional key as the bearer. `credential` is the key, or NO_LOCAL_KEY ("-") when the endpoint has none (the proxy refuses an empty credential). The agent never sees the address or the key.
 */
export const NO_LOCAL_KEY = "-";
export function localRules(base: string): ModelRules {
  const r = bearerRules(base, /^.{0,500}$/, "the local model's key is not usable");
  return { ...r, upstream: (path, client, credential) => {
    const t = r.upstream(path, client, credential);
    if ("refused" in t) return t;
    if (credential === NO_LOCAL_KEY) delete t.headers["authorization"];
    return t;
  } };
}

export interface ModelCallLine { id: string; provider: string; method: string; path: string; headers?: unknown; length?: unknown }
export interface ModelProxyDeps {
  fetch: typeof fetch;
  /** #558: the fetch for the provider call only (a local endpoint's pinned one); the container's own calls use `fetch`. */
  upstreamFetch?: typeof fetch;
  /** #558: told when the provider call could not connect at all. */
  onUnreachable?: () => void;
  /** The container's agent service and its token. */
  base: string; agentToken: string;
  /** Commander item 3b: told the provider's status for each answer that came back (the turn uses a 429 to name a usage limit).
   *  #1007: with a 429, also when the provider's limit resets (ms since epoch), from its headers or the cooldown already running. */
  onUpstreamStatus?: (status: number, resumeAt?: number) => void;
  /** #1007: the provider's cooldown after a 429, shared by all its agents (see createProviderCooldown), and the key in it
   *  (the account the agent's calls use). While it runs, calls are refused here without reaching the provider. */
  cooldown?: ProviderCooldown; cooldownKey?: string;
  agentId: string;
  /** The model the agent was hired with, for the model lock. */
  hiredModel: string;
  /** Whether web search may run: the agent's web setting, read as each call arrives (lead and QA, 5165349). */
  webAllowed(): boolean;
  credential(): string | undefined | Promise<string | undefined>;
  /** The hired provider's rules (anthropicRules, openaiRules). Required: there is no default. */
  rules: ModelRules;
  /** Per-agent limits, shared across turns (see createModelLimiter). */
  limiter: ModelLimiter;
  /** `repeatKey` (#1007): rows with the same key are one event (a provider's 429s during one cooldown); the sink may collapse them into one row with a count. */
  audit?: (agentId: string, detail: string, repeatKey?: string) => void;
  /** [automapal-orcie-be-3] D46 betas amendment: a beta dropped from this call that isn't a known drop, by betaName; the receiver
   *  audits it and tells the owner once per name (createBetaDrops). */
  betaDropped?: (agentId: string, name: string) => void;
  /** One JSON line per upstream call (see modelCallLine); the server log. Never a body, key or header value but retry-after. */
  log?: (line: string) => void;
  /** Restricted turns: the most output tokens one call may ask for. The request is rewritten down to it (and extended thinking dropped, which needs a larger budget). */
  maxTokens?: number;
}

/** Lowers max_tokens (and the OpenAI spellings) to `n` and drops extended thinking; the rest of the request is untouched. Not JSON: unchanged (the body checks refuse it before). */
export function capOutput(raw: ArrayBuffer, n: number): ArrayBuffer {
  let b: unknown;
  try { b = JSON.parse(Buffer.from(raw).toString("utf8")); } catch { return raw; }
  if (typeof b !== "object" || b === null || Array.isArray(b)) return raw;
  const o = b as Record<string, unknown>;
  for (const k of ["max_tokens", "max_output_tokens", "max_completion_tokens"]) if (k in o || k === "max_tokens") o[k] = typeof o[k] === "number" ? Math.min(o[k] as number, n) : n;
  delete o["thinking"];
  const out = new TextEncoder().encode(JSON.stringify(o));
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
}

/** What the last upstream call of each agent answered, so the next call to the same path can say it is a retry. */
const lastOutcome = new WeakMap<ModelLimiter, Map<string, { path: string; status: number }>>();

/** The structured log line for one upstream call. Only numbers, the path without its query, and retry-after. */
export function modelCallLine(f: { agentId: string; method: string; path: string; phase: "start" | "done" | "failed"; status?: number; headersMs?: number; totalMs?: number; retried?: boolean; retryAfter?: string | null; bytes?: number; firstByteMs?: number; lastByteMs?: number }): string {
  const ra = f.retryAfter && /^[0-9]{1,10}$/.test(f.retryAfter.trim()) ? Number(f.retryAfter.trim()) : f.retryAfter ? "set" : undefined;
  return JSON.stringify({ model_call: { agent: f.agentId, method: f.method, path: f.path.split("?")[0]?.slice(0, 80), phase: f.phase,
    ...(f.status !== undefined ? { status: f.status } : {}), ...(f.headersMs !== undefined ? { headers_ms: f.headersMs } : {}),
    ...(f.totalMs !== undefined ? { total_ms: f.totalMs } : {}), ...(f.retried !== undefined ? { retried: f.retried } : {}),
    ...(f.bytes !== undefined ? { bytes: f.bytes } : {}), ...(f.firstByteMs !== undefined ? { first_byte_ms: f.firstByteMs } : {}), ...(f.lastByteMs !== undefined ? { last_byte_ms: f.lastByteMs } : {}),
    ...(ra !== undefined ? { retry_after: ra } : {}) } });
}

export interface ModelLimiter { take(agentId: string): boolean; done(agentId: string): void }
/** Per agent: at most MODEL_CONCURRENT_PER_AGENT calls at once and MODEL_CALLS_PER_MINUTE in any minute. */
export function createModelLimiter(now: () => number = Date.now, perMinute = MODEL_CALLS_PER_MINUTE, concurrent = MODEL_CONCURRENT_PER_AGENT): ModelLimiter {
  const recent = new Map<string, number[]>(), open = new Map<string, number>();
  return {
    take(agentId) {
      const t = now(), w = (recent.get(agentId) ?? []).filter((x) => t - x < 60_000);
      if (w.length >= perMinute || (open.get(agentId) ?? 0) >= concurrent) { recent.set(agentId, w); return false; }
      w.push(t); recent.set(agentId, w); open.set(agentId, (open.get(agentId) ?? 0) + 1);
      return true;
    },
    done(agentId) { open.set(agentId, Math.max(0, (open.get(agentId) ?? 1) - 1)); },
  };
}

/** #1007: how long a provider stays cooled down after a 429 that names no reset, and the longest cooldown a header may ask for. */
export const COOLDOWN_DEFAULT_MS = 60_000;
export const COOLDOWN_MAX_MS = 7 * 24 * 3600_000;

/** #1007: after a provider answers 429, every agent on the same account waits until the limit resets instead of each retrying on its own. */
export interface ProviderCooldown {
  /** When the cooldown on `key` ends, while it runs; undefined when there is none. */
  until(key: string): number | undefined;
  /** Starts or extends the cooldown on `key` to `untilMs`. `gen` names this cooldown (the same while it runs); `fresh` is true when it was not running. */
  trip(key: string, untilMs: number): { gen: number; fresh: boolean };
  /** The running cooldown's generation on `key`, or undefined. */
  gen(key: string): number | undefined;
}
/** Module-wide, so a generation names one cooldown across every provider's (the audit sink is shared). */
let cooldownGens = 0;
export function createProviderCooldown(now: () => number = Date.now): ProviderCooldown {
  const m = new Map<string, { until: number; gen: number }>();
  const live = (key: string) => { const c = m.get(key); if (c && c.until > now()) return c; if (c) m.delete(key); return undefined; };
  return {
    until: (key) => live(key)?.until,
    gen: (key) => live(key)?.gen,
    trip(key, untilMs) {
      const c = live(key);
      if (c) { c.until = Math.max(c.until, untilMs); return { gen: c.gen, fresh: false }; }
      const gen = ++cooldownGens; m.set(key, { until: untilMs, gen });
      return { gen, fresh: true };
    },
  };
}

/** #1007: when a 429's limit resets. retry-after (seconds or an HTTP date) wins when it is usable: it is the server's own answer.
 *  Otherwise the latest of the rate-limit reset headers (epoch seconds, RFC 3339 or OpenAI durations). Anthropic's unified reset is
 *  the 5-hour window, so it counts only when anthropic-ratelimit-unified-status is "rejected": a per-minute 429 must not stop the
 *  account for hours. Nothing usable: now + COOLDOWN_DEFAULT_MS. Never more than COOLDOWN_MAX_MS away. */
export function resetAt(h: Headers, now: number): number {
  const at = (v: string | null, secondsAreDelta: boolean): number | undefined => {
    const s = v?.trim();
    if (!s) return undefined;
    if (/^[0-9]{1,12}(\.[0-9]+)?$/.test(s)) { const n = Number(s); return secondsAreDelta || n < 1e9 ? now + n * 1000 : n * 1000; }
    const t = Date.parse(s);
    return Number.isFinite(t) ? t : undefined;
  };
  const cap = (t: number) => Math.min(t, now + COOLDOWN_MAX_MS);
  const retry = at(h.get("retry-after"), true);
  if (retry !== undefined && retry > now) return cap(retry);
  const named: (number | undefined)[] = [];
  if (h.get("anthropic-ratelimit-unified-status")?.trim().toLowerCase() === "rejected") named.push(at(h.get("anthropic-ratelimit-unified-reset"), false));
  for (const k of ["anthropic-ratelimit-requests-reset", "anthropic-ratelimit-tokens-reset", "anthropic-ratelimit-input-tokens-reset", "anthropic-ratelimit-output-tokens-reset", "x-ratelimit-reset-requests", "x-ratelimit-reset-tokens"]) {
    const v = h.get(k);
    // OpenAI's x-ratelimit-reset-* are durations like "6m0s" / "20ms": read those as a delta.
    const dur = v && /^([0-9]+(\.[0-9]+)?(ms|h|m|s))+$/.test(v.trim()) ? durationMs(v.trim()) : undefined;
    named.push(dur !== undefined ? now + dur : at(v, false));
  }
  const ok = named.filter((t): t is number => t !== undefined && t > now);
  return cap(ok.length ? Math.max(...ok) : now + COOLDOWN_DEFAULT_MS);
}
function durationMs(s: string): number {
  let ms = 0;
  for (const [, n, u] of s.matchAll(/([0-9]+(?:\.[0-9]+)?)(ms|h|m|s)/g)) ms += Number(n) * ({ h: 3600_000, m: 60_000, s: 1000, ms: 1 } as Record<string, number>)[u!]!;
  return ms;
}

/** Handles one model_request: always ends by answering the container (the provider's answer, or a refusal). */
export async function proxyModelCall(d: ModelProxyDeps, l: ModelCallLine, signal: AbortSignal): Promise<void> {
  const auth = { Authorization: `Bearer ${d.agentToken}` };
  const started = Date.now();
  const reply = async (status: number, type: string, body: BodyInit | null) => {
    await d.fetch(`${d.base}/modelresponse/${l.id}`, { method: "POST", headers: { ...auth, "x-orcie-status": String(status), "x-orcie-content-type": type }, body, signal, ...(body && typeof body !== "string" ? { duplex: "half" } : {}) } as RequestInit).then((r) => r.body?.cancel(), () => undefined);
  };
  const refuse = async (status: number, message: string) => {
    d.audit?.(d.agentId, `refused ${status} ${l.method} ${l.path.split("?")[0]?.slice(0, 120)}: ${message}`); // never the query string
    await reply(status, "application/json", JSON.stringify({ type: "error", error: { type: status === 429 ? "rate_limit_error" : "permission_error", message } }));
  };
  // Not an id our agent service makes: there is no call to answer (its /modelresponse route would not match); audit it.
  if (!/^[0-9a-f]{24}$/.test(l.id)) { d.audit?.(d.agentId, "refused: a model_request with a malformed id"); return; }
  if (l.provider !== d.rules.provider) return refuse(403, `this agent's provider is ${({ anthropic: "Anthropic", openai: "OpenAI", gemini: "Gemini" })[d.rules.provider]}`);
  if (!d.rules.allowed(l.method, l.path)) return refuse(403, `${l.method} ${l.path.split("?")[0]?.slice(0, 80)} is not allowed through the platform`);
  if (typeof l.length === "number" && l.length > MODEL_BODY_MAX) return refuse(413, "request too large");
  const hdr = d.rules.headerRefusal(typeof l.headers === "object" && l.headers !== null ? l.headers as Record<string, unknown> : undefined);
  if (hdr) return refuse(403, hdr);
  // An unknown beta is dropped (upstreamHeaders) and the call goes on, instead of a 403 for the whole turn (D46 amendment).
  if (d.rules.provider === "anthropic") for (const n of unknownBetas(l.headers)) d.betaDropped?.(d.agentId, n);
  const credential = await d.credential();
  if (!credential) return refuse(503, "the provider is not signed in");
  const target = d.rules.upstream(l.path, l.headers, credential);
  if ("refused" in target) return refuse(503, target.refused);
  // #1007: the provider said its limit was reached: nobody on this account calls it again before the reset.
  const ck = d.cooldownKey ?? "", cooled = d.cooldown?.until(ck);
  if (cooled !== undefined) {
    const message = `the provider's usage limit was reached; it resumes at ${resumeLabel(cooled)}`;
    d.onUpstreamStatus?.(429, cooled);
    d.audit?.(d.agentId, `refused 429 ${l.method} ${l.path.split("?")[0]?.slice(0, 120)}: ${message}`, `429:${d.cooldown!.gen(ck)}`);
    return reply(429, "application/json", JSON.stringify({ type: "error", error: { type: "rate_limit_error", message } }));
  }
  if (!d.limiter.take(d.agentId)) return refuse(429, "too many model calls from this agent; slow down");
  const prev = lastOutcome.get(d.limiter)?.get(d.agentId);
  const retried = prev !== undefined && prev.path === l.path.split("?")[0] && (prev.status >= 429 || prev.status === 0);
  const note = (phase: "start" | "done" | "failed", extra: { status?: number; headersMs?: number; retryAfter?: string | null; bytes?: number; firstByteMs?: number; lastByteMs?: number } = {}) =>
    d.log?.(modelCallLine({ agentId: d.agentId, method: l.method, path: l.path, phase, retried, ...(phase === "start" ? {} : { totalMs: Date.now() - started }), ...extra }));
  const remember = (status: number) => { let m = lastOutcome.get(d.limiter); if (!m) lastOutcome.set(d.limiter, m = new Map()); m.set(d.agentId, { path: l.path.split("?")[0] ?? "", status }); };
  note("start");
  try {
    let body: ArrayBuffer | undefined;
    if (l.method === "POST") {
      const b = await d.fetch(`${d.base}/modelbody/${l.id}`, { headers: auth, signal });
      if (!b.ok) { await b.body?.cancel(); return refuse(502, "the request body could not be read"); }
      body = await readCapped(b, MODEL_BODY_MAX);
      if (!body) return refuse(413, "request too large");
      const why = d.rules.bodyRefusal(d.hiredModel, body, d.webAllowed(), l.path);
      if (why) return refuse(403, why);
      if (d.rules.rewrite) body = d.rules.rewrite(body, l.path, credential);
      if (d.maxTokens !== undefined) body = capOutput(body, d.maxTokens);
    }
    let up: Response;
    try {
      up = await (d.upstreamFetch ?? d.fetch)(target.url, { method: l.method, headers: target.headers, ...(body ? { body } : {}), redirect: "manual", signal });
    } catch (e) {
      remember(0); note("failed", { status: 0 });
      if (signal.aborted) return;
      d.onUnreachable?.();
      return refuse(502, "the provider could not be reached");
    }
    // A redirect would carry the real credential elsewhere: never followed, and its target is not passed on either.
    if (up.status >= 300 && up.status < 400) { await up.body?.cancel(); return refuse(502, "the provider answered with a redirect, which is refused"); }
    const gone = droppedBetas(l.headers);
    // #1007: a 429 puts the provider (this account) on one cooldown until its reset; the 429s of that cooldown are one audit event.
    const resume = up.status === 429 ? resetAt(up.headers, Date.now()) : undefined;
    const tripped = resume !== undefined ? d.cooldown?.trip(ck, resume) : undefined;
    d.audit?.(d.agentId, `${l.method} ${l.path.split("?")[0]} ${up.status} ${Date.now() - started}ms${gone.length ? ` (dropped beta ${gone.join(",")})` : ""}`, ...(tripped ? [`429:${tripped.gen}`] : []));
    const headersMs = Date.now() - started, retryAfter = up.headers.get("retry-after");
    remember(up.status);
    if (resume !== undefined) d.onUpstreamStatus?.(up.status, d.cooldown?.until(ck) ?? resume); else d.onUpstreamStatus?.(up.status);
    // The answer's bytes are counted as they pass (counts and times only): a call that hangs shows whether upstream went quiet or kept sending.
    let bytes = 0, firstByteMs: number | undefined, lastByteMs: number | undefined;
    const shaped = up.body && up.ok && d.rules.transformResponse ? up.body.pipeThrough(d.rules.transformResponse(l.path)) : up.body;
    const counted = shaped ? shaped.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform(c, ctl) { bytes += c.byteLength; const t = Date.now() - started; firstByteMs ??= t; lastByteMs = t; ctl.enqueue(c); } })) : null;
    await reply(up.status, up.headers.get("content-type") ?? "application/json", counted);
    note(signal.aborted ? "failed" : "done", { status: up.status, headersMs, retryAfter, bytes, ...(firstByteMs !== undefined ? { firstByteMs } : {}), ...(lastByteMs !== undefined ? { lastByteMs } : {}) });
  } finally {
    d.limiter.done(d.agentId);
  }
}
