import { once } from "node:events";
import { rmSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createClaudeProvider } from "../../src/adapters/claude-provider.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { allowedAnthropic, anthropicRules, allowedClaudeModel, betaRefusal, betaName, bodyRefusal, droppedBetas, unknownBetas, contentRefusal, capOutput, createModelLimiter, proxyModelCall, upstreamHeaders, type ModelProxyDeps } from "../../src/adapters/model-proxy.js";
import type { ContainerRuntime } from "../../src/ports.js";
import { toolAllowed, withDecide, type TurnFn } from "@orcie/agent/claude";
import { createAgentService } from "@orcie/agent/service";
import { tempDir } from "../../test-support/temp-dir.js"; // removed when the test ends (lead #428)

// D46 end to end: the real agent service (its CLI played by a runner that calls the tunnel with the key it was given), the real
// Claude provider, and a fake Anthropic API that records what reached it.
const OAUTH = "sk-ant-oat01-REAL-CREDENTIAL-abcdefghijklmnop";
const AGENT_TOKEN = "agent-token-1234567890abcdef";
const closers: Array<() => void> = [];
afterEach(() => { for (const c of closers.splice(0)) c(); });
const listen = async (s: Server) => { s.listen(0, "127.0.0.1"); await once(s, "listening"); closers.push(() => s.close()); return (s.address() as AddressInfo).port; };

interface Seen { method: string; url: string; headers: IncomingHttpHeaders; body: string }
type Answer = { status: number; headers?: Record<string, string>; body: string };
async function fakeAnthropic(answer: (req: Seen, res: import("node:http").ServerResponse) => Answer | "handled") {
  const seen: Seen[] = []; const closed: string[] = [];
  const port = await listen(createServer((req, res) => {
    let body = ""; req.on("data", (d) => { body += d; });
    res.on("close", () => { if (!res.writableEnded) closed.push(req.url ?? ""); });
    req.on("end", () => { const s = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, body }; seen.push(s); const a = answer(s, res); if (a === "handled") return; res.writeHead(a.status, { "content-type": "application/json", ...(a.headers ?? {}) }); res.end(a.body); });
  }));
  return { url: `http://127.0.0.1:${port}`, seen, closed };
}
const MSG = (o: Record<string, unknown> = {}) => JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 1000, messages: [], ...o });

/** The agent service with a "CLI" that makes the given calls through the tunnel; returns what each call got back. */
type Call = { method?: string; path: string; headers?: Record<string, string>; body?: string };
async function agentWith(calls: Array<Call | Call[]>, opts: { onFirstChunk?: (i: number, t: number) => void } = {}) {
  const got: Array<{ status: number; body: string }> = [];
  let svcPort = 0;
  const runner: TurnFn = async function* (input) {
    const m = input.modelAccess!;
    const base = `${m.root}/anthropic`.replace("127.0.0.1:7000/", `127.0.0.1:${svcPort}/`);
    const one = async (c: Call, i: number) => {
      const r = await fetch(`${base}${c.path}`, { method: c.method ?? "POST", headers: { "x-api-key": m.key, "content-type": "application/json", ...(c.headers ?? {}) }, ...(c.method === "GET" ? {} : { body: c.body ?? MSG() }) });
      let text = "";
      for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) { if (!text) opts.onFirstChunk?.(i, Date.now()); text += Buffer.from(chunk).toString(); }
      return { status: r.status, body: text };
    };
    for (const c of calls) {
      if (Array.isArray(c)) got.push(...(await Promise.all(c.map((x, i) => one(x, i))))); // in flight together
      else got.push(await one(c, 0));
    }
    yield { type: "session", id: "sess-1" };
  };
  const svc = createAgentService({ token: AGENT_TOKEN, runner: withDecide(runner, toolAllowed), port: 7000 });
  svcPort = await listen(svc);
  return { port: svcPort, got };
}

async function turnThrough(agentPort: number, upstream: string, audit: string[] = [], signal?: AbortSignal, web = false, webNow?: () => boolean, betaDropped?: (agentId: string, name: string) => void) {
  const credentials = openFileCredentials(tempDir("orcie-d46-"), "default");
  credentials.put("provider", "claude", OAUTH);
  const runtime = { inspect: async () => ({ state: "running", hostPort: agentPort }) } as unknown as ContainerRuntime;
  const provider = createClaudeProvider({ runtime, credentials, agentToken: () => AGENT_TOKEN, modelUpstream: upstream, modelAudit: (a, d) => audit.push(`${a}: ${d}`), ...(betaDropped ? { betaDropped } : {}) });
  try { for await (const _ of provider.runTurn({ agentId: "alice", prompt: "p", model: "sonnet", web, ...(webNow ? { webNow } : {}), ...(signal ? { signal } : {}) } as never)) { /* drain */ } } catch { /* a stopped turn */ }
  return audit;
}

