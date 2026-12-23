// #562: an OpenAI-only server as a Local model: the request translation, the answer translation (JSON and SSE), the upstream the rules pick,
// and the stored endpoint's api (with the migration of an older local_endpoints table). Author: [automapal-orcie-be-4].
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { chatMessageToAnthropic, chatToAnthropicStream, openaiChatRules, toChatCompletions } from "../src/adapters/openai-chat-rules.js";
import { NO_LOCAL_KEY } from "../src/adapters/model-proxy.js";
import { openSqliteStore } from "../src/adapters/sqlite-store.js";

const enc = new TextEncoder();
const buf = (v: unknown) => { const u = enc.encode(JSON.stringify(v)); return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer; };
const parse = (b: ArrayBuffer) => JSON.parse(Buffer.from(b).toString("utf8"));
async function pipe(chunks: string[]): Promise<string> {
  const src = new ReadableStream<Uint8Array>({ start(c) { for (const s of chunks) c.enqueue(enc.encode(s)); c.close(); } });
  return new Response(src.pipeThrough(chatToAnthropicStream())).text();
}
const events = (sse: string) => sse.split("\n\n").filter(Boolean).map((e) => {
  const [ev, data] = e.split("\n"); return { event: ev!.slice(7), data: JSON.parse(data!.slice(6)) };
});
const sse = (...objs: unknown[]) => objs.map((o) => `data: ${typeof o === "string" ? o : JSON.stringify(o)}\n\n`);

describe("toChatCompletions (#562)", () => {
  it("system, text, tools, tool_choice, sampling, stop and stream", () => {
    const out = parse(toChatCompletions(buf({
      model: "meta/llama-3.1-8b-instruct", max_tokens: 100, temperature: 0.2, top_p: 0.9, stop_sequences: ["END"], stream: true,
      system: [{ type: "text", text: "be brief" }],
      tools: [{ name: "get_weather", description: "w", input_schema: { type: "object" } }, { type: "web_search_20250305", name: "web_search" }],
      tool_choice: { type: "any" },
      messages: [{ role: "user", content: "hi" }],
    })));
    expect(out).toEqual({
      model: "meta/llama-3.1-8b-instruct", max_tokens: 100, temperature: 0.2, top_p: 0.9, stop: ["END"], stream: true, stream_options: { include_usage: true },
      messages: [{ role: "system", content: "be brief" }, { role: "user", content: "hi" }],
      tools: [{ type: "function", function: { name: "get_weather", description: "w", parameters: { type: "object" } } }],
      tool_choice: "required",
    });
  });
  it("maps each tool_choice, and sends none when there are no client tools", () => {
    const tc = (choice: unknown, tools = [{ name: "t", input_schema: { type: "object" } }]) => parse(toChatCompletions(buf({ model: "m", tools, tool_choice: choice, messages: [] }))).tool_choice;
    expect(tc({ type: "auto" })).toBe("auto");
    expect(tc({ type: "none" })).toBe("none");
    expect(tc({ type: "tool", name: "t" })).toEqual({ type: "function", function: { name: "t" } });
    expect(tc({ type: "any" }, [])).toBeUndefined();
  });
  it("tool use and results: assistant tool_calls, then tool messages before the user's other content; thinking dropped; images as data URLs", () => {
    const out = parse(toChatCompletions(buf({ model: "m", messages: [
      { role: "user", content: "weather?" },
      { role: "assistant", content: [{ type: "thinking", thinking: "hmm", signature: "s" }, { type: "text", text: "checking" }, { type: "tool_use", id: "t1", name: "get_weather", input: { city: "Paris" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "sunny" }] }, { type: "tool_result", tool_use_id: "t2", content: "boom", is_error: true },
        { type: "text", text: "and this" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } }] },
    ] })));
    expect(out.messages).toEqual([
      { role: "user", content: "weather?" },
      { role: "assistant", content: "checking", tool_calls: [{ id: "t1", type: "function", function: { name: "get_weather", arguments: "{\"city\":\"Paris\"}" } }] },
      { role: "tool", tool_call_id: "t1", content: "sunny" },
      { role: "tool", tool_call_id: "t2", content: "Error: boom" },
      { role: "user", content: [{ type: "text", text: "and this" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }] },
    ]);
  });
  it("a body that is not JSON passes as it came", () => {
    const raw = enc.encode("nope").buffer as ArrayBuffer;
    expect(toChatCompletions(raw)).toBe(raw);
  });
});

