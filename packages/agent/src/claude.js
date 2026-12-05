import { spawn } from "node:child_process";
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._\-[\]]{0,63}$/;
const SESSION = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
export const validModel = (m) => typeof m === "string" && MODEL.test(m);
export const validSession = (s) => typeof s === "string" && SESSION.test(s);
const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
/** The host name of an http(s) URL, or undefined. */
export function hostOf(url) {
    if (typeof url !== "string" || url.length > 4096)
        return undefined;
    try {
        const u = new URL(url);
        return u.protocol === "https:" || u.protocol === "http:" ? u.hostname : undefined;
    }
    catch {
        return undefined;
    }
}
const TOOL_USE_ID = /^[A-Za-z0-9_-]{1,64}$/;
/**
 * The known texts of a refused call (QA): the CLI's permission check, the CLI's answer for a tool the turn's flags disable
 * (measured in hook-ci on 2.1.335: "Error: No such tool available: WebFetch. WebFetch is disabled for this session, …"), and
 * our hook's reason (service.ts). Nothing else counts, so a tool whose output merely says "not allowed" stays an error. Only
 * picks the code; the text goes nowhere.
 */
const REFUSED = /^Claude requested permissions to use |^(?:Error: )?No such tool available: ([\w-]+)\. \1 is disabled for this session\b|\S is not allowed for this agent\b/;
const resultText = (c) => typeof c === "string" ? c.slice(0, 2000) : Array.isArray(c) ? c.map((x) => (isObj(x) && typeof x["text"] === "string" ? x["text"] : "")).join("\n").slice(0, 2000) : "";
const isRefusal = (t) => REFUSED.test(t.replace(/^\s*<tool_use_error>\s*/, "").replace(/^PreToolUse:\S+ hook (?:error|blocking error)[^:\n]*:\s*/, ""));
/** Maps one line of the Claude CLI's stream-json output to turn lines. Unknown shapes give nothing. */
export function parseClaudeLine(line) {
    let j;
    try {
        j = JSON.parse(line);
    }
    catch {
        return [];
    }
    if (!isObj(j))
        return [];
    const out = [];
    if (j["type"] === "system" && j["subtype"] === "init" && validSession(j["session_id"]))
        out.push({ type: "session", id: j["session_id"] });
    // The CLI marks a model the API doesn't know with `"error": "model_not_found"` on a synthetic assistant message (seen with
    // claude 2.x: api_error_status 404, terminal_reason api_error). That field, not the text, is what we read (P0b).
    else if (j["type"] === "assistant" && j["error"] === "model_not_found")
        out.push({ type: "error", message: "the provider reports that this model doesn't exist", code: "model_not_found" });
    else if (j["type"] === "assistant" && isObj(j["message"]) && Array.isArray(j["message"]["content"])) {
        for (const b of j["message"]["content"]) {
            if (!isObj(b))
                continue;
            if (b["type"] === "text" && typeof b["text"] === "string" && b["text"] !== "")
                out.push({ type: "text", text: b["text"] });
            else if (b["type"] === "tool_use" && typeof b["name"] === "string") {
                const host = (b["name"] === "WebFetch" || b["name"] === `${BROWSER_SERVER}__browser_navigate`) && isObj(b["input"]) ? hostOf(b["input"]["url"]) : undefined;
                const id = typeof b["id"] === "string" && TOOL_USE_ID.test(b["id"]) ? b["id"] : undefined;
                out.push({ type: "tool", name: b["name"], summary: "", ...(host ? { host } : {}), ...(id ? { id } : {}) });
            }
        }
    }
    else if (j["type"] === "user" && isObj(j["message"]) && Array.isArray(j["message"]["content"])) {
        // The result of each call, so a refused one shows as failed in the activity log (owner's HR report: ToolSearch was refused
        // by --allowedTools and showed as ok).
        for (const b of j["message"]["content"]) {
            if (!isObj(b) || b["type"] !== "tool_result" || typeof b["tool_use_id"] !== "string" || !TOOL_USE_ID.test(b["tool_use_id"]))
                continue;
            if (b["is_error"] !== true) {
                out.push({ type: "tool_end", id: b["tool_use_id"], ok: true });
                continue;
            }
            out.push({ type: "tool_end", id: b["tool_use_id"], ok: false, reason: isRefusal(resultText(b["content"])) ? "refused" : "error" });
        }
    }
    else if (j["type"] === "result") {
        if (validSession(j["session_id"]))
            out.push({ type: "session", id: j["session_id"] });
        if (isObj(j["usage"]))
            out.push({ type: "usage", inputTokens: num(j["usage"]["input_tokens"]), outputTokens: num(j["usage"]["output_tokens"]) });
        if (j["is_error"] === true)
            out.push({ type: "error", message: typeof j["result"] === "string" ? j["result"].slice(0, 500) : "turn failed" });
    }
    return out;
}
/**
 * Tools an agent may use in a headless turn (D29, default deny): the built-in file and shell tools it needs inside its own
 * container, plus the platform's MCP tools by exact name. Anything else is refused. Never a bypass or skip-permissions flag.
 */