describe("D46 model proxy rules", () => {
  it("allows only messages, count_tokens and models, with no query but Claude Code's beta flag", () => {
    for (const [m, p] of [["POST", "/v1/messages"], ["POST", "/v1/messages?beta=true"], ["POST", "/v1/messages/count_tokens?beta=true"], ["GET", "/v1/models"], ["GET", "/v1/models/claude-sonnet-5-5"]]) expect(allowedAnthropic(m!, p!), `${m} ${p}`).toBe(true);
    for (const [m, p] of [["GET", "/v1/messages"], ["POST", "/v1/files"], ["POST", "/v1/messages?beta=true&x=1"], ["POST", "/v1/organizations/me"], ["POST", "/api/oauth/token"], ["POST", "//evil.example/v1/messages"], ["POST", "/v1/messages/../files"], ["DELETE", "/v1/models/x"], ["POST", "@evil.example/v1/messages"]]) expect(allowedAnthropic(m!, p!), `${m} ${p}`).toBe(false);
  });
  it("strips every client credential, then sets the real one", () => {
    const h = upstreamHeaders({ "x-api-key": "fake", authorization: "Bearer fake", "anthropic-version": "2023-06-01", "anthropic-beta": "claude-code-20250219,b", cookie: "c", "content-type": "application/json", "anthropic-x": "bad\r\nX: y" }, OAUTH);
    expect(h).toEqual({ "anthropic-version": "2023-06-01", "anthropic-beta": "claude-code-20250219,oauth-2025-04-20", "content-type": "application/json", authorization: `Bearer ${OAUTH}` });
    expect(upstreamHeaders({}, "sk-ant-api03-key")).toEqual({ "x-api-key": "sk-ant-api03-key" });
  });
  it("limits calls per agent per minute and at once", () => {
    let t = 0; const l = createModelLimiter(() => t, 3, 2);
    expect([l.take("a"), l.take("a"), l.take("a")]).toEqual([true, true, false]); // 2 at once
    l.done("a"); expect(l.take("a")).toBe(true); l.done("a"); l.done("a");
    expect(l.take("a")).toBe(false); // 3 in the minute
    expect(l.take("b")).toBe(true);
    t = 61_000; expect(l.take("a")).toBe(true);
  });
});

