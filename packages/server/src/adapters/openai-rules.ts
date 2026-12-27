import type { ModelRules } from "./model-proxy.js";

// D46, OpenAI half: what a Codex agent's model call may contain on its way to the Responses API (lead, 2026-12-05). Allow-
// lists, not deny-lists, measured from the pinned Codex CLI (0.174, runner flags) in codex-gate, which fails on anything new.
// Same reason as the Anthropic side: exec could otherwise use provider-side tools, URL inputs or stored server state to get
// around egress and /decide.

/** Only the streaming Responses call; Codex makes no other request through the tunnel (measured: no models, no telemetry). */
export function allowedOpenAI(method: string, path: string): boolean {
  return method === "POST" && path === "/v1/responses";
}

/** P1: the hired model exactly (one approved model; no family or alias). */
export const allowedOpenAIModel = (hired: string, requested: unknown): boolean => typeof requested === "string" && requested === hired;

/** Top-level fields the pinned CLI sends. Not previous_response_id or conversation (server-side state), nor anything else. */
export const OPENAI_BODY_KEYS: readonly string[] = ["client_metadata", "include", "input", "model", "parallel_tool_calls", "prompt_cache_key", "reasoning", "store", "stream", "text", "tool_choice", "tools"];
/** Plain client tools only: no hosted web_search, file_search, code_interpreter, mcp, image_generation or computer_use. */
export const OPENAI_TOOL_TYPES: readonly string[] = ["function", "custom"];
/** Top-level tools: the plain ones, plus Codex's own tool_search, which must run in the client (execution "client"), the
 *  same rule as its tool_search_call/tool_search_output items. Codex declares it when an agent has deferred MCP tools. */
export const OPENAI_TOP_TOOL_TYPES: readonly string[] = [...OPENAI_TOOL_TYPES, "tool_search"];
/** What a tool_search_output may list: client tools, and namespaces of them (how Codex delivers MCP tools). */
export const OPENAI_SEARCH_TOOL_TYPES: readonly string[] = ["function", "custom", "namespace"];
/** Input items: the measured ones, plus `reasoning`, which the CLI echoes back from a real model (encrypted). */
export const OPENAI_ITEM_TYPES: readonly string[] = ["message", "function_call", "function_call_output", "custom_tool_call", "custom_tool_call_output", "tool_search_call", "tool_search_output", "reasoning", "additional_tools"];
/**
 * D65: the code-mode models (gpt-6-luna, gpt-5.6-luna; tool_mode "code_mode_only" in the CLI's model metadata) get their
 * direct tools in one `additional_tools` developer item instead of `tools`, measured from the pinned CLI (0.174). Exactly
 * these namespaces and tools, each with its type; anything else in the item is refused. `exec` runs JavaScript in a V8
 * isolate with no file system, network, Node or console; every tool it calls (apply_patch, MCP tools) goes through the
 * PreToolUse hook like a direct call, and so do the collaboration tools, which the hook refuses (measured).
 * 0.180 (#236, lead #239) adds functions.list_agent_models (every 6-series model) and functions.send_message_to_user_async
 * (gpt-6.3-astra): both are direct-only (exec's JS is not given them) and a refusing hook blocks both (measured, codex.test.ts).
 */
export const OPENAI_CODE_MODE_TOOLS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  functions: { exec: "custom", wait: "function", request_user_input: "function", request_user_input_async: "function", list_agent_models: "function", send_message_to_user_async: "function" },
  clock: { sleep: "function" },
  collaboration: { followup_task: "function", interrupt_agent: "function", list_agents: "function", send_message: "function", spawn_agent: "function", wait_agent: "function" },
};
export const OPENAI_ROLES: readonly string[] = ["user", "assistant", "developer"];
/** Message content parts. input_image only as a data: URL (never a URL Anthropic- or OpenAI-side would fetch, never a file id). No input_file. */
export const OPENAI_PART_TYPES: readonly string[] = ["input_text", "output_text", "input_image"];
export const OPENAI_INCLUDE: readonly string[] = ["reasoning.encrypted_content"];
const MAX_DEPTH = 8;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function toolsRefusal(tools: unknown, allowed: readonly string[], depth = 0): string | undefined {
  if (tools === undefined) return undefined;
  if (!Array.isArray(tools)) return "tools must be a list";
  if (depth > MAX_DEPTH) return "tools are nested too deep";
  for (const t of tools) {
    if (!isObj(t) || typeof t["type"] !== "string" || !allowed.includes(t["type"])) return `tool type ${isObj(t) ? String(t["type"]).slice(0, 40) : "?"} is not allowed through the platform`;
    if (t["type"] === "namespace") { const why = toolsRefusal(t["tools"], OPENAI_TOOL_TYPES, depth + 1); if (why) return why; }
    if (t["type"] === "tool_search" && t["execution"] !== "client") return "tool search must run in the client";
  }
  return undefined;
}

