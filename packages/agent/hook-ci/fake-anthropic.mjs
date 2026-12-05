// Fake Anthropic Messages API for the D39 hook test (CI only). No real model and no real key: the CLI is pointed here with
// ANTHROPIC_BASE_URL and a dummy key. The prompt carries the script: a line "SCRIPT: [...]" with one step per model reply,
// each {"tool": name, "input": {...}} or {"text": "..."}. Step n is answered after n tool results; past the end it says "done".
// Every request is appended to $FAKE_LOG (one JSON line: path, step, tool results seen) so a test can check what happened.
import { createServer } from "node:http";
import { appendFileSync } from "node:fs";

const port = Number(process.env.FAKE_PORT ?? 8099);
const log = process.env.FAKE_LOG;
/** Block and source types at every depth of messages and system (D46 allow-lists). */
function blockShape(body) {
  const blocks = new Set(), sources = new Set();
  const walk = (v) => {
    if (Array.isArray(v)) { for (const x of v) walk(x); return; }
    if (!v || typeof v !== "object") return;
    if (typeof v.type === "string") blocks.add(v.type);
    if (v.source && typeof v.source === "object" && typeof v.source.type === "string") sources.add(v.source.type);
    if (v.content !== undefined) walk(v.content);
  };
  for (const m of body.messages ?? []) walk(m.content);
  walk(body.system);
  return { blockTypes: [...blocks].sort(), sourceTypes: [...sources].sort() };
}
let n = 0;

const textOf = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => (b.type === "text" ? b.text : b.type === "tool_result" ? textOf(b.content) : "")).join("\n") : "");

function plan(body) {
  const msgs = Array.isArray(body.messages) ? body.messages : [];
  const all = msgs.map((m) => textOf(m.content)).join("\n");
  const m = /SCRIPT: (\[.*\])/.exec(all);
  let steps = [];
  try { steps = m ? JSON.parse(m[1]) : []; } catch { steps = []; }
  const results = [];
  for (const msg of msgs) if (Array.isArray(msg.content)) for (const b of msg.content) if (b.type === "tool_result") results.push({ error: b.is_error === true, text: textOf(b.content).slice(0, 2000) });
  return { scripted: m !== null, step: results.length, steps, results };
}

function reply(body, p) {
  const s = p.scripted ? p.steps[p.step] : undefined;
  if (s && s.tool) return { content: [{ type: "tool_use", id: `toolu_${++n}`, name: s.tool, input: s.input ?? {} }], stop: "tool_use" };
  return { content: [{ type: "text", text: s?.text ?? (p.scripted ? "done" : "ok") }], stop: "end_turn" };
}

function sse(res, model, r) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  ev("message_start", { message: { id: `msg_${++n}`, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
  r.content.forEach((b, i) => {
    if (b.type === "text") {
      ev("content_block_start", { index: i, content_block: { type: "text", text: "" } });
      ev("content_block_delta", { index: i, delta: { type: "text_delta", text: b.text } });
    } else {
      ev("content_block_start", { index: i, content_block: { type: "tool_use", id: b.id, name: b.name, input: {} } });
      ev("content_block_delta", { index: i, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) } });
    }
    ev("content_block_stop", { index: i });
  });
  ev("message_delta", { delta: { stop_reason: r.stop, stop_sequence: null }, usage: { output_tokens: 5 } });
  ev("message_stop", {});
  res.end();
}

createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => { raw += d; });
  req.on("end", () => {
    const path = (req.url ?? "").split("?")[0];
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch { /* not json */ }
    if (req.method === "POST" && path === "/v1/messages/count_tokens") {
      if (log) appendFileSync(log, JSON.stringify({ path, auth: { beta: req.headers["anthropic-beta"] ?? null }, shape: { keys: Object.keys(body).sort(), toolTypes: [...new Set((body.tools ?? []).map((t) => t.type ?? "(none)"))].sort() } }) + "\n"); res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ input_tokens: 10 })); }
    if (req.method === "POST" && path === "/v1/messages") {
      const p = plan(body);
      // Which credential the CLI sent (D46): the scheme only for Authorization, and x-api-key (a test placeholder) as is.
      const auth = { authorization: req.headers.authorization?.split(" ")[0] ?? null, xApiKey: req.headers["x-api-key"] ?? null, beta: req.headers["anthropic-beta"] ?? null };
      // The shape of what the CLI sends (D46 allow-lists): top-level keys, tool types, betas.
      const shape = { keys: Object.keys(body).sort(), toolTypes: [...new Set((body.tools ?? []).map((t) => t.type ?? "(none)"))].sort(), ...blockShape(body) };
      if (log) appendFileSync(log, JSON.stringify({ path, scripted: p.scripted, step: p.step, results: p.results, auth, shape, tools: (body.tools ?? []).map((t) => t.name).slice(0, 80), toolFields: [...new Set((body.tools ?? []).flatMap((t) => (t && typeof t === "object" ? Object.keys(t) : [])))].sort() }) + "\n");
      const r = reply(body, p);
      const model = typeof body.model === "string" ? body.model : "fake";
      if (body.stream) return sse(res, model, r);
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ id: `msg_${++n}`, type: "message", role: "assistant", model, content: r.content, stop_reason: r.stop, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } }));
    }
    if (log) appendFileSync(log, JSON.stringify({ path, method: req.method, other: true }) + "\n");
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ type: "error", error: { type: "not_found_error", message: "not here" } }));
  });
// Listens on all interfaces of its own container: the agent container reaches it by its alias on the private test
// network. Bound to 127.0.0.1 it was unreachable from there, so every CLI turn timed out (first CI run, 13a0b34).
}).listen(port, "0.0.0.0", () => process.stdout.write(`fake anthropic on ${port}\n`));
