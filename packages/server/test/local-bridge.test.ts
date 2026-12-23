// #562 criterion 3: an OpenAI-only server (NIM-like) behind an owner-run bridge (a small /v1/messages stub standing in for LiteLLM) is registered
// as a #558 Local model; an agent hired on it answers and makes one tool call, and nothing leaves for another host. [automapal-orcie-be]
// Since #562 the server can also be registered directly (api "openai"): the proxy translates to chat completions. [automapal-orcie-be-4]
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLocalProvider } from "../src/adapters/local-provider.js";
import { createLocalFetch } from "../src/adapters/local-fetch.js";
import { probeLocal } from "../src/adapters/local-probe.js";
import { openFileCredentials } from "../src/adapters/file-credentials.js";
import { FakeRuntime } from "../src/adapters/fake-runtime.js";
import { accountCredentials } from "../src/domain/provider-accounts.js";
import type { ContainerSpec, LocalEndpointRow } from "../src/ports.js";

const dirs: string[] = []; const servers: http.Server[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); for (const s of servers.splice(0)) s.close(); });
const spec: ContainerSpec = { agentId: "alice", image: "orcie-agent:1", storageDir: "/srv/a", env: {}, cpus: 1, memoryMb: 512, servicePort: 7000 };
const enc = new TextEncoder();
const ID1 = "0123456789abcdef01234567"; const ID2 = "0123456789abcdef01234568";
const BRIDGE_KEY = "bridge-secret-key"; const NIM_KEY = "nim-secret-key";

async function listen(h: http.RequestListener) {
  const s = http.createServer(h); await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok)); servers.push(s);
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, close: () => new Promise<void>((ok) => s.close(() => ok())) };
}
const readBody = (req: http.IncomingMessage) => new Promise<string>((ok) => { let t = ""; req.on("data", (d) => (t += d)); req.on("end", () => ok(t)); });
const json = (res: http.ServerResponse, status: number, v: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };

/** An OpenAI-only server: /v1/models and /v1/chat/completions; anything else is a 404. A tool turn first, the answer once the tool result is in. */
async function nim() {
  const seen: { path: string; auth: string | undefined; body: any }[] = [];
  const s = await listen(async (req, res) => {
    const b = JSON.parse((await readBody(req)) || "{}"); seen.push({ path: req.url ?? "", auth: req.headers["authorization"], body: b });
    if (req.url === "/v1/models") return json(res, 200, { data: [{ id: "qwen" }] });
    if (req.url !== "/v1/chat/completions") return json(res, 404, {});
    const toolDone = (b.messages as { role: string }[]).some((m) => m.role === "tool");
    const message = toolDone || !b.tools ? { role: "assistant", content: toolDone ? "It is sunny in Paris." : "hi" }
      : { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "get_weather", arguments: JSON.stringify({ city: "Paris" }) } }] };
    json(res, 200, { choices: [{ message, finish_reason: message.content === null ? "tool_calls" : "stop" }], usage: { prompt_tokens: 9, completion_tokens: 4 } });
  });
  return { ...s, seen };
}

/** The bridge (what LiteLLM does): Anthropic /v1/messages in, OpenAI chat-completions out to its own upstream with its own key. */
async function bridge(upstream: string) {
  const seen: { path: string; auth: string | undefined }[] = [];
  const s = await listen(async (req, res) => {
    const raw = await readBody(req); seen.push({ path: req.url ?? "", auth: req.headers["authorization"] });
    if (req.url === "/v1/models") return json(res, 200, { data: [{ id: "qwen" }] });
    if (req.url !== "/v1/messages") return json(res, 404, {});
    const a = JSON.parse(raw);
    const messages = (a.messages as { role: string; content: any }[]).flatMap((m) => {
      if (typeof m.content === "string") return [{ role: m.role, content: m.content }];
      const results = m.content.filter((c: any) => c.type === "tool_result").map((c: any) => ({ role: "tool", tool_call_id: c.tool_use_id, content: String(c.content) }));
      const uses = m.content.filter((c: any) => c.type === "tool_use");
      const text = m.content.filter((c: any) => c.type === "text").map((c: any) => c.text).join("");
      return [...results, ...(m.role === "assistant" ? [{ role: "assistant", content: text || null, ...(uses.length ? { tool_calls: uses.map((u: any) => ({ id: u.id, type: "function", function: { name: u.name, arguments: JSON.stringify(u.input) } })) } : {}) }] : text ? [{ role: "user", content: text }] : [])];
    });
    const tools = (a.tools as any[] | undefined)?.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema } }));
    const r = await fetch(`${upstream}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${NIM_KEY}` }, body: JSON.stringify({ model: a.model, messages, ...(tools ? { tools } : {}) }) });
    const o = await r.json() as any; const m = o.choices[0].message;
    json(res, 200, { type: "message", role: "assistant", model: a.model, stop_reason: m.tool_calls ? "tool_use" : "end_turn",
      content: [...(m.content ? [{ type: "text", text: m.content }] : []), ...(m.tool_calls ?? []).map((c: any) => ({ type: "tool_use", id: c.id, name: c.function.name, input: JSON.parse(c.function.arguments) }))],
      usage: { input_tokens: o.usage.prompt_tokens, output_tokens: o.usage.completion_tokens } });
  });
  return { ...s, seen };
}

