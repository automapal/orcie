// D46: the server end of the model tunnel. The agent's container holds no provider credential: its CLI calls the agent service,
// which announces each call on the turn's stream as a `model_request` line. Here the call is checked, its body pulled from the
// container, sent to the provider with the real credential, and the answer streamed back into the container.
// - Strip, then set: nothing the container sends is used as a credential; only FORWARD_HEADERS pass, then the real one is set.
// - Only allow-listed methods and paths on the provider's own host; redirects are never followed.
// - Errors carry no request headers. Every call is audited per agent and rate-limited.
export const ANTHROPIC_API = "https://api.anthropic.com";
export const MODEL_BODY_MAX = 32 * 1024 * 1024;
export const MODEL_CALLS_PER_MINUTE = 300;
export const MODEL_CONCURRENT_PER_AGENT = 8;
/** The largest max_tokens a request may ask for. */
export const MAX_OUTPUT_TOKENS = 128_000;
const FORWARD_HEADERS = ["content-type", "accept", "anthropic-version", "anthropic-beta"];
/** The OAuth beta that a subscription token (sk-ant-oat…) needs on the API. */
const OAUTH_BETA = "oauth-2025-04-20";
/** Anthropic calls an agent may make: messages, token counting, the model list. Query: nothing, or Claude Code's `beta=true`. */
export function allowedAnthropic(method, path) {
    if (method === "POST" && /^\/v1\/messages(\/count_tokens)?(\?beta=true)?$/.test(path))
        return true;
    return method === "GET" && /^\/v1\/models(\/[A-Za-z0-9._-]{1,100})?(\?beta=true)?$/.test(path);
}
/**
 * The model lock, enforced here because exec can call the tunnel itself with the turn's key (QA on D46). A Claude agent may use
 * the family it was hired with (`sonnet` allows `claude-sonnet-…`; a full id allows only itself) and the Haiku family, which
 * Claude Code uses for background work such as titles. Nothing else.
 */
export function allowedClaudeModel(hired, requested) {
    if (typeof requested !== "string" || !/^claude-[a-z0-9.-]{1,80}$/.test(requested))
        return false;
    if (requested === hired)
        return true;
    const fam = (f) => requested.startsWith(`claude-${f}-`) || new RegExp(`^claude-[0-9.-]+-${f}(-|$)`).test(requested);
    return (/^(sonnet|opus|haiku)$/.test(hired) && fam(hired)) || fam("haiku");
}
/**
 * What the pinned Claude Code sends (measured in hook-ci, which fails if the CLI sends anything else): the top-level body keys,
 * plus the plain sampling settings, and its betas. Anything else is refused, so exec can't use the tunnel to switch on
 * Anthropic's server-side tools (MCP connector, code execution, Files) and reach out from Anthropic's side (lead, 00ec362).
 */
export const BODY_KEYS = ["context_management", "max_tokens", "messages", "metadata", "model", "output_config", "stream", "system", "thinking", "tool_choice", "tools",
    "temperature", "top_p", "top_k", "stop_sequences"];
export const CLIENT_BETAS = ["advanced-tool-use-2025-11-20", "claude-code-20250219", "context-management-2025-06-27", "effort-2025-11-24", "interleaved-thinking-2025-05-14",
    "mid-conversation-tool-changes-2026-07-01", "per-turn-control-2026-07-01", "thinking-display-updates-2026-08-18", "thinking-token-count-2026-05-13"];
// per-turn-control-2026-07-01: the pinned CLI 2.1.335 started sending it on the owner's 0.0.41 install (2026-12-05), with no
// CLI change, so the CLI turns it on remotely. Every turn was refused (403) until it was on this list.
/**
 * Content blocks, at any depth of `messages` and `system`. Measured in hook-ci (text, tool_use, tool_result, image with a
 * base64 source), plus what the CLI echoes back from a real model or a file it reads: thinking, redacted_thinking, web
 * search's own blocks, and a PDF or text document. Sources are base64 or text only: a `url` (or `file`) source would make
 * Anthropic fetch it from its own side, past egress and /decide (QA on 5c82bfe).
 */
