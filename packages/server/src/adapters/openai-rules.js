// D46, OpenAI half: what a Codex agent's model call may contain on its way to the Responses API (lead, 2026-12-05). Allow-
// lists, not deny-lists, measured from the pinned Codex CLI (0.174, runner flags) in codex-gate, which fails on anything new.
// Same reason as the Anthropic side: exec could otherwise use provider-side tools, URL inputs or stored server state to get
// around egress and /decide.
/** Only the streaming Responses call; Codex makes no other request through the tunnel (measured: no models, no telemetry). */
export function allowedOpenAI(method, path) {
    return method === "POST" && path === "/v1/responses";
}
/** P1: the hired model exactly (one approved model; no family or alias). */
export const allowedOpenAIModel = (hired, requested) => typeof requested === "string" && requested === hired;
/** Top-level fields the pinned CLI sends. Not previous_response_id or conversation (server-side state), nor anything else. */
export const OPENAI_BODY_KEYS = ["client_metadata", "include", "input", "model", "parallel_tool_calls", "prompt_cache_key", "reasoning", "store", "stream", "text", "tool_choice", "tools"];
/** Plain client tools only: no hosted web_search, file_search, code_interpreter, mcp, image_generation or computer_use. */
export const OPENAI_TOOL_TYPES = ["function", "custom"];
/** What a tool_search_output may list: client tools, and namespaces of them (how Codex delivers MCP tools). */
export const OPENAI_SEARCH_TOOL_TYPES = ["function", "custom", "namespace"];
/** Input items: the measured ones, plus `reasoning`, which the CLI echoes back from a real model (encrypted). */
export const OPENAI_ITEM_TYPES = ["message", "function_call", "function_call_output", "custom_tool_call", "custom_tool_call_output", "tool_search_call", "tool_search_output", "reasoning"];
export const OPENAI_ROLES = ["user", "assistant", "developer"];
/** Message content parts. input_image only as a data: URL (never a URL Anthropic- or OpenAI-side would fetch, never a file id). No input_file. */
export const OPENAI_PART_TYPES = ["input_text", "output_text", "input_image"];
export const OPENAI_INCLUDE = ["reasoning.encrypted_content"];
const MAX_DEPTH = 8;
const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
function toolsRefusal(tools, allowed, depth = 0) {
    if (tools === undefined)
        return undefined;
    if (!Array.isArray(tools))
        return "tools must be a list";
    if (depth > MAX_DEPTH)
        return "tools are nested too deep";
    for (const t of tools) {
        if (!isObj(t) || typeof t["type"] !== "string" || !allowed.includes(t["type"]))
            return `tool type ${isObj(t) ? String(t["type"]).slice(0, 40) : "?"} is not allowed through the platform`;
        if (t["type"] === "namespace") {
            const why = toolsRefusal(t["tools"], OPENAI_TOOL_TYPES, depth + 1);
            if (why)
                return why;
        }
    }
    return undefined;
}
function partsRefusal(content) {
    if (typeof content === "string" || content === undefined)
        return undefined;
    if (!Array.isArray(content))
        return "content must be text or a list of parts";
    for (const p of content) {
        if (!isObj(p) || typeof p["type"] !== "string" || !OPENAI_PART_TYPES.includes(p["type"]))
            return `content part ${isObj(p) ? String(p["type"]).slice(0, 40) : "?"} is not allowed through the platform`;
        if (p["type"] === "input_image") {
            if (p["file_id"] !== undefined)
                return "an image by file id is not allowed through the platform";
            if (typeof p["image_url"] !== "string" || !p["image_url"].startsWith("data:"))
                return "an image must be sent inline (a data: URL)";
        }
    }
    return undefined;
}
/** Why this Responses body may not go to OpenAI, or undefined. */
export function openaiBodyRefusal(hired, raw) {
    let b;
    try {
        b = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
    }
    catch {
        return "the body is not JSON";
    }
    if (!isObj(b))
        return "the body is not a JSON object";
    for (const k of Object.keys(b))
        if (!OPENAI_BODY_KEYS.includes(k))
            return `field ${k.slice(0, 40)} is not allowed through the platform`;
    if (!allowedOpenAIModel(hired, b["model"]))
        return "that model is not this agent's model";
    // The Responses API stores by default: it must be off, explicitly.
    if (b["store"] !== false)
        return "store must be false";
    if (b["include"] !== undefined && (!Array.isArray(b["include"]) || b["include"].some((x) => typeof x !== "string" || !OPENAI_INCLUDE.includes(x))))
        return "an include value is not allowed through the platform";
    const tools = toolsRefusal(b["tools"], OPENAI_TOOL_TYPES);
    if (tools)
        return tools;
    // tool_choice can never force a hosted tool: a mode, or a function or custom tool that is in `tools` (QA on 2e3829d).
    const tc = b["tool_choice"];
    if (tc !== undefined && !(typeof tc === "string" && ["auto", "none", "required"].includes(tc))) {
        const named = isObj(tc) && (tc["type"] === "function" || tc["type"] === "custom") && typeof tc["name"] === "string" && Object.keys(tc).every((k) => k === "type" || k === "name")
            && Array.isArray(b["tools"]) && b["tools"].some((t) => isObj(t) && t["type"] === tc["type"] && t["name"] === tc["name"]);
        if (!named)
            return "tool_choice is not allowed through the platform";
    }
    const input = b["input"];
    if (typeof input === "string")
        return undefined;
    if (!Array.isArray(input))
        return "input must be text or a list";
    for (const it of input) {
        if (!isObj(it))
            return "an input item must be an object";
        const type = it["type"] ?? (it["role"] !== undefined ? "message" : undefined);
        if (typeof type !== "string" || !OPENAI_ITEM_TYPES.includes(type))
            return `input item ${String(type).slice(0, 40)} is not allowed through the platform`;
        if (type === "message") {
            if (typeof it["role"] !== "string" || !OPENAI_ROLES.includes(it["role"]))
                return "a message role is not allowed through the platform";
            const why = partsRefusal(it["content"]);
            if (why)
                return why;
        }
        // Tool search runs in the CLI (measured: execution "client"); a server-side search would be a hosted tool.
        if ((type === "tool_search_call" || type === "tool_search_output") && it["execution"] !== "client")
            return "tool search must run in the client";
        if (type === "tool_search_output") {
            const why = toolsRefusal(it["tools"], OPENAI_SEARCH_TOOL_TYPES);
            if (why)
                return why;
        }
        if ((type === "function_call_output" || type === "custom_tool_call_output") && Array.isArray(it["output"])) {
            const why = partsRefusal(it["output"]);
            if (why)
                return why;
        }
    }
    return undefined;
}
// ---- Where a Codex agent's calls go, and with which credential (lead on 2e3829d) ----
export const CHATGPT_CODEX = "https://chatgpt.com/backend-api/codex";
const VISIBLE = /^[\x21-\x7e]{20,8000}$/;
const ACCOUNT = /^[A-Za-z0-9_-]{1,100}$/;
export function parseOpenAICredential(stored) {
    let j;
    try {
        j = JSON.parse(stored);
    }
    catch {
        return undefined;
    }
    if (!isObj(j))
        return undefined;
    if (j["kind"] === "chatgpt" && typeof j["accessToken"] === "string" && VISIBLE.test(j["accessToken"]) && typeof j["accountId"] === "string" && ACCOUNT.test(j["accountId"]))
        return { kind: "chatgpt", accessToken: j["accessToken"], accountId: j["accountId"], ...(typeof j["refreshToken"] === "string" ? { refreshToken: j["refreshToken"] } : {}), ...(typeof j["expiresAt"] === "number" ? { expiresAt: j["expiresAt"] } : {}) };
    return undefined;
}
/**
 * client_metadata goes to OpenAI on the owner's account. The pinned CLI fills it with session_id, turn_id, root_turn_id,
 * x-codex-installation-id and x-codex-turn-metadata (measured): the same identifying data dropped from the x-codex-* headers.
 * Sent as {} instead (QA and lead on 2e3829d). Runs after the checks, so the body is known-good JSON.
 */