function additionalToolsRefusal(it: Record<string, unknown>): string | undefined {
  for (const k of Object.keys(it)) if (!["type", "id", "role", "tools"].includes(k)) return `field ${k.slice(0, 40)} of additional_tools is not allowed through the platform`;
  if (it["role"] !== undefined && it["role"] !== "developer") return "additional_tools must come from the developer";
  if (!Array.isArray(it["tools"])) return "additional_tools must list tools";
  for (const ns of it["tools"]) {
    if (!isObj(ns) || ns["type"] !== "namespace" || typeof ns["name"] !== "string" || !Object.hasOwn(OPENAI_CODE_MODE_TOOLS, ns["name"])) return `additional tool ${isObj(ns) ? String(ns["name"] ?? ns["type"]).slice(0, 40) : "?"} is not allowed through the platform`;
    const known = OPENAI_CODE_MODE_TOOLS[ns["name"]]!;
    if (!Array.isArray(ns["tools"])) return "a namespace must list tools";
    for (const t of ns["tools"]) {
      if (!isObj(t) || typeof t["name"] !== "string" || !Object.hasOwn(known, t["name"]) || t["type"] !== known[t["name"]]) return `additional tool ${isObj(t) ? `${ns["name"]}.${String(t["name"]).slice(0, 40)}` : "?"} is not allowed through the platform`;
    }
  }
  return undefined;
}

function partsRefusal(content: unknown): string | undefined {
  if (typeof content === "string" || content === undefined) return undefined;
  if (!Array.isArray(content)) return "content must be text or a list of parts";
  for (const p of content) {
    if (!isObj(p) || typeof p["type"] !== "string" || !OPENAI_PART_TYPES.includes(p["type"])) return `content part ${isObj(p) ? String(p["type"]).slice(0, 40) : "?"} is not allowed through the platform`;
    if (p["type"] === "input_image") {
      if (p["file_id"] !== undefined) return "an image by file id is not allowed through the platform";
      if (typeof p["image_url"] !== "string" || !p["image_url"].startsWith("data:")) return "an image must be sent inline (a data: URL)";
    }
  }
  return undefined;
}

/** Why this Responses body may not go to OpenAI, or undefined. */
export function openaiBodyRefusal(hired: string, raw: ArrayBuffer): string | undefined {
  let b: unknown;
  try { b = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)); } catch { return "the body is not JSON"; }
  if (!isObj(b)) return "the body is not a JSON object";
  for (const k of Object.keys(b)) if (!OPENAI_BODY_KEYS.includes(k)) return `field ${k.slice(0, 40)} is not allowed through the platform`;
  if (!allowedOpenAIModel(hired, b["model"])) return "that model is not this agent's model";
  // The Responses API stores by default: it must be off, explicitly.
  if (b["store"] !== false) return "store must be false";
  if (b["include"] !== undefined && (!Array.isArray(b["include"]) || b["include"].some((x) => typeof x !== "string" || !OPENAI_INCLUDE.includes(x)))) return "an include value is not allowed through the platform";
  const tools = toolsRefusal(b["tools"], OPENAI_TOP_TOOL_TYPES);
  if (tools) return tools;
  // tool_choice can never force a hosted tool: a mode, or a function or custom tool that is in `tools` (QA on 2e3829d).
  const tc = b["tool_choice"];
  if (tc !== undefined && !(typeof tc === "string" && ["auto", "none", "required"].includes(tc))) {
    const named = isObj(tc) && (tc["type"] === "function" || tc["type"] === "custom") && typeof tc["name"] === "string" && Object.keys(tc).every((k) => k === "type" || k === "name")
      && Array.isArray(b["tools"]) && (b["tools"] as unknown[]).some((t) => isObj(t) && t["type"] === tc["type"] && t["name"] === tc["name"]);
    if (!named) return "tool_choice is not allowed through the platform";
  }
  const input = b["input"];
  if (typeof input === "string") return undefined;
  if (!Array.isArray(input)) return "input must be text or a list";
  for (const it of input) {
    if (!isObj(it)) return "an input item must be an object";
    const type = it["type"] ?? (it["role"] !== undefined ? "message" : undefined);
    if (typeof type !== "string" || !OPENAI_ITEM_TYPES.includes(type)) return `input item ${String(type).slice(0, 40)} is not allowed through the platform`;
    if (type === "message") {
      if (typeof it["role"] !== "string" || !OPENAI_ROLES.includes(it["role"])) return "a message role is not allowed through the platform";
      const why = partsRefusal(it["content"]); if (why) return why;
    }
    // Tool search runs in the CLI (measured: execution "client"); a server-side search would be a hosted tool.
    if ((type === "tool_search_call" || type === "tool_search_output") && it["execution"] !== "client") return "tool search must run in the client";
    if (type === "tool_search_output") { const why = toolsRefusal(it["tools"], OPENAI_SEARCH_TOOL_TYPES); if (why) return why; }
    if (type === "additional_tools") { const why = additionalToolsRefusal(it); if (why) return why; }
    if ((type === "function_call_output" || type === "custom_tool_call_output") && Array.isArray(it["output"])) { const why = partsRefusal(it["output"]); if (why) return why; }
  }
  return undefined;
}