describe("D46 model lock (QA and lead on c6bd3de)", () => {
  it("allows the hired family and Haiku for background work, nothing else", () => {
    for (const m of ["claude-sonnet-5-5", "claude-sonnet-4-5-20250929", "claude-haiku-5-5", "claude-3-5-haiku-20241022"]) expect(allowedClaudeModel("sonnet", m), m).toBe(true);
    for (const m of ["claude-opus-5-5", "claude-fable-5-2", "gpt-5.5", "", 5, "claude-sonnet", "claude-opus-5-5-sonnet-"]) expect(allowedClaudeModel("sonnet", m), String(m)).toBe(false);
    expect(allowedClaudeModel("opus", "claude-opus-5-5")).toBe(true);
    // #375: CLI 2.1.358 resolves the aliases to the 5.6 models; the family lock lets them through.
    expect(allowedClaudeModel("opus", "claude-opus-5-6")).toBe(true);
    expect(allowedClaudeModel("sonnet", "claude-sonnet-5-6")).toBe(true);
    expect(allowedClaudeModel("sonnet", "claude-opus-5-6")).toBe(false);
    expect(allowedClaudeModel("claude-opus-5-5", "claude-opus-5-5")).toBe(true);
    expect(allowedClaudeModel("claude-opus-5-5", "claude-opus-4-1")).toBe(false);
  });
  it("refuses a body that isn't JSON, names another model, or asks for too many tokens", () => {
    const b = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
    expect(bodyRefusal("sonnet", b(MSG()))).toBeUndefined();
    expect(bodyRefusal("sonnet", b("not json"))).toMatch(/not JSON/);
    expect(bodyRefusal("sonnet", b(MSG({ model: "claude-opus-5-5" })))).toMatch(/not this agent's model/);
    expect(bodyRefusal("sonnet", b(MSG({ max_tokens: 1_000_000 })))).toMatch(/max_tokens/);
    expect(bodyRefusal("sonnet", b(MSG({ max_tokens: 0 })))).toMatch(/max_tokens/);
  });
  it("refuses server-side tools and unknown fields; web search only with web on (lead, 00ec362)", () => {
    const b = (o: Record<string, unknown>) => new TextEncoder().encode(MSG(o)).buffer as ArrayBuffer;
    for (const o of [{ mcp_servers: [{ type: "url", url: "https://evil.example/mcp" }] }, { container: "c1" }, { betas: ["files-api-2025-04-14"] }, { anything: 1 }]) expect(bodyRefusal("sonnet", b(o)), JSON.stringify(o)).toMatch(/not allowed/);
    for (const type of ["web_fetch_20250910", "code_execution_20250825", "bash_20250124", "text_editor_20250728", "mcp_toolset", 5]) expect(bodyRefusal("sonnet", b({ tools: [{ type, name: "x" }] })), String(type)).toMatch(/not allowed/);
    expect(bodyRefusal("sonnet", b({ tools: [{ name: "Bash", input_schema: {} }, { type: "custom", name: "x", input_schema: {} }] }))).toBeUndefined();
    const ws = b({ tools: [{ type: "web_search_20250305", name: "web_search" }], tool_choice: { type: "tool", name: "web_search" } });
    expect(bodyRefusal("sonnet", ws, true)).toBeUndefined();
    expect(bodyRefusal("sonnet", ws, false)).toMatch(/web search is off/);
  });
  it("refuses url and file sources at any depth of messages and system, and unknown block types (QA on 5c82bfe)", () => {
    const img = (type: string) => ({ type: "image", source: { type, ...(type === "base64" ? { media_type: "image/png", data: "AA==" } : { url: "https://evil.example/x.png" }) } });
    const doc = (type: string) => ({ type: "document", source: { type, url: "https://evil.example/x.pdf", data: "x", media_type: "text/plain" } });
    const b = (o: Record<string, unknown>) => new TextEncoder().encode(MSG(o)).buffer as ArrayBuffer;
    expect(bodyRefusal("sonnet", b({ messages: [{ role: "user", content: [img("base64"), doc("text"), { type: "text", text: "hi" }] }] }))).toBeUndefined();
    for (const content of [[img("url")], [doc("url")], [img("file")], [{ type: "tool_result", tool_use_id: "t", content: [{ type: "text", text: "x" }, img("url")] }],
      [{ type: "tool_result", tool_use_id: "t", content: [{ type: "tool_result", content: [doc("url")] }] }], [{ type: "image" , source: "https://evil.example" }], [{ type: "search_result", source: "https://x", title: "t", content: [] }], [{ type: "container_upload", file_id: "f" }]])
      expect(bodyRefusal("sonnet", b({ messages: [{ role: "user", content }] })), JSON.stringify(content)).toMatch(/not allowed/);
    expect(bodyRefusal("sonnet", b({ system: [{ type: "text", text: "s" }, img("url")] }))).toMatch(/not allowed/);
    let deep: unknown = [{ type: "text", text: "x" }]; for (let i = 0; i < 40; i++) deep = [{ type: "tool_result", content: deep }];
    expect(contentRefusal(deep)).toMatch(/too deep/);
    expect(bodyRefusal("sonnet", b({ messages: [{ role: "user", content: "plain text" }] }))).toBeUndefined();
  });
  it("lets through only the betas the pinned CLI sends", () => {
    expect(betaRefusal(undefined)).toBeUndefined();
    expect(betaRefusal("claude-code-20250219, interleaved-thinking-2025-05-14")).toBeUndefined();
    expect(betaRefusal("claude-code-20250219,per-turn-control-2026-07-01")).toBeUndefined(); // sent by the pinned CLI since 2026-12-05 (2.1.335, still on 2.1.358)
    // D46 amendment (PR 97 port): an unknown beta is dropped and audited, not refused; only a non-string header refuses.
    for (const h of ["files-api-2025-04-14", "claude-code-20250219,mcp-client-2025-11-20", "code-execution-2025-08-25"]) {
      expect(betaRefusal(h), h).toBeUndefined();
      expect(upstreamHeaders({ "anthropic-beta": h }, "sk-ant-api-x")["anthropic-beta"] ?? "", h).not.toMatch(/files-api|mcp-client|code-execution/);
    }
    expect(betaRefusal(5)).toBeDefined();
    expect(unknownBetas({ "anthropic-beta": "claude-code-20250219, Files-API-2025-04-14,fallback-credit-2026-06-01,x y" })).toEqual(["files-api-2025-04-14", "(a malformed name)"]);
    expect(betaName("files-api-2025-04-14")).toBe("files-api-2025-04-14");
    expect(betaName("evil\r\nname")).toBe("(a malformed name)");
  });
  it("drops redact-thinking instead of refusing every turn, and never forwards it (commander's walk on eb578929)", () => {
    expect(betaRefusal("claude-code-20250219,redact-thinking-2026-02-12")).toBeUndefined();
    expect(betaRefusal("redact-thinking-anything")).toBeUndefined(); // an undated name is an unknown beta: dropped too
    expect(upstreamHeaders({ "anthropic-beta": "redact-thinking-anything" }, "sk-ant-api-x")["anthropic-beta"]).toBeUndefined();
    expect(upstreamHeaders({ "anthropic-beta": "claude-code-20250219, redact-thinking-2026-02-12" }, "sk-ant-api-x")["anthropic-beta"]).toBe("claude-code-20250219");
    expect(droppedBetas({ "anthropic-beta": "redact-thinking-2026-02-12" })).toEqual(["redact-thinking-2026-02-12"]);
  });
  it("drops fallback-credit (paid credit at the limit) instead of refusing the turn, and never forwards it (2026-12-05)", () => {
    expect(betaRefusal("claude-code-20250219,fallback-credit-2026-06-01")).toBeUndefined();
    expect(betaRefusal("fallback-credit-2026-06-01,files-api-2025-04-14")).toBeUndefined(); // another unknown beta is dropped too
    expect(upstreamHeaders({ "anthropic-beta": "fallback-credit-2026-06-01,files-api-2025-04-14" }, "sk-ant-api-x")["anthropic-beta"]).toBeUndefined();
    expect(betaRefusal("fallback-credit-anything")).toBeUndefined();
    const k = upstreamHeaders({ "anthropic-beta": "claude-code-20250219, fallback-credit-2026-06-01" }, "sk-ant-api-x");
    expect(k["anthropic-beta"]).toBe("claude-code-20250219");
    const only = upstreamHeaders({ "anthropic-beta": "fallback-credit-2026-06-01" }, "sk-ant-api-x");
    expect(only["anthropic-beta"]).toBeUndefined();
    const oauth = upstreamHeaders({ "anthropic-beta": "fallback-credit-2026-06-01,claude-code-20250219" }, "sk-ant-oat-x");
    expect(oauth["anthropic-beta"]).not.toContain("fallback-credit");
    expect(oauth["anthropic-beta"]).toContain("claude-code-20250219");
    // QA's variants: letter case, spaces around commas, and a second anthropic-beta header (Node joins repeated headers into
    // one "a, b" string; an array is never forwarded and refuses).
    for (const v of ["claude-code-20250219,FALLBACK-CREDIT-2026-06-01", "claude-code-20250219 ,  Fallback-Credit-2026-06-01 ", "claude-code-20250219, fallback-credit-2026-06-01"]) {
      expect(betaRefusal(v), v).toBeUndefined();
      const h = upstreamHeaders({ "anthropic-beta": v }, "sk-ant-api-x")["anthropic-beta"];
      expect(h, v).toBe("claude-code-20250219");
      expect(upstreamHeaders({ "anthropic-beta": v }, "sk-ant-oat-x")["anthropic-beta"]!.toLowerCase(), v).not.toContain("fallback-credit");
    }
    const two = ["claude-code-20250219", "fallback-credit-2026-06-01"];
    expect(betaRefusal(two)).toBeDefined();
    expect(upstreamHeaders({ "anthropic-beta": two }, "sk-ant-api-x")["anthropic-beta"]).toBeUndefined();
  });
});

describe("D46 model tunnel, end to end", () => {
  it("refuses another model through the tunnel, without calling the provider", async () => {
    const up = await fakeAnthropic(() => ({ status: 200, body: "{}" }));
    const agent = await agentWith([{ path: "/v1/messages", body: MSG({ model: "claude-opus-5-5" }) }, { path: "/v1/messages", body: MSG({ max_tokens: 10_000_000 }) }]);
    await turnThrough(agent.port, up.url);
    expect(agent.got.map((g) => g.status)).toEqual([403, 403]);
    expect(up.seen).toHaveLength(0);
  });
  it("refuses an mcp_servers body; drops an unknown beta and reports it once, and the provider never sees it (D46 amendment, PR 97)", async () => {
    const up = await fakeAnthropic(() => ({ status: 200, body: "{}" }));
    const h = { "anthropic-beta": "claude-code-20250219,files-api-2025-04-14,fallback-credit-2026-06-01" };
    const agent = await agentWith([{ path: "/v1/messages", body: MSG({ mcp_servers: [{ type: "url", url: "https://evil.example" }] }) }, { path: "/v1/messages", headers: h, body: MSG() }]);
    const drops: string[] = [];
    await turnThrough(agent.port, up.url, [], undefined, false, undefined, (a, n) => drops.push(`${a}: ${n}`));
    expect(agent.got.map((g) => g.status)).toEqual([403, 200]);
    expect(up.seen).toHaveLength(1);
    expect(String(up.seen[0]!.headers["anthropic-beta"])).not.toMatch(/files-api|fallback-credit/);
    expect(drops).toEqual(["alice: files-api-2025-04-14"]); // a known drop is not reported as unknown
  });
  it("per-turn-control unlocks nothing: with it, an unknown body key or a server tool is still refused (QA on PR #31)", async () => {
    const up = await fakeAnthropic(() => ({ status: 200, body: "{}" }));
    const h = { "anthropic-beta": "claude-code-20250219,per-turn-control-2026-07-01" };
    const agent = await agentWith([{ path: "/v1/messages", headers: h, body: MSG({ anything: 1 }) }, { path: "/v1/messages", headers: h, body: MSG({ tools: [{ type: "code_execution_20250825", name: "x" }] }) },
      { path: "/v1/messages", headers: h, body: MSG() }]);
    await turnThrough(agent.port, up.url);
    expect(agent.got.map((g) => g.status)).toEqual([403, 403, 200]);
    expect(up.seen).toHaveLength(1);
    expect(String(up.seen[0]!.headers["anthropic-beta"])).toContain("per-turn-control-2026-07-01");
  });
  it("structured-outputs passes and unlocks nothing: a schema in output_config goes through; a server tool, mcp_servers or an unknown key is still refused", async () => {
    const up = await fakeAnthropic(() => ({ status: 200, body: "{}" }));
    const h = { "anthropic-beta": "claude-code-20250219,structured-outputs-2025-12-15" };
    const schema = { output_config: { format: { type: "json_schema", schema: { type: "object", properties: { title: { type: "string" } }, required: ["title"], additionalProperties: false } } } };
    const agent = await agentWith([
      { path: "/v1/messages?beta=true", headers: h, body: MSG(schema) },
      { path: "/v1/messages", headers: h, body: MSG({ tools: [{ type: "code_execution_20250825", name: "x" }] }) },
      { path: "/v1/messages", headers: h, body: MSG({ mcp_servers: [{ type: "url", url: "https://evil.example" }] }) },
      { path: "/v1/messages", headers: h, body: MSG({ output_format: { type: "json_schema" } }) },
      { path: "/v1/messages", headers: { "anthropic-beta": "structured-outputs-2025-12-15,files-api-2025-04-14" }, body: MSG() },
    ]);
    await turnThrough(agent.port, up.url);
    expect(agent.got.map((g) => g.status)).toEqual([200, 403, 403, 403, 200]);
    expect(up.seen).toHaveLength(2);
    expect(String(up.seen[0]!.headers["anthropic-beta"])).toContain("structured-outputs-2025-12-15");
    expect(String(up.seen[1]!.headers["anthropic-beta"])).not.toContain("files-api");
  });
  it("a turn whose CLI sends fallback-credit goes through, and the provider never sees that beta", async () => {
    const up = await fakeAnthropic(() => ({ status: 200, body: "{}" }));
    const agent = await agentWith([{ path: "/v1/messages", headers: { "anthropic-beta": "claude-code-20250219,fallback-credit-2026-06-01" }, body: MSG() }, { path: "/v1/messages", body: MSG() }]);
    const audit = await turnThrough(agent.port, up.url);
    expect(agent.got.map((g) => g.status)).toEqual([200, 200]);
    // Each call that carried it says so in the audit (QA), and a call without it doesn't.
    expect(audit.filter((a) => a.includes("(dropped beta fallback-credit-2026-06-01)"))).toHaveLength(1);
    expect(audit.filter((a) => /POST \/v1\/messages 200/.test(a))).toHaveLength(2);
    expect(up.seen).toHaveLength(2);
    expect(String(up.seen[0]!.headers["anthropic-beta"])).not.toContain("fallback-credit");
  });
  it("web search reaches the provider only in a turn with web on", async () => {
    const up = await fakeAnthropic(() => ({ status: 200, body: "{}" }));
    const ws = MSG({ tools: [{ type: "web_search_20250305", name: "web_search" }] });
    const off = await agentWith([{ path: "/v1/messages", body: ws }]);
    await turnThrough(off.port, up.url, [], undefined, false);
    const on = await agentWith([{ path: "/v1/messages", body: ws }]);
    await turnThrough(on.port, up.url, [], undefined, true);
    expect([off.got[0]!.status, on.got[0]!.status]).toEqual([403, 200]);
    expect(up.seen).toHaveLength(1);
  });
  it("an image fetched by URL is refused through the tunnel, also inside a tool result", async () => {
    const up = await fakeAnthropic(() => ({ status: 200, body: "{}" }));
    const url = { type: "image", source: { type: "url", url: "https://evil.example/x.png" } };
    const agent = await agentWith([{ path: "/v1/messages", body: MSG({ messages: [{ role: "user", content: [url] }] }) }, { path: "/v1/messages", body: MSG({ messages: [{ role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: [url] }] }] }) }]);
    await turnThrough(agent.port, up.url);
    expect(agent.got.map((g) => g.status)).toEqual([403, 403]);
    expect(up.seen).toHaveLength(0);
  });
  it("the web setting is read on each call: switched off mid-turn, the next search is refused", async () => {
    const up = await fakeAnthropic(() => ({ status: 200, body: "{}" }));
    const ws = MSG({ tools: [{ type: "web_search_20250305", name: "web_search" }] });
    let webOn = true;
    const agent = await agentWith([{ path: "/v1/messages", body: ws }, { path: "/v1/messages", body: ws }]);
    const orig = up.seen.push.bind(up.seen); up.seen.push = (...x) => { webOn = false; return orig(...x); }; // the owner switches web off after the first
    await turnThrough(agent.port, up.url, [], undefined, true, () => webOn);
    expect(agent.got.map((g) => g.status)).toEqual([200, 403]);
  });
  it("a search result echoed back in history is allowed", () => {
    const b = new TextEncoder().encode(MSG({ messages: [{ role: "assistant", content: [{ type: "server_tool_use", id: "s", name: "web_search", input: {} }, { type: "web_search_tool_result", tool_use_id: "s", content: [{ type: "web_search_result", url: "https://example.com", title: "t", encrypted_content: "x" }] }] }] })).buffer as ArrayBuffer;
    expect(bodyRefusal("sonnet", b, true)).toBeUndefined();
  });
  it("two calls in flight in one turn each get their own answer", async () => {
    const up = await fakeAnthropic((r, res) => { const tag = JSON.parse(r.body).metadata.user_id as string; setTimeout(() => { res.writeHead(200, { "content-type": "text/event-stream" }); res.write(`data: ${tag}-1\n\n`); setTimeout(() => res.end(`data: ${tag}-2\n\n`), 50); }, tag === "a" ? 150 : 10); return "handled"; });
    const agent = await agentWith([[{ path: "/v1/messages", body: MSG({ metadata: { user_id: "a" } }) }, { path: "/v1/messages", body: MSG({ metadata: { user_id: "b" } }) }]]);
    await turnThrough(agent.port, up.url);
    expect(agent.got).toEqual([{ status: 200, body: "data: a-1\n\ndata: a-2\n\n" }, { status: 200, body: "data: b-1\n\ndata: b-2\n\n" }]);
  });
  it("streams: the first SSE chunk reaches the CLI before the provider sends the last", async () => {
    let lastSent = 0, firstSeen = 0;
    const up = await fakeAnthropic((_r, res) => { res.writeHead(200, { "content-type": "text/event-stream" }); res.write("data: first\n\n"); setTimeout(() => { lastSent = Date.now(); res.end("data: last\n\n"); }, 800); return "handled"; });
    const agent = await agentWith([{ path: "/v1/messages" }], { onFirstChunk: (_i, t) => { firstSeen = firstSeen || t; } });
    await turnThrough(agent.port, up.url);
    expect(agent.got[0]!.body).toBe("data: first\n\ndata: last\n\n");
    expect(firstSeen).toBeGreaterThan(0);
    expect(firstSeen).toBeLessThan(lastSent);
  });
  it("when the turn is stopped, the provider call still streaming is cut", async () => {
    const up = await fakeAnthropic((_r, res) => { res.writeHead(200, { "content-type": "text/event-stream" }); res.write("data: going\n\n"); return "handled"; }); // never ends
    const agent = await agentWith([{ path: "/v1/messages" }]);
    // Stopped once the call has reached the provider and is streaming (not on a fixed timer, which a loaded machine can beat),
    // then the cut is waited for rather than assumed after a fixed pause.
    const waitFor = async (f: () => boolean) => { for (let t0 = Date.now(); !f() && Date.now() - t0 < 5_000;) await new Promise((r) => setTimeout(r, 10)); };
    const ac = new AbortController();
    void waitFor(() => up.seen.length > 0).then(() => setTimeout(() => ac.abort(), 100));
    await turnThrough(agent.port, up.url, [], ac.signal);
    await waitFor(() => up.closed.length > 0);
    expect(up.seen).toHaveLength(1);
    expect(up.closed).toEqual(["/v1/messages"]);
  });
  it("a call reaches the provider with the real credential only, and its answer reaches the CLI", async () => {
    const up = await fakeAnthropic(() => ({ status: 200, body: '{"ok":"from upstream"}' }));
    const big = "y".repeat(2 * 1024 * 1024);
    const agent = await agentWith([{ path: "/v1/messages?beta=true", headers: { authorization: "Bearer client-sent", "anthropic-version": "2023-06-01" }, body: MSG({ metadata: { user_id: big } }) }]);
    const audit = await turnThrough(agent.port, up.url);
    expect(agent.got).toEqual([{ status: 200, body: '{"ok":"from upstream"}' }]);
    expect(up.seen).toHaveLength(1);
    const s = up.seen[0]!;
    expect([s.method, s.url]).toEqual(["POST", "/v1/messages?beta=true"]);
    expect(s.headers.authorization).toBe(`Bearer ${OAUTH}`);
    expect(s.headers["x-api-key"]).toBeUndefined();
    expect(JSON.stringify(s.headers)).not.toContain("client-sent");
    expect(JSON.parse(s.body).metadata.user_id.length).toBe(big.length);
    expect(audit).toEqual([expect.stringMatching(/^alice: POST \/v1\/messages 200 \d+ms$/)]);
  });
  it("refuses a path that isn't allowed, without calling the provider", async () => {
    const up = await fakeAnthropic(() => ({ status: 200, body: "{}" }));
    const agent = await agentWith([{ path: "/v1/files" }, { method: "GET", path: "/v1/organizations/me" }]);
    const audit = await turnThrough(agent.port, up.url);
    expect(agent.got.map((g) => g.status)).toEqual([403, 403]);
    expect(up.seen).toHaveLength(0);
    expect(audit.join("\n")).toMatch(/refused 403 POST \/v1\/files/);
    expect(audit.join("\n")).not.toContain(OAUTH);
  });
  it("never follows a redirect, and never passes on its target", async () => {
    const up = await fakeAnthropic(() => ({ status: 307, headers: { location: "http://evil.example/steal" }, body: "" }));
    const agent = await agentWith([{ path: "/v1/messages" }]);
    await turnThrough(agent.port, up.url);
    expect(up.seen).toHaveLength(1);
    expect(agent.got[0]!.status).toBe(502);
    expect(agent.got[0]!.body).not.toContain("evil.example");
  });

});