describe("the answer, chat completions -> Anthropic (#562)", () => {
  it("a JSON answer with text and a tool call", () => {
    const m = chatMessageToAnthropic({ id: "chatcmpl-1", model: "m", usage: { prompt_tokens: 7, completion_tokens: 3 },
      choices: [{ finish_reason: "tool_calls", message: { content: "let me look", tool_calls: [{ id: "c1", type: "function", function: { name: "get_weather", arguments: "{\"city\":\"Paris\"}" } }] } }] });
    expect(m).toEqual({ id: "msg_chatcmpl-1", type: "message", role: "assistant", model: "m", stop_sequence: null, stop_reason: "tool_use",
      content: [{ type: "text", text: "let me look" }, { type: "tool_use", id: "c1", name: "get_weather", input: { city: "Paris" } }], usage: { input_tokens: 7, output_tokens: 3 } });
  });
  it("stop reasons: length is max_tokens, content_filter is refusal, a tool call with finish stop is tool_use; bad arguments are {}", () => {
    const one = (finish: string, tool = false) => chatMessageToAnthropic({ choices: [{ finish_reason: finish, message: { content: "x", ...(tool ? { tool_calls: [{ id: "c", function: { name: "t", arguments: "{oops" } }] } : {}) } }] });
    expect(one("stop").stop_reason).toBe("end_turn");
    expect(one("length").stop_reason).toBe("max_tokens");
    expect(one("content_filter").stop_reason).toBe("refusal");
    const t = one("stop", true);
    expect(t.stop_reason).toBe("tool_use");
    expect((t.content as { input?: unknown }[])[1]!.input).toEqual({});
  });
  it("the stream turns a JSON body into one Anthropic message, even split across chunks", async () => {
    const body = JSON.stringify({ id: "x", choices: [{ finish_reason: "stop", message: { content: "hi" } }] });
    const out = JSON.parse(await pipe([body.slice(0, 10), body.slice(10)]));
    expect(out).toMatchObject({ type: "message", content: [{ type: "text", text: "hi" }], stop_reason: "end_turn" });
  });
  it("an SSE stream becomes message_start, text and tool blocks, message_delta with usage, message_stop", async () => {
    const text = await pipe([...sse(
      { id: "c1", model: "m", choices: [{ delta: { role: "assistant", content: "Hel" } }] },
      { choices: [{ delta: { content: "lo" } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "get_weather", arguments: "{\"ci" } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "ty\":\"Paris\"}" } }] } }] },
      { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
      { choices: [], usage: { prompt_tokens: 9, completion_tokens: 4 } },
      "[DONE]",
    ).join("").replace(/\n\n/, "\r\n\r\n")]);
    const ev = events(text.replace(/\r/g, ""));
    expect(ev.map((e) => e.event)).toEqual(["message_start", "content_block_start", "content_block_delta", "content_block_delta", "content_block_stop",
      "content_block_start", "content_block_delta", "content_block_delta", "content_block_stop", "message_delta", "message_stop"]);
    expect(ev[0]!.data.message).toMatchObject({ id: "msg_c1", model: "m", role: "assistant", content: [] });
    expect(ev[1]!.data).toEqual({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
    expect(ev[3]!.data.delta).toEqual({ type: "text_delta", text: "lo" });
    expect(ev[5]!.data).toEqual({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "call_1", name: "get_weather", input: {} } });
    expect(ev.slice(6, 8).map((e) => e.data.delta.partial_json).join("")).toBe("{\"city\":\"Paris\"}");
    expect(ev[9]!.data).toEqual({ type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { input_tokens: 9, output_tokens: 4 } });
  });
  it("an error chunk is an error event and ends the stream; a stream cut off before [DONE] still ends as a message", async () => {
    const err = events(await pipe(sse({ choices: [{ delta: { content: "a" } }] }, { error: { message: "overloaded" } }, { choices: [{ delta: { content: "b" } }] })));
    expect(err.at(-1)).toEqual({ event: "error", data: { type: "error", error: { type: "api_error", message: "overloaded" } } });
    expect(err.some((e) => e.data.delta?.text === "b")).toBe(false);
    const cut = events(await pipe(["data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}"]));
    expect(cut.map((e) => e.event)).toEqual(["message_start", "content_block_start", "content_block_delta", "content_block_stop", "message_delta", "message_stop"]);
    expect(cut[4]!.data.delta.stop_reason).toBe("end_turn");
  });
});