export const BLOCK_TYPES = ["text", "image", "document", "tool_use", "tool_result", "thinking", "redacted_thinking", "server_tool_use", "web_search_tool_result", "web_search_result",
    "tool_reference"];
/**
 * `tool_reference` (owner's HR report): what ToolSearch's result hands back, naming a deferred tool the CLI already holds. QA's
 * narrow form: only inside a tool_result's content, exactly {type, tool_name}, and the name is a tool in the same request's
 * `tools`, so a reference can't bring in anything new. Loading a tool unlocks nothing: calls still go through the allowlist
 * and the hook.
 */
const TOOL_REFERENCE = "tool_reference";
export const SOURCE_TYPES = ["base64", "text"];
const MAX_DEPTH = 32;
/**
 * Walks content (a string, or a list of blocks, whose `content` may nest). Returns why not, or undefined. `toolNames`: the
 * request's tool names, for tool_reference; `inToolResult`: whether `v` is a tool_result's content.
 */
export function contentRefusal(v, depth = 0, toolNames = new Set(), inToolResult = false) {
    if (depth > MAX_DEPTH)
        return "content is nested too deep";
    if (typeof v === "string" || v === undefined || v === null)
        return undefined;
    if (!Array.isArray(v))
        return "content must be text or a list of blocks";
    for (const b of v) {
        if (typeof b !== "object" || b === null || Array.isArray(b))
            return "a content block must be an object";
        const o = b;
        if (typeof o["type"] !== "string" || !BLOCK_TYPES.includes(o["type"]))
            return `content block ${String(o["type"]).slice(0, 40)} is not allowed through the platform`;
        if (o["type"] === TOOL_REFERENCE) {
            if (!inToolResult)
                return "a tool_reference is allowed only inside a tool_result";
            if (Object.keys(o).some((k) => k !== "type" && k !== "tool_name"))
                return "a tool_reference may hold only type and tool_name";
            if (typeof o["tool_name"] !== "string" || !toolNames.has(o["tool_name"]))
                return "a tool_reference must name a tool in this request";
            continue;
        }
        if (o["source"] !== undefined) {
            const st = typeof o["source"] === "object" && o["source"] !== null ? o["source"]["type"] : undefined;
            if (typeof st !== "string" || !SOURCE_TYPES.includes(st))
                return `a ${o["type"]} source of type ${String(st).slice(0, 40)} is not allowed through the platform`;
        }
        const inner = contentRefusal(o["content"], depth + 1, toolNames, o["type"] === "tool_result");
        if (inner)
            return inner;
    }
    return undefined;
}
/** A tool is a plain client tool (no type, or custom), or Anthropic's web search, which Claude Code's WebSearch uses. */
const WEB_SEARCH_TOOL = /^web_search_\d{8}$/;
/** Every beta must be on CLIENT_BETAS. Returns why not, or undefined. */
export function betaRefusal(header) {
    if (header === undefined)
        return undefined;
    if (typeof header !== "string")
        return "bad anthropic-beta";
    for (const b of header.split(",").map((x) => x.trim()).filter(Boolean))
        if (!CLIENT_BETAS.includes(b))
            return `beta ${b.slice(0, 60)} is not allowed through the platform`;
    return undefined;
}
/**
 * Checks a messages or count_tokens body: JSON, only known keys, plain tools (web search only in a turn with web on, as
 * /decide treats WebSearch), the locked model, and a bounded max_tokens. Returns why not, or undefined.
 */