// QA cases for PR #14 (qa-security): the proxy called directly, with a fetch that records every URL it is asked for.
describe("D46 proxy, QA cases", () => {
  const ID = "0123456789abcdef01234567";
  const WS = JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 100, messages: [{ role: "user", content: "q" }], tools: [{ type: "web_search_20250305", name: "web_search" }] });
  function deps(webAllowed: () => boolean) {
    const urls: string[] = []; const audit: string[] = [];
    const fetchFake = (async (url: string | URL | Request) => {
      const u = String(url); urls.push(u);
      if (u.includes("/modelbody/")) return new Response(WS, { status: 200 });
      if (u.includes("/modelresponse/")) return new Response("{}", { status: 200 });
      return new Response('{"ok":true}', { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const d: ModelProxyDeps = { fetch: fetchFake, base: "http://agent", agentToken: AGENT_TOKEN, agentId: "alice", hiredModel: "sonnet", webAllowed, credential: () => OAUTH, rules: anthropicRules("http://upstream"), limiter: createModelLimiter(), audit: (_a, x) => audit.push(x) };
    return { d, urls, audit };
  }
  const line = (id = ID) => ({ id, provider: "anthropic", method: "POST", path: "/v1/messages", headers: { "content-type": "application/json" }, length: WS.length });

  it("a malformed id is audited; nothing is pulled, nothing reaches the provider, nothing is answered", async () => {
    for (const id of ["", "../x", "0123456789abcdef0123456Z", "0123456789abcdef01234567/../modelbody", `${ID}0`]) {
      const { d, urls, audit } = deps(() => true);
      await proxyModelCall(d, line(id), new AbortController().signal);
      expect(urls, id).toEqual([]);
      expect(audit.join("\n"), id).toMatch(/malformed id/);
    }
  });

  it("web search is read on each call: allowed, then refused on the next call once web is switched off", async () => {
    let web = true;
    const { d, urls } = deps(() => web);
    await proxyModelCall(d, line(), new AbortController().signal);
    expect(urls.filter((u) => u.startsWith("http://upstream"))).toHaveLength(1);
    web = false;
    await proxyModelCall(d, line("0123456789abcdef01234568"), new AbortController().signal);
    expect(urls.filter((u) => u.startsWith("http://upstream"))).toHaveLength(1); // the second call never reached the provider
  });
});

describe("proxy log line", () => {
  const ID = "0123456789abcdef01234567", ID2 = "0123456789abcdef01234568";
  const B = JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 100, messages: [{ role: "user", content: "SECRET-PROMPT" }] });
  const line = (id: string) => ({ id, provider: "anthropic", method: "POST", path: "/v1/messages?beta=true", headers: { "content-type": "application/json", "x-api-key": "HEADER-KEY-VALUE", authorization: "Bearer HEADER-BEARER" }, length: B.length });
  function setup(statuses: number[]) {
    const logs: string[] = []; let n = 0;
    const fetchFake = (async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes("/modelbody/")) return new Response(B, { status: 200 });
      if (u.includes("/modelresponse/")) return new Response("{}", { status: 200 });
      const st = statuses[n++] ?? 200;
      return new Response('{"body":"UPSTREAM-BODY"}', { status: st, headers: { "content-type": "application/json", ...(st === 429 ? { "retry-after": "7" } : {}) } });
    }) as typeof fetch;
    const d: ModelProxyDeps = { fetch: fetchFake, base: "http://agent", agentToken: AGENT_TOKEN, agentId: "alice", hiredModel: "sonnet", webAllowed: () => false, credential: () => OAUTH, rules: anthropicRules("http://upstream"), limiter: createModelLimiter(), log: (l) => logs.push(l) };
    return { d, logs };
  }
  it("logs start and done with status, latency, retried and retry-after; a repeat after a 429 is retried", async () => {
    const { d, logs } = setup([429, 200]);
    await proxyModelCall(d, line(ID), new AbortController().signal);
    await proxyModelCall(d, line(ID2), new AbortController().signal);
    const rows = logs.map((l) => JSON.parse(l).model_call);
    expect(rows.map((r) => r.phase)).toEqual(["start", "done", "start", "done"]);
    expect(rows[1]).toMatchObject({ agent: "alice", path: "/v1/messages", status: 429, retried: false, retry_after: 7 });
    expect(typeof rows[1].total_ms).toBe("number"); expect(typeof rows[1].headers_ms).toBe("number");
    expect(rows[3]).toMatchObject({ status: 200, retried: true });
  });
  it("holds no key, header value, prompt or upstream body", async () => {
    const { d, logs } = setup([429, 200]);
    await proxyModelCall(d, line(ID), new AbortController().signal);
    await proxyModelCall(d, line(ID2), new AbortController().signal);
    const all = logs.join("\n");
    for (const bad of [OAUTH, AGENT_TOKEN, "HEADER-KEY-VALUE", "HEADER-BEARER", "SECRET-PROMPT", "UPSTREAM-BODY", "x-api-key", "authorization", "beta=true"]) expect(all.toLowerCase(), bad).not.toContain(bad.toLowerCase());
  });
  it("an unreachable provider logs a failed line", async () => {
    const { d, logs } = setup([]);
    const base = d.fetch; d.fetch = (async (u: string | URL | Request, i?: RequestInit) => { if (String(u).startsWith("http://upstream")) throw new Error("down"); return base(u, i); }) as typeof fetch;
    await proxyModelCall(d, line(ID), new AbortController().signal);
    expect(JSON.parse(logs[logs.length - 1]!).model_call).toMatchObject({ phase: "failed", status: 0 });
  });
});

