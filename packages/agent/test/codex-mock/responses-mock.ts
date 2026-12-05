// A mock of the OpenAI Responses API for running the Codex CLI offline (P1 entry tests): no account, no spend.
// Each POST to /v1/responses answers the next scripted step as an SSE stream: a function call or a final message. Every
// request body is kept, so a test can read the tool list Codex actually offers and the tool outputs it sends back.
// "$SESSION" in a step's arguments is replaced by the last "session ID <n>" Codex reported (for write_stdin).
import { createServer, type Server } from "node:http";

/**
 * `call`: a JSON function tool; an MCP tool is `{ name: "run", namespace: "mcp__orcie" }` after a `search` step.
 * `custom`: a freeform tool such as apply_patch, raw input. `search`: Codex's client-side tool_search, which loads deferred
 * tools (in 0.174 every MCP tool is deferred, so a model reaches one only through a search first).
 */
export type MockStep = { call: { name: string; namespace?: string; args: Record<string, unknown> } } | { custom: { name: string; input: string } }
  | { search: string } | { text: string };
export interface MockResponses {
  /** For Codex: -c model_providers.mock={name="mock",base_url="<url>",wire_api="responses",env_key="<any set env var>"}. */
  readonly url: string;
  /** Every request, in order: path and parsed JSON body (undefined when the body wasn't JSON). */
  readonly requests: Array<{ path: string; body: Record<string, unknown> | undefined; auth?: string | undefined; headers?: string[] }>;
  /** Any request that wasn't a model call (a catch-all for telemetry and other outbound calls). */
  readonly other: string[];
  stop(): Promise<void>;
}

export async function startResponsesMock(script: readonly MockStep[]): Promise<MockResponses> {
  const requests: MockResponses["requests"] = [], other: string[] = [];
  let n = 0;
  const server: Server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c: Buffer) => { raw += c.toString("utf8"); });
    req.on("end", () => {
      const path = req.url ?? "";
      if (!(req.method === "POST" && path.endsWith("/responses"))) { other.push(`${req.method} ${path}`); res.writeHead(404); res.end(); return; }
      let body: Record<string, unknown> | undefined;
      try { body = JSON.parse(raw) as Record<string, unknown>; } catch { body = undefined; }
      requests.push({ path, body, auth: req.headers.authorization, headers: Object.keys(req.headers).sort() });
      const step = script[Math.min(n++, script.length - 1)] ?? { text: "done" };
      const session = [...raw.matchAll(/session ID (\d+)/g)].pop()?.[1] ?? "0";
      const id = `resp_${n}`;
      const item = "search" in step
        ? { type: "tool_search_call", id: `ts_${n}`, call_id: `call_${n}`, execution: "client", status: "completed", arguments: { query: step.search } }
        : "call" in step
        ? { type: "function_call", id: `fc_${n}`, call_id: `call_${n}`, name: step.call.name, ...(step.call.namespace ? { namespace: step.call.namespace } : {}), arguments: JSON.stringify(step.call.args).replace('"$SESSION"', session) }
        : "custom" in step ? { type: "custom_tool_call", id: `ctc_${n}`, call_id: `call_${n}`, name: step.custom.name, input: step.custom.input }
        : { type: "message", id: `msg_${n}`, role: "assistant", content: [{ type: "output_text", text: step.text }] };
      const sse = (ev: Record<string, unknown>) => res.write(`event: ${String(ev["type"])}\ndata: ${JSON.stringify(ev)}\n\n`);
      res.writeHead(200, { "content-type": "text/event-stream" });
      sse({ type: "response.created", response: { id } });
      sse({ type: "response.output_item.done", item });
      sse({ type: "response.completed", response: { id, usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } });
      res.end();
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const a = server.address();
  const port = typeof a === "object" && a ? a.port : 0;
  return { url: `http://127.0.0.1:${port}/v1`, requests, other, stop: () => new Promise<void>((ok) => server.close(() => ok())) };
}

/** The tool names Codex offered the model in a request (what the model can call, read from the wire, not from our flags). */
export const offeredTools = (body: Record<string, unknown> | undefined): string[] =>
  ((body?.["tools"] as Array<{ name?: string; type?: string }> | undefined) ?? []).map((t) => t.name ?? t.type ?? "?");

/** The tool outputs (function_call_output and custom_tool_call_output) Codex sent back in a request: call id and text. */
export const toolOutputs = (body: Record<string, unknown> | undefined): Array<{ callId: string; output: string }> =>
  ((body?.["input"] as Array<Record<string, unknown>> | undefined) ?? []).filter((i) => i["type"] === "function_call_output" || i["type"] === "custom_tool_call_output")
    .map((i) => ({ callId: String(i["call_id"]), output: typeof i["output"] === "string" ? i["output"] : JSON.stringify(i["output"]) }));