// ---- Where a Codex agent's calls go, and with which credential (lead on 2e3829d) ----


export const CHATGPT_CODEX = "https://chatgpt.com/backend-api/codex";
/**
 * The owner's OpenAI sign-in, as stored in the CredentialStore: a ChatGPT login (OAuth) only. No API key (owner, request #7,
 * 2026-12-05: too expensive); one stored before then reads as not signed in.
 */
export type OpenAICredential = { kind: "chatgpt"; accessToken: string; accountId: string; refreshToken?: string; expiresAt?: number };
const VISIBLE = /^[\x21-\x7e]{20,8000}$/;
const ACCOUNT = /^[A-Za-z0-9_-]{1,100}$/;

export function parseOpenAICredential(stored: string): OpenAICredential | undefined {
  let j: unknown;
  try { j = JSON.parse(stored); } catch { return undefined; }
  if (!isObj(j)) return undefined;
  if (j["kind"] === "chatgpt" && typeof j["accessToken"] === "string" && VISIBLE.test(j["accessToken"]) && typeof j["accountId"] === "string" && ACCOUNT.test(j["accountId"]))
    return { kind: "chatgpt", accessToken: j["accessToken"], accountId: j["accountId"], ...(typeof j["refreshToken"] === "string" ? { refreshToken: j["refreshToken"] } : {}), ...(typeof j["expiresAt"] === "number" ? { expiresAt: j["expiresAt"] } : {}) };
  return undefined;
}

/**
 * client_metadata goes to OpenAI on the owner's account. The pinned CLI fills it with session_id, turn_id, root_turn_id,
 * x-codex-installation-id and x-codex-turn-metadata (measured): the same identifying data dropped from the x-codex-* headers.
 * Sent as {} instead (QA and lead on 2e3829d). Runs after the checks, so the body is known-good JSON.
 */
export function stripClientMetadata(raw: ArrayBuffer): ArrayBuffer {
  const b = JSON.parse(new TextDecoder().decode(raw)) as Record<string, unknown>;
  if (!("client_metadata" in b)) return raw;
  b["client_metadata"] = {};
  const out = new TextEncoder().encode(JSON.stringify(b));
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
}

/** Forwarded from the CLI: content-type and accept only. Codex's originator, session-id, thread-id and x-codex-* never leave. */
const OPENAI_FORWARD = ["content-type", "accept"] as const;

/**
 * The ChatGPT login goes only to chatgpt.com/backend-api/codex/responses, with no fallback. The account header is set here
 * from the stored credential, never from the client. `bases` is only for tests (a fake).
 */
export function openaiRules(bases: { chatgpt?: string } = {}): ModelRules {
  return {
    provider: "openai",
    allowed: allowedOpenAI,
    headerRefusal: () => undefined, // nothing but OPENAI_FORWARD is passed on, so there is nothing to refuse
    bodyRefusal: (hired, raw) => openaiBodyRefusal(hired, raw),
    rewrite: stripClientMetadata,
    upstream(path, client, stored) {
      const cred = parseOpenAICredential(stored);
      if (!cred) return { refused: "the OpenAI sign-in is not usable; sign in again" };
      const c = isObj(client) ? client : {};
      const headers: Record<string, string> = {};
      for (const h of OPENAI_FORWARD) { const v = c[h]; if (typeof v === "string" && v.length <= 200 && !/[\r\n\0]/.test(v)) headers[h] = v; }
      if (path !== "/v1/responses") return { refused: "not allowed through the platform" };
      return { url: `${bases.chatgpt ?? CHATGPT_CODEX}/responses`, headers: { ...headers, authorization: `Bearer ${cred.accessToken}`, "chatgpt-account-id": cred.accountId } };
    },
  };
}