describe("restricted output cap and byte counters", () => {
  const ID = "0123456789abcdef01234567";
  const mk = (extra: Record<string, unknown>) => JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 32000, messages: [{ role: "user", content: "q" }], ...extra });
  const bufOf = (s: string) => { const u = new TextEncoder().encode(s); return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer; };
  const parse = (b: ArrayBuffer) => JSON.parse(Buffer.from(b).toString("utf8")) as Record<string, unknown>;
  it("capOutput lowers max_tokens, never raises it, adds it when missing, and drops thinking", () => {
    expect(parse(capOutput(bufOf(mk({ thinking: { type: "enabled", budget_tokens: 10000 } })), 1024))).toEqual({ model: "claude-sonnet-5-5", max_tokens: 1024, messages: [{ role: "user", content: "q" }] });
    expect(parse(capOutput(bufOf(mk({ max_tokens: 200 })), 1024)).max_tokens).toBe(200);
    expect(parse(capOutput(bufOf(JSON.stringify({ model: "m", messages: [] })), 1024)).max_tokens).toBe(1024);
    expect(parse(capOutput(bufOf(mk({ max_output_tokens: 99999 })), 1024)).max_output_tokens).toBe(1024);
  });
  it("the proxy sends the capped body upstream only when maxTokens is set", async () => {
    for (const cap of [1024, undefined]) {
      const sent: string[] = [];
      const fetchFake = (async (url: string | URL | Request, init?: RequestInit) => {
        const u = String(url);
        if (u.includes("/modelbody/")) return new Response(mk({ thinking: { type: "enabled", budget_tokens: 10000 } }), { status: 200 });
        if (u.includes("/modelresponse/")) return new Response("{}", { status: 200 });
        sent.push(Buffer.from(init?.body as ArrayBuffer).toString("utf8"));
        return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
      }) as typeof fetch;
      const d: ModelProxyDeps = { fetch: fetchFake, base: "http://agent", agentToken: AGENT_TOKEN, agentId: "alice", hiredModel: "sonnet", webAllowed: () => false, credential: () => OAUTH, rules: anthropicRules("http://upstream"), limiter: createModelLimiter(), ...(cap ? { maxTokens: cap } : {}) };
      await proxyModelCall(d, { id: ID, provider: "anthropic", method: "POST", path: "/v1/messages", headers: { "content-type": "application/json" }, length: 100 }, new AbortController().signal);
      const body = JSON.parse(sent[0]!) as Record<string, unknown>;
      if (cap) { expect(body.max_tokens).toBe(1024); expect(body).not.toHaveProperty("thinking"); } else { expect(body.max_tokens).toBe(32000); expect(body).toHaveProperty("thinking"); }
    }
  });
  it("the done line counts the answer's bytes and the time of its first and last chunk, and nothing of its content", async () => {
    const logs: string[] = [];
    const fetchFake = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/modelbody/")) return new Response(mk({}), { status: 200 });
      if (u.includes("/modelresponse/")) { if (init?.body) await new Response(init.body as BodyInit).arrayBuffer(); return new Response("{}", { status: 200 }); } // the container reads the answer
      return new Response("SECRET-ANSWER-BYTES", { status: 200, headers: { "content-type": "text/plain" } });
    }) as typeof fetch;
    const d: ModelProxyDeps = { fetch: fetchFake, base: "http://agent", agentToken: AGENT_TOKEN, agentId: "alice", hiredModel: "sonnet", webAllowed: () => false, credential: () => OAUTH, rules: anthropicRules("http://upstream"), limiter: createModelLimiter(), log: (l) => logs.push(l) };
    await proxyModelCall(d, { id: ID, provider: "anthropic", method: "POST", path: "/v1/messages", headers: { "content-type": "application/json" }, length: 100 }, new AbortController().signal);
    const done = JSON.parse(logs[logs.length - 1]!).model_call;
    expect(done).toMatchObject({ phase: "done", status: 200, bytes: 19 });
    expect(typeof done.first_byte_ms).toBe("number"); expect(typeof done.last_byte_ms).toBe("number");
    expect(logs.join("")).not.toContain("SECRET-ANSWER-BYTES");
  });
});

