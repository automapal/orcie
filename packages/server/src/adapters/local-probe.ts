// #558 local model provider: the probe run when an owner registers or rechecks an endpoint. Author: automapal-orcie-be.
// GET /v1/models, then a 1-token POST /v1/messages, then one tool-call round trip per model. Never throws: it returns a refusal.
// #562 [automapal-orcie-be-4]: a server with no /v1/messages but a working /v1/chat/completions (NIM) registers as api "openai"; its
// tool round trip runs over chat completions, and the proxy translates its calls (openai-chat-rules.ts).
import type { LocalFetchInit } from "./local-fetch.js";

export type LocalFetch = (url: string, init?: LocalFetchInit) => Promise<Response>;
export type ProbeResult = { ok: true; models: string[]; toolsOk: Record<string, boolean>; api: "anthropic" | "openai" } | { ok: false; code: "local_unreachable" | "local_not_anthropic_api" | "local_openai_only" | "local_bad_url" };

const MAX_MODELS = 20;
const TOOL = { name: "get_weather", description: "Weather for a city", input_schema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] } };

export function localHeaders(key?: string): Record<string, string> {
  return { "content-type": "application/json", "anthropic-version": "2023-06-01", ...(key ? { authorization: `Bearer ${key}`, "x-api-key": key } : {}) };
}

export async function probeLocal(f: LocalFetch, baseUrl: string, key?: string, timeoutMs = 60_000): Promise<ProbeResult> {
  const signal = AbortSignal.timeout(timeoutMs);
  const call: Call = async (path, body) => {
    try {
      const r = await f(`${baseUrl}${path}`, { method: body === undefined ? "GET" : "POST", headers: localHeaders(key), ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal });
      const t = await r.text().catch(() => "");
      let json: unknown; try { json = JSON.parse(t); } catch { json = undefined; }
      return { status: r.status, json };
    } catch (e) { return e instanceof Error && e.message === "local_bad_url" ? "bad_url" : "down"; }
  };
  const notApi = { ok: false, code: "local_not_anthropic_api" } as const;
  const fail = (r: "bad_url" | "down") => ({ ok: false, code: r === "bad_url" ? "local_bad_url" : "local_unreachable" }) as const;

  const list = await call("/v1/models");
  if (typeof list === "string") return fail(list);
  const data = (list.json as { data?: unknown } | undefined)?.data;
  if (list.status !== 200 || !Array.isArray(data)) return notApi;
  const models = data.flatMap((m) => (typeof (m as { id?: unknown })?.id === "string" ? [(m as { id: string }).id] : [])).slice(0, MAX_MODELS);
  if (models.length === 0) return notApi;

  const isMessage = (j: unknown) => typeof j === "object" && j !== null && (j as { type?: unknown }).type === "message" && Array.isArray((j as { content?: unknown }).content);
  const first = await call("/v1/messages", { model: models[0], max_tokens: 1, messages: [{ role: "user", content: "hi" }] });
  if (typeof first === "string") return fail(first);
  if (first.status !== 200 || !isMessage(first.json)) {
    // #562: /v1/messages fails; if /v1/chat/completions answers, it is an OpenAI-only server (NIM): say so, with the next step.
    const chat = await call("/v1/chat/completions", { model: models[0], max_tokens: 1, messages: [{ role: "user", content: "hi" }] });
    if (typeof chat === "string") return chat === "bad_url" ? fail(chat) : notApi; // a network error on the fallback only means it is not an OpenAI server either
    const choices = (chat.json as { choices?: unknown } | undefined)?.choices;
    if (chat.status !== 200 || !Array.isArray(choices)) return notApi;
    return probeChatTools(call, models);
  }

  const toolsOk: Record<string, boolean> = {};
  for (const model of models) {
    const r = await call("/v1/messages", { model, max_tokens: 128, tools: [TOOL], tool_choice: { type: "any" }, messages: [{ role: "user", content: "What is the weather in Paris? Use the tool." }] });
    if (typeof r === "string") return fail(r);
    const use = isMessage(r.json) ? (r.json as { content: { type?: unknown; name?: unknown }[] }).content.find((b) => b?.type === "tool_use") : undefined;
    if (!use || use.name !== TOOL.name) { toolsOk[model] = false; continue; }
    const id = (use as { id?: unknown }).id;
    const back = await call("/v1/messages", { model, max_tokens: 64, tools: [TOOL], messages: [
      { role: "user", content: "What is the weather in Paris? Use the tool." },
      { role: "assistant", content: [use] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "Sunny, 21C" }] }] });
    if (typeof back === "string") return fail(back);
    toolsOk[model] = back.status === 200 && isMessage(back.json);
  }
  return { ok: true, models, toolsOk, api: "anthropic" };
}

type Call = (path: string, body?: unknown) => Promise<{ status: number; json: unknown } | "bad_url" | "down">;
const CHAT_TOOL = { type: "function", function: { name: TOOL.name, description: TOOL.description, parameters: TOOL.input_schema } };

/** #562: the tool round trip for an OpenAI-only server, in chat-completions shape: a forced call to the tool, then its result back. */
async function probeChatTools(call: Call, models: string[]): Promise<ProbeResult> {
  const ask = { role: "user", content: "What is the weather in Paris? Use the tool." };
  const toolsOk: Record<string, boolean> = {};
  for (const model of models) {
    const r = await call("/v1/chat/completions", { model, max_tokens: 128, tools: [CHAT_TOOL], tool_choice: "required", messages: [ask] });
    if (typeof r === "string") return { ok: false, code: r === "bad_url" ? "local_bad_url" : "local_unreachable" };
    const msg = (r.json as { choices?: { message?: { tool_calls?: { id?: unknown; function?: { name?: unknown; arguments?: unknown } }[] } }[] } | undefined)?.choices?.[0]?.message;
    const use = r.status === 200 ? msg?.tool_calls?.[0] : undefined;
    if (!use || use.function?.name !== TOOL.name) { toolsOk[model] = false; continue; }
    const id = typeof use.id === "string" ? use.id : "call_0";
    const back = await call("/v1/chat/completions", { model, max_tokens: 64, tools: [CHAT_TOOL], messages: [ask,
      { role: "assistant", content: null, tool_calls: [{ id, type: "function", function: { name: TOOL.name, arguments: typeof use.function.arguments === "string" ? use.function.arguments : "{}" } }] },
      { role: "tool", tool_call_id: id, content: "Sunny, 21C" }] });
    if (typeof back === "string") return { ok: false, code: back === "bad_url" ? "local_bad_url" : "local_unreachable" };
    toolsOk[model] = back.status === 200 && Array.isArray((back.json as { choices?: unknown } | undefined)?.choices);
  }
  return { ok: true, models, toolsOk, api: "openai" };
}