export const ALLOWED_TOOLS = [
    "Read", "Write", "Edit", "Glob", "Grep", "Bash",
    // The CLI's loader for deferred MCP tools (owner's HR report, 0.0.52): recent 2.1.x CLIs hold the platform's tools back until
    // the model loads them with ToolSearch. Loading unlocks nothing: every call still goes through this list and the hook.
    "ToolSearch",
    "mcp__orcie__remember", "mcp__orcie__recall", "mcp__orcie__read_room", "mcp__orcie__send_message",
    // Reminders and promises (spec 03.3-03.4): the caller's own only; refused while handling untrusted input.
    "mcp__orcie__remind_me", "mcp__orcie__list_reminders", "mcp__orcie__cancel_reminder",
    "mcp__orcie__promise_add", "mcp__orcie__promise_list", "mcp__orcie__promise_done", "mcp__orcie__promise_cancel",
    "mcp__orcie__ask_owner", "mcp__orcie__check_request", "mcp__orcie__use_approval",
    // HR only: the server refuses them for any other agent and outside an owner-only turn (spec 02.3).
    "mcp__orcie__hire_agent", "mcp__orcie__create_room",
];
/** The CLI's web tools, added to the allowlist only for an agent whose profile has web on (agent-browser B1). */
export const WEB_TOOLS = ["WebSearch", "WebFetch"];
/** The browser MCP server (agent-browser B2): only for an agent with its browser on; the whole server is denied otherwise. */
export const BROWSER_SERVER = "mcp__browser";
/**
 * Its tools, by name (backend on 6709669): never a prefix. Not browser_run_code_unsafe (code in the MCP server's process,
 * RCE-equivalent), browser_file_upload or browser_drop (they send files from the sidecar to a page). The sidecar's bridge
 * enforces the same list (packages/browser/src/main.mjs BROWSER_TOOLS).
 */
export const BROWSER_TOOLS = ["browser_close", "browser_resize", "browser_console_messages", "browser_handle_dialog", "browser_emulate_media",
    "browser_evaluate", "browser_find", "browser_fill_form", "browser_press_key", "browser_type", "browser_navigate", "browser_navigate_back",
    "browser_network_requests", "browser_network_request", "browser_take_screenshot", "browser_snapshot", "browser_click", "browser_drag",
    "browser_hover", "browser_select_option", "browser_tabs", "browser_wait_for"].map((t) => `${BROWSER_SERVER}__${t}`);
/** Always denied by name, even with the browser on. */
export const BROWSER_DENIED = ["browser_run_code_unsafe", "browser_file_upload", "browser_drop"].map((t) => `${BROWSER_SERVER}__${t}`);
export const isBrowserTool = (tool) => BROWSER_TOOLS.includes(tool);
export const BROWSER_PIPE_PATH = "/app/dist/browser-pipe.js";
/** Whether the hook may allow this tool in a turn (the same list the CLI gets; D39 adds the holds-a-secret rules with V). */
/** B4: asking the owner for help in the browser; a platform tool, only for an agent with its browser on (it does not taint). */
export const BROWSER_HELP_TOOL = "mcp__orcie__request_browser_help";
export const toolAllowed = (tool, web, browser = false) => ALLOWED_TOOLS.includes(tool) || (web && WEB_TOOLS.includes(tool)) || (web && browser && (isBrowserTool(tool) || tool === BROWSER_HELP_TOOL));
/** The ids of tool_result blocks in one stream-json line (a "user" message), for in-flight tracking. */
export function toolResultIds(line) {
    let j;
    try {
        j = JSON.parse(line);
    }
    catch {
        return [];
    }
    if (!isObj(j) || j["type"] !== "user" || !isObj(j["message"]) || !Array.isArray(j["message"]["content"]))
        return [];
    return j["message"]["content"].flatMap((b) => (isObj(b) && b["type"] === "tool_result" && typeof b["tool_use_id"] === "string" ? [b["tool_use_id"]] : []));
}
/** The framed profile from the platform (spec 02.3): text only, bounded, no NUL. */
export const SYSTEM_MAX = 8000;
export const validSystem = (s) => typeof s === "string" && s.length > 0 && s.length <= SYSTEM_MAX && !s.includes("\u0000");
export const withDecide = (fn, decide) => Object.assign(fn, { decide });
/**
 * The environment the CLI gets: PATH, HOME, LANG and TERM, the hook's port and per-turn token, and (D46) the tunnel's base URL
 * with the turn's model key. No provider credential is ever passed on: the container has none, and any key or token in the
 * service's own environment is dropped.
 */