const TOOLS = [{ name: "get_weather", description: "weather", input_schema: { type: "object", properties: { city: { type: "string" } } } }];

/** The agent's container, as far as the server can see it: two model calls (the second carries the tool result), and what came back for each. */
async function boot(baseUrl: string, row: LocalEndpointRow) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-bridge-")); dirs.push(dir);
  const credentials = openFileCredentials(dir, "default");
  accountCredentials(credentials, "acct1").put("provider", "local", BRIDGE_KEY);
  const runtime = new FakeRuntime(); await runtime.ensure(spec);
  const bodies = new Map<string, string>(); const answers = new Map<string, string>(); const containerCalls: string[] = []; const waiters = new Map<string, () => void>();
  const answered = (id: string) => new Promise<void>((r) => { if (answers.has(id)) r(); else waiters.set(id, r); });
  const call = (id: string) => JSON.stringify({ type: "model_request", id, provider: "anthropic", method: "POST", path: "/v1/messages", headers: { "content-type": "application/json" }, length: bodies.get(id)!.length }) + "\n";
  const doFetch = (async (url: string, init?: RequestInit) => {
    containerCalls.push(url); const u = new URL(url);
    if (u.pathname === "/turn") return new Response(new ReadableStream({ async start(c) {
      bodies.set(ID1, JSON.stringify({ model: "qwen", max_tokens: 50, tools: TOOLS, messages: [{ role: "user", content: "What is the weather in Paris?" }] }));
      c.enqueue(enc.encode(JSON.stringify({ type: "session", id: "sess-1" }) + "\n")); c.enqueue(enc.encode(call(ID1))); await answered(ID1);
      const first = JSON.parse(answers.get(ID1)!); const use = first.content.find((x: any) => x.type === "tool_use");
      // The tool runs in the container (no network needed); its result goes back through the same proxied call.
      bodies.set(ID2, JSON.stringify({ model: "qwen", max_tokens: 50, tools: TOOLS, messages: [{ role: "user", content: "What is the weather in Paris?" }, { role: "assistant", content: first.content }, { role: "user", content: [{ type: "tool_result", tool_use_id: use.id, content: "sunny" }] }] }));
      c.enqueue(enc.encode(call(ID2))); await answered(ID2);
      c.enqueue(enc.encode(JSON.stringify({ type: "text", text: JSON.parse(answers.get(ID2)!).content[0].text }) + "\n")); c.close();
    } }));
    if (u.pathname.startsWith("/modelbody/")) return new Response(bodies.get(u.pathname.split("/")[2]!));
    if (u.pathname.startsWith("/modelresponse/")) { const id = u.pathname.split("/")[2]!; answers.set(id, await new Response(init?.body as BodyInit).text()); waiters.get(id)?.(); return new Response("{}"); }
    throw new Error(`unexpected container call ${url}`);
  }) as unknown as typeof fetch;
  const provider = createLocalProvider({ runtime, credentials, agentToken: (id) => (id === "alice" ? "agent-token-1234567890" : undefined), fetch: doFetch,
    accountOf: (id) => (id === "alice" ? "acct1" : undefined), endpointOf: (aid) => (aid === "acct1" ? { label: "Bridge", row: { ...row, baseUrl } } : undefined),
    resolve: async () => { throw new Error("no lookups: the address is an IP"); } });
  return { provider, containerCalls, answers };
}
const drain = async (t: AsyncIterable<unknown>) => { const out: unknown[] = []; for await (const e of t) out.push(e); return out; };

