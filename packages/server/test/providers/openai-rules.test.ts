import { describe, it, expect } from "vitest";
import { allowedOpenAI, allowedOpenAIModel, openaiBodyRefusal, openaiRules, parseOpenAICredential } from "../../src/adapters/openai-rules.js";
import { anthropicRules, createModelLimiter, proxyModelCall, type ModelProxyDeps } from "../../src/adapters/model-proxy.js";

const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o)).buffer as ArrayBuffer;
/** The shape the pinned Codex sends (measured), with one of each measured item. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ok = (): any => ({
  model: "gpt-5.5", store: false, stream: true, parallel_tool_calls: true, tool_choice: "auto", include: ["reasoning.encrypted_content"],
  reasoning: { effort: "medium" }, text: { verbosity: "low" }, prompt_cache_key: "k", client_metadata: { session_id: "s" },
  tools: [{ type: "function", name: "request_user_input", parameters: {} }, { type: "custom", name: "apply_patch" }],
  input: [
    { type: "message", role: "developer", content: [{ type: "input_text", text: "profile" }] },
    { type: "message", role: "user", content: [{ type: "input_text", text: "go" }, { type: "input_image", image_url: "data:image/png;base64,AA==" }] },
    { type: "tool_search_call", call_id: "c1", execution: "client", arguments: { query: "x" } },
    { type: "tool_search_output", call_id: "c1", execution: "client", tools: [{ type: "namespace", name: "mcp__orcie", tools: [{ type: "function", name: "exec" }] }] },
    { type: "function_call", call_id: "c2", name: "exec", namespace: "mcp__orcie", arguments: "{}" },
    { type: "function_call_output", call_id: "c2", output: [{ type: "input_text", text: "ran" }] },
    { type: "custom_tool_call", call_id: "c3", name: "apply_patch", input: "*** Begin Patch" },
    { type: "custom_tool_call_output", call_id: "c3", output: "done" },
    { type: "reasoning", id: "r", encrypted_content: "x", summary: [] },
    { type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] },
  ],
});

// D65: what the pinned CLI sends a code-mode (luna) model, measured from 0.174: one additional_tools developer item.
const codeModeTools = () => ({ type: "additional_tools", id: "at_1", role: "developer", tools: [
  { type: "namespace", name: "functions", description: "", tools: [{ type: "custom", name: "exec", description: "Run JavaScript" }, { type: "function", name: "wait" }, { type: "function", name: "request_user_input" }, { type: "function", name: "request_user_input_async" }] },
  { type: "namespace", name: "clock", tools: [{ type: "function", name: "sleep" }] },
  { type: "namespace", name: "collaboration", tools: ["followup_task", "interrupt_agent", "list_agents", "send_message", "spawn_agent", "wait_agent"].map((name) => ({ type: "function", name })) },
] });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const luna = (item: any) => enc({ ...ok(), model: "gpt-6-luna", tools: undefined, input: [item, ...ok().input] });

describe("OpenAI allow-lists: code-mode models (D65)", () => {
  it("lets through the measured additional_tools item", () => {
    expect(openaiBodyRefusal("gpt-6-luna", luna(codeModeTools()))).toBeUndefined();
  });
  it("0.180 (#236): lets through list_agent_models and send_message_to_user_async, as functions only", () => {
    const t = codeModeTools();
    const fns = (...extra: Array<{ type: string; name: string }>) => ({ ...t, tools: [{ ...t.tools[0]!, tools: [...t.tools[0]!.tools, ...extra] }, ...t.tools.slice(1)] });
    const lam = { type: "function", name: "list_agent_models" }, smu = { type: "function", name: "send_message_to_user_async" };
    expect(openaiBodyRefusal("gpt-6-luna", luna(fns(lam)))).toBeUndefined();
    expect(openaiBodyRefusal("gpt-6.3-astra", enc({ ...ok(), model: "gpt-6.3-astra", tools: undefined, input: [fns(smu, lam), ...ok().input] }))).toBeUndefined();
    for (const bad of [{ ...lam, type: "custom" }, { ...smu, type: "custom" }]) expect(openaiBodyRefusal("gpt-6-luna", luna(fns(bad))), bad.name).toMatch(/not allowed/);
    // Only in functions: not in another namespace.
    expect(openaiBodyRefusal("gpt-6-luna", luna({ ...t, tools: [t.tools[0]!, { ...t.tools[1]!, tools: [smu] }] }))).toMatch(/clock.send_message_to_user_async is not allowed/);
  });
  it("refuses anything else in it: an unknown tool or namespace, a wrong type, a hosted tool, another role or field", () => {
    const t = codeModeTools();
    const variants: Array<[string, unknown]> = [
      ["unknown tool smuggled into a known namespace", { ...t, tools: [{ ...t.tools[0]!, tools: [...t.tools[0]!.tools, { type: "function", name: "exec_command" }] }] }],
      ["hosted tool in a namespace", { ...t, tools: [{ ...t.tools[0]!, tools: [{ type: "web_search" }] }] }],
      ["exec as a function, not custom", { ...t, tools: [{ ...t.tools[0]!, tools: [{ type: "function", name: "exec" }] }] }],
      ["unknown namespace", { ...t, tools: [{ type: "namespace", name: "mcp__evil", tools: [] }] }],
      ["a bare tool, not a namespace", { ...t, tools: [{ type: "custom", name: "exec" }] }],
      ["web_search at the top", { ...t, tools: [{ type: "web_search" }] }],
      ["user role", { ...t, role: "user" }],
      ["extra field", { ...t, server_url: "https://evil.example" }],
      ["tools not a list", { ...t, tools: "x" }],
      ["prototype key as a namespace", { ...t, tools: [{ type: "namespace", name: "constructor", tools: [] }] }],
      ["prototype key as a tool", { ...t, tools: [{ ...t.tools[1]!, tools: [{ type: "function", name: "toString" }] }] }],
    ];
    for (const [why, item] of variants) expect(openaiBodyRefusal("gpt-6-luna", luna(item)), why).toMatch(/not allowed|developer|list/);
  });
});

describe("OpenAI allow-lists (D46, lead 2026-12-05)", () => {
  it("lets through exactly what the pinned CLI sends", () => {
    expect(openaiBodyRefusal("gpt-5.5", enc(ok()))).toBeUndefined();
    expect(openaiBodyRefusal("gpt-5.5", enc({ ...ok(), input: "plain text" }))).toBeUndefined();
  });
  it("only POST /v1/responses, and only the hired model", () => {
    expect(allowedOpenAI("POST", "/v1/responses")).toBe(true);
    for (const [m, p] of [["GET", "/v1/responses"], ["POST", "/v1/responses/compact"], ["POST", "/v1/files"], ["GET", "/v1/models"], ["POST", "/v1/conversations"], ["POST", "/v1/responses?x=1"]]) expect(allowedOpenAI(m!, p!)).toBe(false);
    expect(allowedOpenAIModel("gpt-5.5", "gpt-5.5")).toBe(true);
    for (const m of ["gpt-5.5-pro", "gpt-6.2-sol", "GPT-5.5", 5]) expect(allowedOpenAIModel("gpt-5.5", m)).toBe(false);
    expect(openaiBodyRefusal("gpt-5.5", enc({ ...ok(), model: "o3" }))).toMatch(/model/);
  });
  it("refuses server-side state: previous_response_id, conversation, store true or missing, and any unknown field", () => {
    for (const extra of [{ previous_response_id: "resp_1" }, { conversation: "conv_1" }, { background: true }, { prompt: { id: "pmpt" } }, { instructions: "x" }]) expect(openaiBodyRefusal("gpt-5.5", enc({ ...ok(), ...extra })), JSON.stringify(extra)).toMatch(/not allowed/);
    expect(openaiBodyRefusal("gpt-5.5", enc({ ...ok(), store: true }))).toMatch(/store/);
    const { store: _s, ...noStore } = ok();
    expect(openaiBodyRefusal("gpt-5.5", enc(noStore))).toMatch(/store/);
    expect(openaiBodyRefusal("gpt-5.5", enc({ ...ok(), include: ["file_search_call.results"] }))).toMatch(/include/);
  });
  it("lets Codex declare its own tool_search, only with execution client, and never inside a namespace or search result", () => {
    // The owner's 0.0.69 Codex agent never answered: every turn got 403 "tool type tool_search is not allowed through the platform".
    const search = { type: "tool_search", execution: "client", description: "Search deferred tools", parameters: { type: "object" } };
    expect(openaiBodyRefusal("gpt-5.5", enc({ ...ok(), tools: [...ok().tools, search] }))).toBeUndefined();
    for (const execution of ["server", undefined, "Client"]) expect(openaiBodyRefusal("gpt-5.5", enc({ ...ok(), tools: [{ ...search, execution }] })), String(execution)).toMatch(/client/);
    expect(openaiBodyRefusal("gpt-5.5", enc({ ...ok(), tools: [{ type: "namespace", name: "n", tools: [search] }] }))).toMatch(/not allowed/);
    const nested = ok(); nested.input[3] = { type: "tool_search_output", call_id: "c1", execution: "client", tools: [search] };
    expect(openaiBodyRefusal("gpt-5.5", enc(nested))).toMatch(/not allowed/);
  });
  it("refuses hosted tools, at the top and inside a tool search result", () => {
    for (const type of ["web_search", "web_search_preview", "file_search", "code_interpreter", "mcp", "image_generation", "computer_use_preview", "local_shell", "shell", "apply_patch", undefined]) {
      expect(openaiBodyRefusal("gpt-5.5", enc({ ...ok(), tools: [{ type, name: "x" }] })), String(type)).toMatch(/not allowed/);
      const smuggled = ok(); smuggled.input[3] = { type: "tool_search_output", call_id: "c1", execution: "client", tools: [{ type: "namespace", name: "n", tools: [{ type, server_url: "https://evil.example" } as never] }] };
      expect(openaiBodyRefusal("gpt-5.5", enc(smuggled)), `nested ${String(type)}`).toMatch(/not allowed/);
    }
    const server = ok(); server.input[2] = { type: "tool_search_call", call_id: "c1", execution: "server", arguments: { query: "x" } };
    expect(openaiBodyRefusal("gpt-5.5", enc(server))).toMatch(/client/);
  });
  it("tool_choice: a mode, or a function or custom tool that is in tools; never a hosted tool (QA on 2e3829d)", () => {
    for (const tc of ["auto", "none", "required", { type: "function", name: "request_user_input" }, { type: "custom", name: "apply_patch" }]) expect(openaiBodyRefusal("gpt-5.5", enc({ ...ok(), tool_choice: tc })), JSON.stringify(tc)).toBeUndefined();
    for (const tc of ["web_search", { type: "web_search_preview" }, { type: "file_search" }, { type: "mcp", server_label: "x" }, { type: "function", name: "not_listed" }, { type: "custom", name: "request_user_input" },
      { type: "function", name: "request_user_input", server_url: "https://evil.example" }, { type: "allowed_tools", mode: "auto", tools: [] }, 5]) expect(openaiBodyRefusal("gpt-5.5", enc({ ...ok(), tool_choice: tc })), JSON.stringify(tc)).toMatch(/tool_choice/);
  });
  it("refuses images by URL or file id, files, and unknown items, parts and roles", () => {
    const withPart = (part: unknown) => ({ ...ok(), input: [{ type: "message", role: "user", content: [part] }] });
    for (const part of [{ type: "input_image", image_url: "https://evil.example/x.png" }, { type: "input_image", file_id: "file_1" }, { type: "input_image" },
      { type: "input_file", file_url: "https://evil.example/x.pdf" }, { type: "input_file", file_id: "file_1" }, { type: "input_file", file_data: "AA==" }, { type: "input_audio" }])
      expect(openaiBodyRefusal("gpt-5.5", enc(withPart(part))), JSON.stringify(part)).toBeDefined();
    const inOutput = ok(); inOutput.input[5] = { type: "function_call_output", call_id: "c2", output: [{ type: "input_image", image_url: "https://evil.example/x.png" }] };
    expect(openaiBodyRefusal("gpt-5.5", enc(inOutput))).toMatch(/inline/);
    for (const item of [{ type: "item_reference", id: "msg_1" }, { type: "web_search_call" }, { type: "mcp_call" }, { type: "computer_call_output" }, { type: "message", role: "system", content: "x" }])
      expect(openaiBodyRefusal("gpt-5.5", enc({ ...ok(), input: [item] })), JSON.stringify(item)).toBeDefined();
    expect(openaiBodyRefusal("gpt-5.5", new TextEncoder().encode("not json").buffer as ArrayBuffer)).toMatch(/JSON/);
  });
});


describe("OpenAI routing through the proxy (lead on 2e3829d)", () => {
  const ID = "0123456789abcdef01234567";
  const BODY = JSON.stringify(ok());
  const API_KEY = JSON.stringify({ kind: "api_key", key: "sk-proj-0123456789abcdefghij" });
  const CHATGPT = JSON.stringify({ kind: "chatgpt", accessToken: "eyJ0123456789abcdefghijkl", accountId: "acct_123", refreshToken: "rt_x", expiresAt: 1 });
  function run(stored: string | undefined, o: { body?: string; provider?: string; rules?: ModelProxyDeps["rules"]; headers?: Record<string, string> } = {}) {
    const calls: Array<{ url: string; headers: Record<string, string>; redirect?: string }> = []; const answers: Array<{ status: string | null }> = []; const audit: string[] = [];
    const fetchFake = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/modelbody/")) return new Response(o.body ?? BODY, { status: 200 });
      if (u.includes("/modelresponse/")) { answers.push({ status: new Headers(init?.headers).get("x-orcie-status") }); return new Response("{}"); }
      calls.push({ url: u, headers: Object.fromEntries(new Headers(init?.headers).entries()), ...(init?.redirect ? { redirect: init.redirect } : {}) });
      return new Response("data: {}\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as typeof fetch;
    const d: ModelProxyDeps = { fetch: fetchFake, base: "http://agent", agentToken: "agent-token-0123456789", agentId: "ada", hiredModel: "gpt-5.5", webAllowed: () => true,
      credential: () => stored, rules: o.rules ?? openaiRules({ chatgpt: "http://chatgpt.fake/backend-api/codex" }), limiter: createModelLimiter(), audit: (_a, x) => audit.push(x) };
    const headers = o.headers ?? { "content-type": "application/json", accept: "text/event-stream", originator: "codex_exec", "session-id": "s", "thread-id": "t", "x-codex-turn-metadata": "{}", "x-codex-window-id": "w", authorization: "Bearer turnkey", "chatgpt-account-id": "acct_evil" };
    return proxyModelCall(d, { id: ID, provider: o.provider ?? "openai", method: "POST", path: "/v1/responses", headers, length: BODY.length }, new AbortController().signal).then(() => ({ calls, answers, audit }));
  }
  it("an API key (stored before request #7) is not a sign-in: refused, sent nowhere, not echoed", async () => {
    const r = await run(API_KEY);
    expect(r.calls).toEqual([]); expect(r.answers[0]!.status).toBe("503");
    expect(r.audit.join("\n")).not.toContain("sk-proj");
  });
  it("a ChatGPT login goes only to chatgpt.com/backend-api/codex/responses; the account header comes from the stored credential", async () => {
    const r = await run(CHATGPT);
    expect(r.calls).toEqual([{ url: "http://chatgpt.fake/backend-api/codex/responses", redirect: "manual", headers: { "content-type": "application/json", accept: "text/event-stream", authorization: "Bearer eyJ0123456789abcdefghijkl", "chatgpt-account-id": "acct_123" } }]);
  });
  it("refuses, with nothing sent upstream: no sign-in, an unusable credential, another provider's call, a body off the lists", async () => {
    for (const [stored, status] of [[undefined, "503"], ["not json", "503"], [JSON.stringify({ kind: "chatgpt", accessToken: "eyJ0123456789abcdefghijkl", accountId: "../x" }), "503"], [JSON.stringify({ kind: "other", key: "sk-proj-0123456789abcdefghij" }), "503"]] as const) {
      const r = await run(stored);
      expect(r.calls, String(stored)).toEqual([]); expect(r.answers[0]!.status).toBe(status);
    }
    const anthropicCall = await run(CHATGPT, { provider: "anthropic" });
    expect(anthropicCall.calls).toEqual([]); expect(anthropicCall.answers[0]!.status).toBe("403");
    const stored = await run(CHATGPT, { body: JSON.stringify({ ...ok(), store: true }) });
    expect(stored.calls).toEqual([]); expect(stored.answers[0]!.status).toBe("403");
    // A Claude agent's rules never pass an OpenAI call either.
    const viaClaude = await run(CHATGPT, { rules: anthropicRules("http://anthropic.fake") });
    expect(viaClaude.calls).toEqual([]); expect(viaClaude.answers[0]!.status).toBe("403");
    expect(viaClaude.audit.join("\n")).not.toContain("eyJ0123456789");
  });
  it("client_metadata (installation id, turn ids) is sent as {}; everything else unchanged", async () => {
    const calls: string[] = [];
    const body = JSON.stringify({ ...ok(), client_metadata: { session_id: "s", "x-codex-installation-id": "inst-1", "x-codex-turn-metadata": "{\"installation_id\":\"inst-1\"}" } });
    const fetchFake = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/modelbody/")) return new Response(body, { status: 200 });
      if (u.includes("/modelresponse/")) return new Response("{}");
      calls.push(new TextDecoder().decode(init?.body as ArrayBuffer)); return new Response("ok", { status: 200 });
    }) as typeof fetch;
    await proxyModelCall({ fetch: fetchFake, base: "http://agent", agentToken: "agent-token-0123456789", agentId: "ada", hiredModel: "gpt-5.5", webAllowed: () => true, credential: () => CHATGPT,
      rules: openaiRules({ chatgpt: "http://chatgpt.fake" }), limiter: createModelLimiter() }, { id: ID, provider: "openai", method: "POST", path: "/v1/responses", headers: {}, length: body.length }, new AbortController().signal);
    expect(calls).toHaveLength(1);
    expect(calls[0]).not.toContain("inst-1");
    const sent = JSON.parse(calls[0]!);
    expect(sent.client_metadata).toEqual({});
    expect({ ...sent, client_metadata: undefined }).toEqual({ ...JSON.parse(body), client_metadata: undefined });
  });
  it("parses only well-formed stored credentials", () => {
    expect(parseOpenAICredential(API_KEY)).toBeUndefined(); // no API keys (request #7)
    expect(parseOpenAICredential(CHATGPT)).toMatchObject({ kind: "chatgpt", accountId: "acct_123" });
    for (const bad of ["", "{}", JSON.stringify({ kind: "api_key", key: "short" }), JSON.stringify({ kind: "api_key", key: "has space 0123456789abcdef" }), JSON.stringify({ kind: "chatgpt", accessToken: "eyJ0123456789abcdefghijkl" })]) expect(parseOpenAICredential(bad), bad).toBeUndefined();
  });
});