export function claudeEnv(src, hook, model) {
    const env = {};
    for (const k of ["PATH", "HOME", "LANG", "TERM"])
        if (src[k] !== undefined)
            env[k] = src[k];
    if (hook) {
        env["AGENT_PORT"] = String(hook.port);
        env["ORCIE_HOOK_TOKEN"] = hook.token;
    }
    if (model) {
        env["ANTHROPIC_BASE_URL"] = `${model.root}/anthropic`;
        env["ANTHROPIC_API_KEY"] = model.key;
    }
    return env;
}
export const MCP_SERVER_PATH = "/app/dist/mcp.js";
export function claudeArgs(input) {
    if (!validModel(input.model))
        throw new Error("invalid model");
    if (input.sessionId !== undefined && !validSession(input.sessionId))
        throw new Error("invalid session");
    // The prompt goes through stdin, never argv. Headless runs cannot ask for permission, so the tools are an explicit allowlist (D29).
    // No user, project or local settings: the agent can write those files, so only managed settings (the hooks, D39) apply.
    const browser = input.web === true && input.browser === true;
    const denied = [...(input.web === true ? [] : WEB_TOOLS), ...(browser ? BROWSER_DENIED : [BROWSER_SERVER])];
    const servers = {
        ...(input.tools ? { orcie: { command: "node", args: [MCP_SERVER_PATH], env: { ORCIE_TOOL_URL: input.tools.url, ORCIE_TURN_TOKEN: input.tools.token } } } : {}),
        ...(browser ? { browser: { command: "node", args: [BROWSER_PIPE_PATH] } } : {}),
    };
    return ["-p", "--output-format", "stream-json", "--verbose", "--setting-sources", "", "--allowedTools", [...ALLOWED_TOOLS, ...(input.web === true ? WEB_TOOLS : []), ...(browser ? [...BROWSER_TOOLS, BROWSER_HELP_TOOL] : [])].join(","),
        ...(denied.length ? ["--disallowedTools", denied.join(",")] : []), "--model", input.model,
        ...(input.sessionId ? ["--resume", input.sessionId] : []),
        // Appended on every call, resumed ones too, so the current profile always applies. argv without a shell: no quoting issues.
        ...(input.system !== undefined ? (validSystem(input.system) ? ["--append-system-prompt", input.system] : (() => { throw new Error("invalid system text"); })()) : []),
        ...(Object.keys(servers).length ? ["--mcp-config", JSON.stringify({ mcpServers: servers })] : [])];
}
/** `extraArgs` is for the local hook test only (it passes `--settings`, as it cannot write managed settings); main.ts never sets it. */
export function createClaudeRunner(opts = {}) {
    return withDecide(async function* (input, signal) {
        const child = spawn(opts.bin ?? "claude", [...claudeArgs(input), ...(opts.extraArgs ?? [])], { cwd: opts.cwd, env: claudeEnv(opts.env ?? process.env, input.hook, input.modelAccess), stdio: ["pipe", "pipe", "pipe"] });
        if (child.pid !== undefined)
            input.hook?.onPid?.(child.pid);
        const kill = () => child.kill("SIGTERM");
        signal.addEventListener("abort", kill, { once: true });
        child.stdin.end(input.prompt);
        let stderr = "";
        child.stderr.on("data", (d) => { stderr = (stderr + d.toString()).slice(-2000); });
        const exited = new Promise((res) => child.on("close", (c) => res(c ?? 1)));
        let buf = "";
        let failed = false;
        try {
            for await (const chunk of child.stdout) {
                buf += chunk.toString();
                let nl;
                while ((nl = buf.indexOf("\n")) >= 0) {
                    const line = buf.slice(0, nl);
                    buf = buf.slice(nl + 1);
                    if (input.hook?.onToolResult)
                        for (const id of toolResultIds(line))
                            input.hook.onToolResult(id);
                    for (const l of parseClaudeLine(line)) {
                        if (l.type === "error")
                            failed = true;
                        yield l;
                    }
                }
            }
            if (buf.trim())
                for (const l of parseClaudeLine(buf)) {
                    if (l.type === "error")
                        failed = true;
                    yield l;
                }
            const code = await exited;
            if (code !== 0 && !failed && !signal.aborted)
                yield { type: "error", message: `claude exited with code ${code}${stderr ? `: ${stderr.trim().split("\n").pop()}` : ""}` };
        }
        finally {
            signal.removeEventListener("abort", kill);
            kill();
        }
    }, toolAllowed);
}