export function bodyRefusal(hired, raw, web = false) {
    let b;
    try {
        b = JSON.parse(Buffer.from(raw).toString("utf8"));
    }
    catch {
        return "the request body is not JSON";
    }
    if (typeof b !== "object" || b === null)
        return "the request body is not a JSON object";
    const o = b;
    const extra = Object.keys(o).find((k) => !BODY_KEYS.includes(k));
    if (extra !== undefined)
        return `request field ${extra.slice(0, 40)} is not allowed through the platform`;
    if (o["tools"] !== undefined) {
        if (!Array.isArray(o["tools"]))
            return "tools must be a list";
        for (const t of o["tools"]) {
            const type = typeof t === "object" && t !== null ? t["type"] : "bad";
            if (type === undefined || type === "custom")
                continue;
            if (typeof type === "string" && WEB_SEARCH_TOOL.test(type)) {
                if (web)
                    continue;
                return "web search is off for this turn";
            }
            return `tool type ${String(type).slice(0, 40)} is not allowed through the platform`;
        }
    }
    const toolNames = new Set(Array.isArray(o["tools"]) ? o["tools"].flatMap((t) => (typeof t === "object" && t !== null && typeof t["name"] === "string" ? [t["name"]] : [])) : []);
    if (o["messages"] !== undefined) {
        if (!Array.isArray(o["messages"]))
            return "messages must be a list";
        for (const m of o["messages"]) {
            if (typeof m !== "object" || m === null)
                return "a message must be an object";
            const why = contentRefusal(m["content"], 0, toolNames);
            if (why)
                return why;
        }
    }
    const sys = contentRefusal(o["system"]);
    if (sys)
        return sys;
    if (!allowedClaudeModel(hired, o["model"]))
        return `model ${String(o["model"]).slice(0, 60)} is not this agent's model`;
    if (o["max_tokens"] !== undefined && !(typeof o["max_tokens"] === "number" && Number.isInteger(o["max_tokens"]) && o["max_tokens"] > 0 && o["max_tokens"] <= MAX_OUTPUT_TOKENS))
        return `max_tokens must be 1 to ${MAX_OUTPUT_TOKENS}`;
    return undefined;
}
/** Reads a response body, giving up (undefined) past `max` bytes: the cap holds before the whole body is in memory. */
async function readCapped(r, max) {
    if (Number(r.headers.get("content-length") ?? 0) > max) {
        await r.body?.cancel();
        return undefined;
    }
    const parts = [];
    let n = 0;
    for await (const c of r.body) {
        n += c.length;
        if (n > max) {
            await r.body?.cancel().catch(() => undefined);
            return undefined;
        }
        parts.push(c);
    }
    const buf = Buffer.concat(parts); // may sit in Node's shared pool: copy out exactly its own bytes
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}
/** The headers sent upstream: the forwardable ones from the CLI (no credential among them, CR/LF refused), then the real one. */
export function upstreamHeaders(client, credential) {
    const out = {};
    const c = (typeof client === "object" && client !== null ? client : {});
    for (const h of FORWARD_HEADERS) {
        const v = c[h];
        if (typeof v === "string" && v.length <= 2000 && !/[\r\n\0]/.test(v))
            out[h] = v;
    }
    if (credential.startsWith("sk-ant-oat")) {
        out["authorization"] = `Bearer ${credential}`;
        const betas = (out["anthropic-beta"] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
        if (!betas.includes(OAUTH_BETA))
            betas.push(OAUTH_BETA);
        out["anthropic-beta"] = betas.join(",");
    }
    else
        out["x-api-key"] = credential;
    return out;
}
/** Anthropic (Claude agents). `base` is only for tests (a fake API). */
export function anthropicRules(base = ANTHROPIC_API) {
    return {
        provider: "anthropic",
        allowed: allowedAnthropic,
        headerRefusal: (h) => betaRefusal(h?.["anthropic-beta"]),
        bodyRefusal: (hired, raw, web) => bodyRefusal(hired, raw, web),
        upstream: (path, client, credential) => ({ url: `${base}${path}`, headers: upstreamHeaders(client, credential) }),
    };
}
/** Per agent: at most MODEL_CONCURRENT_PER_AGENT calls at once and MODEL_CALLS_PER_MINUTE in any minute. */
export function createModelLimiter(now = Date.now, perMinute = MODEL_CALLS_PER_MINUTE, concurrent = MODEL_CONCURRENT_PER_AGENT) {
    const recent = new Map(), open = new Map();
    return {
        take(agentId) {
            const t = now(), w = (recent.get(agentId) ?? []).filter((x) => t - x < 60_000);
            if (w.length >= perMinute || (open.get(agentId) ?? 0) >= concurrent) {
                recent.set(agentId, w);
                return false;
            }
            w.push(t);
            recent.set(agentId, w);
            open.set(agentId, (open.get(agentId) ?? 0) + 1);
            return true;
        },
        done(agentId) { open.set(agentId, Math.max(0, (open.get(agentId) ?? 1) - 1)); },
    };
}
/** Handles one model_request: always ends by answering the container (the provider's answer, or a refusal). */
export async function proxyModelCall(d, l, signal) {
    const auth = { Authorization: `Bearer ${d.agentToken}` };
    const started = Date.now();
    const reply = async (status, type, body) => {
        await d.fetch(`${d.base}/modelresponse/${l.id}`, { method: "POST", headers: { ...auth, "x-orcie-status": String(status), "x-orcie-content-type": type }, body, signal, ...(body && typeof body !== "string" ? { duplex: "half" } : {}) }).then((r) => r.body?.cancel(), () => undefined);
    };
    const refuse = async (status, message) => {
        d.audit?.(d.agentId, `refused ${status} ${l.method} ${l.path.slice(0, 120)}: ${message}`);
        await reply(status, "application/json", JSON.stringify({ type: "error", error: { type: status === 429 ? "rate_limit_error" : "permission_error", message } }));
    };
    // Not an id our agent service makes: there is no call to answer (its /modelresponse route would not match); audit it.
    if (!/^[0-9a-f]{24}$/.test(l.id)) {
        d.audit?.(d.agentId, "refused: a model_request with a malformed id");
        return;
    }
    if (l.provider !== d.rules.provider)
        return refuse(403, `this agent's provider is ${d.rules.provider === "anthropic" ? "Anthropic" : "OpenAI"}`);
    if (!d.rules.allowed(l.method, l.path))
        return refuse(403, `${l.method} ${l.path.split("?")[0]?.slice(0, 80)} is not allowed through the platform`);
    if (typeof l.length === "number" && l.length > MODEL_BODY_MAX)
        return refuse(413, "request too large");
    const hdr = d.rules.headerRefusal(typeof l.headers === "object" && l.headers !== null ? l.headers : undefined);
    if (hdr)
        return refuse(403, hdr);
    const credential = await d.credential();
    if (!credential)
        return refuse(503, "the provider is not signed in");
    const target = d.rules.upstream(l.path, l.headers, credential);
    if ("refused" in target)
        return refuse(503, target.refused);
    if (!d.limiter.take(d.agentId))
        return refuse(429, "too many model calls from this agent; slow down");
    try {
        let body;
        if (l.method === "POST") {
            const b = await d.fetch(`${d.base}/modelbody/${l.id}`, { headers: auth, signal });
            if (!b.ok) {
                await b.body?.cancel();
                return refuse(502, "the request body could not be read");
            }
            body = await readCapped(b, MODEL_BODY_MAX);
            if (!body)
                return refuse(413, "request too large");
            const why = d.rules.bodyRefusal(d.hiredModel, body, d.webAllowed());
            if (why)
                return refuse(403, why);
            if (d.rules.rewrite)
                body = d.rules.rewrite(body);
        }
        let up;
        try {
            up = await d.fetch(target.url, { method: l.method, headers: target.headers, ...(body ? { body } : {}), redirect: "manual", signal });
        }
        catch (e) {
            if (signal.aborted)
                return;
            return refuse(502, "the provider could not be reached");
        }
        // A redirect would carry the real credential elsewhere: never followed, and its target is not passed on either.
        if (up.status >= 300 && up.status < 400) {
            await up.body?.cancel();
            return refuse(502, "the provider answered with a redirect, which is refused");
        }
        d.audit?.(d.agentId, `${l.method} ${l.path.split("?")[0]} ${up.status} ${Date.now() - started}ms`);
        await reply(up.status, up.headers.get("content-type") ?? "application/json", up.body);
    }
    finally {
        d.limiter.done(d.agentId);
    }
}