export function stripClientMetadata(raw) {
    const b = JSON.parse(new TextDecoder().decode(raw));
    if (!("client_metadata" in b))
        return raw;
    b["client_metadata"] = {};
    const out = new TextEncoder().encode(JSON.stringify(b));
    return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
}
/** Forwarded from the CLI: content-type and accept only. Codex's originator, session-id, thread-id and x-codex-* never leave. */
const OPENAI_FORWARD = ["content-type", "accept"];
/**
 * The ChatGPT login goes only to chatgpt.com/backend-api/codex/responses, with no fallback. The account header is set here
 * from the stored credential, never from the client. `bases` is only for tests (a fake).
 */
export function openaiRules(bases = {}) {
    return {
        provider: "openai",
        allowed: allowedOpenAI,
        headerRefusal: () => undefined, // nothing but OPENAI_FORWARD is passed on, so there is nothing to refuse
        bodyRefusal: (hired, raw) => openaiBodyRefusal(hired, raw),
        rewrite: stripClientMetadata,
        upstream(path, client, stored) {
            const cred = parseOpenAICredential(stored);
            if (!cred)
                return { refused: "the OpenAI sign-in is not usable; sign in again" };
            const c = isObj(client) ? client : {};
            const headers = {};
            for (const h of OPENAI_FORWARD) {
                const v = c[h];
                if (typeof v === "string" && v.length <= 200 && !/[\r\n\0]/.test(v))
                    headers[h] = v;
            }
            if (path !== "/v1/responses")
                return { refused: "not allowed through the platform" };
            return { url: `${bases.chatgpt ?? CHATGPT_CODEX}/responses`, headers: { ...headers, authorization: `Bearer ${cred.accessToken}`, "chatgpt-account-id": cred.accountId } };
        },
    };
}
