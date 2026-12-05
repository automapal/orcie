import { describe, it, expect } from "vitest";
import { allowedOpenAI, allowedOpenAIModel, openaiBodyRefusal } from "../src/adapters/openai-rules.js";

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
  it("refuses hosted tools, at the top and inside a tool search result", () => {
    for (const type of ["web_search", "web_search_preview", "file_search", "code_interpreter", "mcp", "image_generation", "computer_use_preview", "local_shell", "shell", "apply_patch", undefined]) {
      expect(openaiBodyRefusal("gpt-5.5", enc({ ...ok(), tools: [{ type, name: "x" }] })), String(type)).toMatch(/not allowed/);
      const smuggled = ok(); smuggled.input[3] = { type: "tool_search_output", call_id: "c1", execution: "client", tools: [{ type: "namespace", name: "n", tools: [{ type, server_url: "https://evil.example" } as never] }] };
      expect(openaiBodyRefusal("gpt-5.5", enc(smuggled)), `nested ${String(type)}`).toMatch(/not allowed/);
    }
    const server = ok(); server.input[2] = { type: "tool_search_call", call_id: "c1", execution: "server", arguments: { query: "x" } };
    expect(openaiBodyRefusal("gpt-5.5", enc(server))).toMatch(/client/);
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