describe("an OpenAI-only server behind a bridge, as a Local model (#562 c3)", () => {
  it("the bridge registers, an agent hired on its model makes a tool call and answers, and nothing goes to any other host", async () => {
    const n = await nim(); const b = await bridge(n.url);
    // The server itself registers as api openai (#562); the bridge passes the same probe a vLLM would, as api anthropic.
    const lf = createLocalFetch(async () => { throw new Error("no lookups"); });
    expect(await probeLocal(lf, n.url)).toEqual({ ok: true, models: ["qwen"], toolsOk: { qwen: true }, api: "openai" });
    const probed = await probeLocal(lf, b.url, BRIDGE_KEY);
    expect(probed).toEqual({ ok: true, models: ["qwen"], toolsOk: { qwen: true }, api: "anthropic" });
    n.seen.length = 0; b.seen.length = 0;

    const spy = vi.spyOn(globalThis, "fetch");
    const { provider, containerCalls, answers } = await boot(b.url, { baseUrl: b.url, hasKey: true, models: ["qwen"], toolsOk: { qwen: true }, lastCheck: "" });
    const spyBefore = spy.mock.calls.length; // the bridge stub's own call to its upstream is the only global fetch there is
    const events = await drain(provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "hi", model: "qwen" }));

    // Answers, after one tool round trip.
    expect(events).toContainEqual({ type: "text", text: "It is sunny in Paris." });
    expect(JSON.parse(answers.get(ID1)!).content).toContainEqual({ type: "tool_use", id: "call_1", name: "get_weather", input: { city: "Paris" } });
    // The model was only ever called on the bridge, with the owner's bridge key; the bridge's own upstream got the bridge's key, not the owner's.
    expect(b.seen).toEqual([{ path: "/v1/messages", auth: `Bearer ${BRIDGE_KEY}` }, { path: "/v1/messages", auth: `Bearer ${BRIDGE_KEY}` }]);
    expect(n.seen.map((s) => [s.path, s.auth])).toEqual([["/v1/chat/completions", `Bearer ${NIM_KEY}`], ["/v1/chat/completions", `Bearer ${NIM_KEY}`]]);
    expect(n.seen[1]!.body.messages.some((m: { role: string }) => m.role === "tool")).toBe(true);
    // Egress: the container only spoke to its own service; no key reached it; the server made no fetch of its own (the pinned local one did).
    expect(containerCalls.every((u) => u.startsWith("http://") && !u.startsWith(b.url) && !u.startsWith(n.url))).toBe(true);
    expect(JSON.stringify([containerCalls, [...answers.values()]])).not.toMatch(new RegExp(`${BRIDGE_KEY}|${NIM_KEY}`));
    expect(spy.mock.calls.slice(spyBefore).every(([u]) => String(u).startsWith(n.url))).toBe(true);
  });

  it("registered directly (api openai), an agent on the server makes a tool call and answers; the calls are chat completions with the owner's key (#562) [automapal-orcie-be-4]", async () => {
    const n = await nim(); n.seen.length = 0;
    const spy = vi.spyOn(globalThis, "fetch");
    const { provider, containerCalls, answers } = await boot(n.url, { baseUrl: n.url, hasKey: true, models: ["qwen"], toolsOk: { qwen: true }, api: "openai", lastCheck: "" });
    const events = await drain(provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "hi", model: "qwen" }));
    expect(events).toContainEqual({ type: "text", text: "It is sunny in Paris." });
    const first = JSON.parse(answers.get(ID1)!);
    expect(first).toMatchObject({ type: "message", role: "assistant", stop_reason: "tool_use", usage: { input_tokens: 9, output_tokens: 4 } });
    expect(first.content).toContainEqual({ type: "tool_use", id: "call_1", name: "get_weather", input: { city: "Paris" } });
    // The owner's key (stored as BRIDGE_KEY here) is the bearer on the server itself; the tool result went back as a tool message.
    expect(n.seen.map((s) => [s.path, s.auth])).toEqual([["/v1/chat/completions", `Bearer ${BRIDGE_KEY}`], ["/v1/chat/completions", `Bearer ${BRIDGE_KEY}`]]);
    expect(n.seen[0]!.body.tools).toEqual([{ type: "function", function: { name: "get_weather", description: "weather", parameters: TOOLS[0]!.input_schema } }]);
    expect(n.seen[1]!.body.messages).toContainEqual({ role: "tool", tool_call_id: "call_1", content: "sunny" });
    expect(JSON.stringify([containerCalls, [...answers.values()]])).not.toContain(BRIDGE_KEY);
    expect(spy).not.toHaveBeenCalled();
  });

  it("when the bridge is down the turn fails as local_unreachable; the server behind it is not tried and no other provider is", async () => {
    const n = await nim(); const b = await bridge(n.url); await b.close(); n.seen.length = 0;
    const spy = vi.spyOn(globalThis, "fetch");
    const { provider } = await boot(b.url, { baseUrl: b.url, hasKey: true, models: ["qwen"], toolsOk: { qwen: true }, lastCheck: "" });
    const e = await drain(provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "hi", model: "qwen" })).catch((x: unknown) => x) as { code?: string };
    expect(e.code).toBe("local_unreachable");
    expect(n.seen).toEqual([]); expect(spy).not.toHaveBeenCalled();
  });
});