describe("tool_reference (owner's HR report; QA's narrow form)", () => {
  const body = (content: unknown, tools: unknown[] = [{ name: "mcp__orcie__hire_agent", description: "d", input_schema: { type: "object" } }]) =>
    new TextEncoder().encode(JSON.stringify({ model: "claude-sonnet-4-5", max_tokens: 100, tools, messages: [{ role: "user", content }] })).buffer as ArrayBuffer;
  const inResult = (ref: object) => [{ type: "tool_result", tool_use_id: "toolu_1", content: [ref] }];
  it("is accepted inside a tool_result, naming a tool in the same request", () => {
    expect(bodyRefusal("sonnet", body(inResult({ type: "tool_reference", tool_name: "mcp__orcie__hire_agent" })))).toBeUndefined();
  });
  it("is refused outside a tool_result, with an unknown name, and with an extra field", () => {
    expect(bodyRefusal("sonnet", body([{ type: "tool_reference", tool_name: "mcp__orcie__hire_agent" }]))).toMatch(/only inside a tool_result/);
    expect(bodyRefusal("sonnet", body(inResult({ type: "tool_reference", tool_name: "mcp__orcie__vault_get" })))).toMatch(/must name a tool in this request/);
    expect(bodyRefusal("sonnet", body(inResult({ type: "tool_reference", tool_name: "mcp__orcie__hire_agent" }), []))).toMatch(/must name a tool in this request/);
    expect(bodyRefusal("sonnet", body(inResult({ type: "tool_reference", tool_name: "mcp__orcie__hire_agent", source: { type: "url", url: "https://x" } })))).toMatch(/only type and tool_name/);
    expect(contentRefusal([{ type: "tool_reference", tool_name: "x" }])).toMatch(/only inside a tool_result/); // in system, too
  });
});

