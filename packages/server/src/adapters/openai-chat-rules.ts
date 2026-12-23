// #562: a Local model on an OpenAI-only server (NVIDIA NIM, a plain vLLM or llama.cpp chat endpoint) as an agent's brain, with no
// bridge for the owner to run. The agent's CLI still speaks Anthropic's Messages API to the tunnel, and localRules' checks apply unchanged
// (POST /v1/messages only, the hired model only, the same body checks). After the checks the body is rewritten to a chat-completions
// request and sent to <address>/v1/chat/completions; the answer (a JSON message or an SSE stream) is turned back into Anthropic's shape.
// Error answers pass through as they came (the proxy only transforms a 2xx). Author: [automapal-orcie-be-4].
import { localRules, NO_LOCAL_KEY, type ModelRules } from "./model-proxy.js";

type J = Record<string, unknown>;
const isObj = (v: unknown): v is J => typeof v === "object" && v !== null && !Array.isArray(v);
const toBuffer = (s: string): ArrayBuffer => { const u = new TextEncoder().encode(s); return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer; };

/** The text of a content value (a string or blocks): text blocks and text documents; anything else is named, not sent. */
function textOf(v: unknown): string {
  if (typeof v === "string") return v;
  if (!Array.isArray(v)) return "";
  return v.map((b) => {
    if (!isObj(b)) return "";
    if (b["type"] === "text" && typeof b["text"] === "string") return b["text"];
    if (b["type"] === "document" && isObj(b["source"]) && b["source"]["type"] === "text" && typeof b["source"]["data"] === "string") return b["source"]["data"];
    if (b["type"] === "image") return "[image]";
    if (b["type"] === "document") return "[document]";
    if (b["type"] === "tool_reference" && typeof b["tool_name"] === "string") return `[tool ${b["tool_name"]}]`;
    return "";
  }).filter(Boolean).join("\n");
}

/** A user turn's blocks as chat content: a plain string unless it holds an image (base64, the only source the body checks pass). */
function userContent(blocks: J[]): string | J[] | undefined {
  const parts: J[] = [];
  for (const b of blocks) {
    if (b["type"] === "image" && isObj(b["source"]) && b["source"]["type"] === "base64") {
      parts.push({ type: "image_url", image_url: { url: `data:${String(b["source"]["media_type"])};base64,${String(b["source"]["data"])}` } });
    } else { const t = textOf([b]); if (t) parts.push({ type: "text", text: t }); }
  }
  if (parts.length === 0) return undefined;
  return parts.every((p) => p["type"] === "text") ? parts.map((p) => p["text"]).join("\n") : parts;
}

/** Anthropic Messages messages -> chat messages. Thinking blocks are dropped (a chat server can't take them back). */
function chatMessages(system: unknown, messages: unknown): J[] {
  const out: J[] = [];
  const sys = textOf(system);
  if (sys) out.push({ role: "system", content: sys });
  if (!Array.isArray(messages)) return out;
  for (const m of messages) {
    if (!isObj(m)) continue;
    const role = m["role"] === "assistant" ? "assistant" : "user";
    const c = m["content"];
    if (typeof c === "string") { out.push({ role, content: c }); continue; }
    if (!Array.isArray(c)) continue;
    const blocks = c.filter(isObj);
    if (role === "assistant") {
      const text = blocks.filter((b) => b["type"] === "text").map((b) => String(b["text"] ?? "")).join("");
      const calls = blocks.filter((b) => b["type"] === "tool_use").map((b) => ({ id: String(b["id"]), type: "function", function: { name: String(b["name"]), arguments: JSON.stringify(b["input"] ?? {}) } }));
      if (!text && calls.length === 0) continue;
      out.push({ role, content: text || null, ...(calls.length ? { tool_calls: calls } : {}) });
      continue;
    }
    // Tool results first: a chat server wants them right after the assistant's tool calls.
    for (const b of blocks) if (b["type"] === "tool_result") {
      const t = textOf(b["content"]);
      out.push({ role: "tool", tool_call_id: String(b["tool_use_id"]), content: b["is_error"] === true ? `Error: ${t}` : t });
    }
    const rest = userContent(blocks.filter((b) => b["type"] !== "tool_result"));
    if (rest !== undefined) out.push({ role, content: rest });
  }
  return out;
}

