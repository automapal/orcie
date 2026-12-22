// #558 local model provider: the probe run when an owner registers or rechecks an endpoint. Author: automapal-orcie-be.
// GET /v1/models, then a 1-token POST /v1/messages, then one tool-call round trip per model. Never throws: it returns a refusal.
import type { LocalFetchInit } from "./local-fetch.js";

export type LocalFetch = (url: string, init?: LocalFetchInit) => Promise<Response>;
export type ProbeResult = { ok: true; models: string[]; toolsOk: Record<string, boolean> } | { ok: false; code: "local_unreachable" | "local_not_anthropic_api" | "local_openai_only" | "local_bad_url" };

const MAX_MODELS = 20;
const TOOL = { name: "get_weather", description: "Weather for a city", input_schema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] } };

export function localHeaders(key?: string): Record<string, string> {
  return { "content-type": "application/json", "anthropic-version": "2023-06-01", ...(key ? { authorization: `Bearer ${key}`, "x-api-key": key } : {}) };
}

export async function probeLocal(f: LocalFetch, baseUrl: string, key?: string, timeoutMs = 60_000): Promise<ProbeResult> {
  const signal = AbortSignal.timeout(timeoutMs);
  const call = async (path: string, body?: unknown): Promise<{ status: number; json: unknown } | "bad_url" | "down"> => {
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
    return chat.status === 200 && Array.isArray(choices) ? ({ ok: false, code: "local_openai_only" } as const) : notApi;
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
  return { ok: true, models, toolsOk };
}