describe("openaiChatRules (#562)", () => {
  const r = openaiChatRules("http://10.0.0.5:8000");
  it("keeps localRules' checks: POST /v1/messages only, the hired model only", () => {
    expect(r.allowed("POST", "/v1/messages")).toBe(true);
    expect(r.allowed("POST", "/v1/chat/completions")).toBe(false);
    expect(r.bodyRefusal("qwen", buf({ model: "other", max_tokens: 5, messages: [{ role: "user", content: "x" }] }), false, "/v1/messages")).toMatch(/not this agent's model/);
  });
  it("sends to /v1/chat/completions with the owner's key as the bearer (or none), never the client's headers", () => {
    const t = r.upstream("/v1/messages", { authorization: "Bearer agent-secret", "x-api-key": "agent", "anthropic-version": "2023-06-01" }, "k1");
    expect(t).toEqual({ url: "http://10.0.0.5:8000/v1/chat/completions", headers: { "content-type": "application/json", authorization: "Bearer k1" } });
    const none = r.upstream("/v1/messages", { authorization: "Bearer agent-secret" }, NO_LOCAL_KEY);
    expect(none).toEqual({ url: "http://10.0.0.5:8000/v1/chat/completions", headers: { "content-type": "application/json" } });
  });
  it("rewrites the body and transforms the answer", () => {
    expect(parse(r.rewrite!(buf({ model: "m", messages: [{ role: "user", content: "x" }] }), "/v1/messages", "k1"))).toEqual({ model: "m", messages: [{ role: "user", content: "x" }] });
    expect(r.transformResponse!("/v1/messages")).toBeInstanceOf(TransformStream);
  });
});

describe("the stored endpoint's api (#562)", () => {
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
  const clock = { now: () => new Date(Date.UTC(2026, 11, 23)) };
  const row = { baseUrl: "http://10.0.0.5:8000", hasKey: true, models: ["m"], toolsOk: { m: true }, lastCheck: "t" };
  it("stores api openai, defaults to anthropic", () => {
    const dir = mkdtempSync(join(tmpdir(), "orcie-562-")); dirs.push(dir);
    const store = openSqliteStore(dir, clock, "w");
    store.setLocalEndpoint("a1", { ...row, api: "openai" });
    store.setLocalEndpoint("a2", row);
    expect(store.localEndpoint("a1")?.api).toBe("openai");
    expect(store.localEndpoint("a2")?.api).toBe("anthropic");
  });
  it("an older local_endpoints table (no api column) gains it, and its rows read as anthropic", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orcie-562-")); dirs.push(dir);
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(join(dir, "orcie.db"));
    db.exec("CREATE TABLE local_endpoints (workspace_id TEXT NOT NULL, account_id TEXT NOT NULL, base_url TEXT NOT NULL, has_key INTEGER NOT NULL, models TEXT NOT NULL, tools_ok TEXT NOT NULL, last_check TEXT NOT NULL, PRIMARY KEY (workspace_id, account_id))");
    db.prepare("INSERT INTO local_endpoints VALUES (?,?,?,?,?,?,?)").run("w", "old", "http://10.0.0.5:8000", 0, "[\"m\"]", "{}", "t");
    db.close();
    const store = openSqliteStore(dir, clock, "w");
    expect(store.localEndpoint("old")).toMatchObject({ baseUrl: "http://10.0.0.5:8000", models: ["m"], api: "anthropic" });
    store.setLocalEndpoint("new", { ...row, api: "openai" });
    expect(store.localEndpoint("new")?.api).toBe("openai");
  });
});