/** The checked Anthropic body as a chat-completions body. Not JSON: unchanged (the body checks refuse that before). */
export function toChatCompletions(raw: ArrayBuffer): ArrayBuffer {
  let a: unknown;
  try { a = JSON.parse(Buffer.from(raw).toString("utf8")); } catch { return raw; }
  if (!isObj(a)) return raw;
  // Client tools only: a server tool (Anthropic's web search) has no schema and nothing on a chat server to run it.
  const tools = (Array.isArray(a["tools"]) ? a["tools"] : []).filter((t): t is J => isObj(t) && isObj(t["input_schema"]))
    .map((t) => ({ type: "function", function: { name: String(t["name"]), ...(typeof t["description"] === "string" ? { description: t["description"] } : {}), parameters: t["input_schema"] } }));
  const tc = isObj(a["tool_choice"]) ? a["tool_choice"] : undefined;
  const choice = !tc || tools.length === 0 ? undefined : tc["type"] === "any" ? "required" : tc["type"] === "none" ? "none"
    : tc["type"] === "tool" && typeof tc["name"] === "string" ? { type: "function", function: { name: tc["name"] } } : "auto";
  const out: J = { model: a["model"], messages: chatMessages(a["system"], a["messages"]) };
  if (typeof a["max_tokens"] === "number") out["max_tokens"] = a["max_tokens"];
  for (const k of ["temperature", "top_p"]) if (typeof a[k] === "number") out[k] = a[k];
  if (Array.isArray(a["stop_sequences"]) && a["stop_sequences"].length > 0) out["stop"] = a["stop_sequences"];
  if (tools.length > 0) out["tools"] = tools;
  if (choice !== undefined) out["tool_choice"] = choice;
  if (a["stream"] === true) { out["stream"] = true; out["stream_options"] = { include_usage: true }; }
  return toBuffer(JSON.stringify(out));
}

const STOP: Record<string, string> = { stop: "end_turn", length: "max_tokens", tool_calls: "tool_use", function_call: "tool_use", content_filter: "refusal" };
const stopReason = (finish: unknown, usedTool: boolean) => (usedTool && (finish === "stop" || finish == null) ? "tool_use" : STOP[String(finish)] ?? "end_turn");
const msgId = (id: unknown) => `msg_${typeof id === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(id) ? id : crypto.randomUUID().replace(/-/g, "")}`;
const toolId = (id: unknown) => (typeof id === "string" && id.length > 0 && id.length <= 200 ? id : `toolu_${crypto.randomUUID().replace(/-/g, "")}`);
const usageOf = (u: unknown) => ({ input_tokens: isObj(u) && typeof u["prompt_tokens"] === "number" ? u["prompt_tokens"] : 0, output_tokens: isObj(u) && typeof u["completion_tokens"] === "number" ? u["completion_tokens"] : 0 });

/** One chat-completions JSON answer as an Anthropic message. */
export function chatMessageToAnthropic(o: J): J {
  const choice = Array.isArray(o["choices"]) && isObj(o["choices"][0]) ? o["choices"][0] : {};
  const m = isObj(choice["message"]) ? choice["message"] : {};
  const content: J[] = [];
  if (typeof m["content"] === "string" && m["content"]) content.push({ type: "text", text: m["content"] });
  for (const c of Array.isArray(m["tool_calls"]) ? m["tool_calls"].filter(isObj) : []) {
    const f = isObj(c["function"]) ? c["function"] : {};
    let input: unknown = {};
    try { input = typeof f["arguments"] === "string" && f["arguments"].trim() ? JSON.parse(f["arguments"]) : {}; } catch { input = {}; }
    content.push({ type: "tool_use", id: toolId(c["id"]), name: String(f["name"] ?? ""), input: isObj(input) ? input : {} });
  }
  return { id: msgId(o["id"]), type: "message", role: "assistant", model: o["model"], content, stop_reason: stopReason(choice["finish_reason"], content.some((b) => b["type"] === "tool_use")), stop_sequence: null, usage: usageOf(o["usage"]) };
}

/**
 * The answer's bytes, chat-completions -> Anthropic. A stream (SSE `data:` lines) becomes message_start, a content block per text run
 * and per tool call (input_json_delta for its arguments), message_delta with the stop reason and usage, and message_stop. A JSON answer
 * (the first byte is `{`) becomes one message. An answer that is neither is passed on as it came.
 */
