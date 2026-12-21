// [automapal-orcie-be-2] #562 spike: a local OpenAI-only server. /v1/chat/completions and /v1/responses, both scripted:
// call 1 of a conversation answers with one tool call (the first function tool the request offers), the next call answers "done".
// Every request is logged as one JSON line to $STUB_LOG: method, path, auth header present/value-prefix, tool names, stream flag.
// Usage: node openai-stub.mjs [port] [--no-responses] [--no-chat] [--require-key=KEY]
import http from "node:http";
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
const port = Number(args.find((a) => /^\d+$/.test(a)) ?? 0);
const off = { responses: args.includes("--no-responses"), chat: args.includes("--no-chat") };
const needKey = args.find((a) => a.startsWith("--require-key="))?.slice(14);
const dump = (b) => process.env.STUB_DUMP && appendFileSync(process.env.STUB_DUMP, JSON.stringify(b) + "\n");
const log = (o) => { const l = JSON.stringify({ t: Date.now(), ...o }); if (process.env.STUB_LOG) appendFileSync(process.env.STUB_LOG, l + "\n"); };
const sse = (res, evs) => { res.writeHead(200, { "content-type": "text/event-stream" }); for (const [e, d] of evs) res.write(d === "[DONE]" ? "data: [DONE]\n\n" : e ? `event: ${e}\ndata: ${JSON.stringify(d)}\n\n` : `data: ${JSON.stringify(d)}\n\n`); res.end(); };
const toolNames = (b) => (b.tools ?? []).map((t) => t.function?.name ?? t.name ?? t.type);
const hasToolResult = (b) => Array.isArray(b.input) ? b.input.some((x) => /_output$/.test(x?.type ?? "")) : JSON.stringify(b.messages ?? "").includes('"role":"tool"');
const hasExec = (b) => JSON.stringify(b.input ?? "").includes('"name":"exec"');
http.createServer((req, res) => {
  let raw = ""; req.on("data", (c) => (raw += c));
  req.on("end", () => {
    let b = {}; try { b = JSON.parse(raw || "{}"); } catch { /* not json */ } dump(b);
    const auth = req.headers.authorization;
    log({ m: req.method, url: req.url, auth: auth ? auth.slice(0, 14) : null, keyOk: needKey ? auth === `Bearer ${needKey}` : undefined, stream: b.stream, model: b.model, tools: toolNames(b), toolResult: hasToolResult(b) });
    if (needKey && auth !== `Bearer ${needKey}`) { res.writeHead(401, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: { message: "bad key" } })); }
    const fn = (b.tools ?? []).find((t) => t.type === "function");
    const name = fn?.function?.name ?? fn?.name;
    if (req.method === "POST" && req.url === "/v1/chat/completions" && !off.chat) {
      const base = { id: "c1", object: "chat.completion.chunk", created: 1, model: b.model };
      if (b.stream !== true) {
        const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
        const msg = name && !hasToolResult(b)
          ? { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name, arguments: JSON.stringify({ cmd: "echo hi", command: "echo hi" }) } }] }
          : { role: "assistant", content: "done" };
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ id: "c1", object: "chat.completion", created: 1, model: b.model, choices: [{ index: 0, message: msg, finish_reason: msg.tool_calls ? "tool_calls" : "stop" }], usage }));
      }
      if (name && !hasToolResult(b)) {
        const call = { index: 0, id: "call_1", type: "function", function: { name, arguments: JSON.stringify({ cmd: "echo hi", command: "echo hi" }) } };
        return sse(res, [[null, { ...base, choices: [{ index: 0, delta: { role: "assistant", tool_calls: [call] }, finish_reason: null }] }], [null, { ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }], [null, "[DONE]"]].map(([e, d]) => [e, d]));
      }
      return sse(res, [[null, { ...base, choices: [{ index: 0, delta: { role: "assistant", content: "done" }, finish_reason: null }] }], [null, { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }], [null, "[DONE]"]]);
    }
    if (req.method === "POST" && req.url === "/v1/responses" && !off.responses) {
      const rid = "resp_1"; const R = (status, output) => ({ id: rid, object: "response", created_at: 1, status, model: b.model, output, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } });
      if (!name && hasExec(b) && !hasToolResult(b)) {
        const item = { type: "custom_tool_call", id: "ctc_1", call_id: "call_1", name: "exec", input: "text(Object.keys(tools).join(\",\")); try { text(JSON.stringify(await tools.shell({command:[\"echo\",\"hi-from-tool\"]}))) } catch(e) { text(String(e)) }", status: "completed" };
        return sse(res, [["response.created", { type: "response.created", response: R("in_progress", []) }], ["response.output_item.done", { type: "response.output_item.done", output_index: 0, item }], ["response.completed", { type: "response.completed", response: R("completed", [item]) }]]);
      }
      if (name && !hasToolResult(b)) {
        const item = { type: "function_call", id: "fc_1", call_id: "call_1", name, arguments: JSON.stringify({ cmd: "echo hi", command: "echo hi" }), status: "completed" };
        return sse(res, [["response.created", { type: "response.created", response: R("in_progress", []) }], ["response.output_item.done", { type: "response.output_item.done", output_index: 0, item }], ["response.completed", { type: "response.completed", response: R("completed", [item]) }]]);
      }
      const msg = { type: "message", id: "m_1", role: "assistant", status: "completed", content: [{ type: "output_text", text: "done", annotations: [] }] };
      return sse(res, [["response.created", { type: "response.created", response: R("in_progress", []) }], ["response.output_item.done", { type: "response.output_item.done", output_index: 0, item: msg }], ["response.completed", { type: "response.completed", response: R("completed", [msg]) }]]);
    }
    res.writeHead(404, { "content-type": "application/json" }); res.end(JSON.stringify({ error: { message: `no route ${req.method} ${req.url}` } }));
  });
}).listen(port, "127.0.0.1", function () { console.log(`stub listening on ${this.address().port}`); });