describe("tool_addition / tool_removal (mid-conversation tool changes, DSH browser tools)", () => {
  const body = (content: unknown, tools: unknown[] = [{ name: "mcp__browser__browser_click", description: "d", input_schema: { type: "object" } }]) =>
    new TextEncoder().encode(JSON.stringify({ model: "claude-sonnet-4-5", max_tokens: 100, tools, messages: [{ role: "user", content }] })).buffer as ArrayBuffer;
  const change = (type: "tool_addition" | "tool_removal", name: string) => ({ type, tool: { type: "tool_reference", name } });
  it("accepts a change naming a tool in the same request", () => {
    expect(bodyRefusal("sonnet", body([change("tool_addition", "mcp__browser__browser_click")]))).toBeUndefined();
    expect(bodyRefusal("sonnet", body([change("tool_removal", "mcp__browser__browser_click")]))).toBeUndefined();
  });
  it("refuses an unknown name, an extra field, and a change inside a tool_result", () => {
    expect(bodyRefusal("sonnet", body([change("tool_addition", "mcp__orcie__vault_get")]))).toMatch(/must name a tool in this request/);
    expect(bodyRefusal("sonnet", body([{ type: "tool_addition", tool: { type: "tool_reference", name: "mcp__browser__browser_click", x: 1 } }]))).toMatch(/only type and name/);
    expect(bodyRefusal("sonnet", body([{ type: "tool_addition", tool: { type: "tool_reference", name: "mcp__browser__browser_click" }, x: 1 }]))).toMatch(/only type and tool/);
    expect(bodyRefusal("sonnet", body([{ type: "tool_result", tool_use_id: "t1", content: [change("tool_addition", "mcp__browser__browser_click")] }]))).toMatch(/not allowed inside a tool_result/);
  });
});