export function chatToAnthropicStream(): TransformStream<Uint8Array, Uint8Array> {
  const dec = new TextDecoder(), enc = new TextEncoder();
  let mode: "unknown" | "json" | "sse" = "unknown", buf = "";
  let started = false, ended = false, index = -1, open: { kind: "text" } | { kind: "tool"; at: number } | undefined, usedTool = false;
  let finish: unknown, usage: unknown, id: unknown, model: unknown;
  const ev = (ctl: TransformStreamDefaultController<Uint8Array>, type: string, data: J) => ctl.enqueue(enc.encode(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`));
  const start = (ctl: TransformStreamDefaultController<Uint8Array>) => {
    if (started) return; started = true;
    ev(ctl, "message_start", { message: { id: msgId(id), type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } });
  };
  const close = (ctl: TransformStreamDefaultController<Uint8Array>) => { if (open) { ev(ctl, "content_block_stop", { index }); open = undefined; } };
  const end = (ctl: TransformStreamDefaultController<Uint8Array>) => {
    if (ended) return; ended = true; start(ctl); close(ctl);
    ev(ctl, "message_delta", { delta: { stop_reason: stopReason(finish, usedTool), stop_sequence: null }, usage: usageOf(usage) });
    ev(ctl, "message_stop", {});
  };
  const line = (ctl: TransformStreamDefaultController<Uint8Array>, l: string) => {
    if (ended || !l.startsWith("data:")) return;
    const d = l.slice(5).trim();
    if (d === "[DONE]") return end(ctl);
    let o: unknown; try { o = JSON.parse(d); } catch { return; }
    if (!isObj(o)) return;
    if (o["error"] !== undefined) {
      const e = o["error"], message = isObj(e) && typeof e["message"] === "string" ? e["message"] : "the local model's stream failed";
      ended = true; ev(ctl, "error", { error: { type: "api_error", message: message.slice(0, 500) } }); return;
    }
    id ??= o["id"]; model ??= o["model"];
    if (o["usage"] != null) usage = o["usage"];
    start(ctl);
    const choice = Array.isArray(o["choices"]) && isObj(o["choices"][0]) ? o["choices"][0] : undefined;
    if (!choice) return;
    const delta = isObj(choice["delta"]) ? choice["delta"] : {};
    if (typeof delta["content"] === "string" && delta["content"]) {
      if (open?.kind !== "text") { close(ctl); index++; open = { kind: "text" }; ev(ctl, "content_block_start", { index, content_block: { type: "text", text: "" } }); }
      ev(ctl, "content_block_delta", { index, delta: { type: "text_delta", text: delta["content"] } });
    }
    for (const c of Array.isArray(delta["tool_calls"]) ? delta["tool_calls"].filter(isObj) : []) {
      const f = isObj(c["function"]) ? c["function"] : {};
      const at = typeof c["index"] === "number" ? c["index"] : 0;
      if (open?.kind !== "tool" || open.at !== at) {
        close(ctl); index++; open = { kind: "tool", at }; usedTool = true;
        ev(ctl, "content_block_start", { index, content_block: { type: "tool_use", id: toolId(c["id"]), name: String(f["name"] ?? ""), input: {} } });
      }
      if (typeof f["arguments"] === "string" && f["arguments"]) ev(ctl, "content_block_delta", { index, delta: { type: "input_json_delta", partial_json: f["arguments"] } });
    }
    if (choice["finish_reason"] != null) finish = choice["finish_reason"];
  };
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, ctl) {
      buf += dec.decode(chunk, { stream: true });
      if (mode === "unknown") { const t = buf.trimStart(); if (!t) return; mode = t.startsWith("{") ? "json" : "sse"; }
      if (mode === "json") return;
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, nl).replace(/\r$/, ""); buf = buf.slice(nl + 1); line(ctl, l); }
    },
    flush(ctl) {
      buf += dec.decode();
      if (mode === "json") {
        let o: unknown; try { o = JSON.parse(buf); } catch { o = undefined; }
        ctl.enqueue(enc.encode(isObj(o) && Array.isArray(o["choices"]) ? JSON.stringify(chatMessageToAnthropic(o)) : buf));
        return;
      }
      if (buf) line(ctl, buf.replace(/\r$/, ""));
      // A stream cut off before [DONE] still ends as a message, so the CLI sees what came.
      if (mode === "sse" && !ended) end(ctl);
    },
  });
}

/**
 * #562: the rules for a Local model on an OpenAI-only server: localRules' checks (POST /v1/messages, the hired model only), then the call
 * goes to `${base}/v1/chat/completions` as a chat-completions request, with the owner's key (if any) as the bearer and nothing else
 * from the container's headers.
 */
export function openaiChatRules(base: string): ModelRules {
  const r = localRules(base);
  return {
    ...r,
    upstream: (path, client, credential) => {
      const t = r.upstream(path, client, credential);
      if ("refused" in t) return t;
      return { url: `${base}/v1/chat/completions`, headers: { "content-type": "application/json", ...(credential !== NO_LOCAL_KEY ? { authorization: `Bearer ${credential}` } : {}) } };
    },
    rewrite: (raw) => toChatCompletions(raw),
    transformResponse: () => chatToAnthropicStream(),
  };
}
