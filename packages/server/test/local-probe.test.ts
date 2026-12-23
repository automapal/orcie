// #558 slice 1: the probe, the pinned fetch and the local rules, against a stub upstream. Author: automapal-orcie-be.
import { afterEach, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createLocalFetch } from "../src/adapters/local-fetch.js";
import { probeLocal } from "../src/adapters/local-probe.js";
import { localRules, NO_LOCAL_KEY } from "../src/adapters/model-proxy.js";

const servers: http.Server[] = [];
afterEach(() => { for (const s of servers.splice(0)) s.close(); });
type Handler = (path: string, method: string, body: any, headers: http.IncomingHttpHeaders) => { status: number; json?: unknown; location?: string };
async function stub(h: Handler): Promise<{ url: string; seen: { path: string; headers: http.IncomingHttpHeaders }[] }> {
  const seen: { path: string; headers: http.IncomingHttpHeaders }[] = [];
  const s = http.createServer((req, res) => {
    let t = ""; req.on("data", (d) => (t += d)); req.on("end", () => {
      seen.push({ path: req.url ?? "", headers: req.headers });
      let b: unknown; try { b = JSON.parse(t); } catch { b = undefined; }
      const r = h(req.url ?? "", req.method ?? "", b, req.headers);
      res.writeHead(r.status, { "content-type": "application/json", ...(r.location ? { location: r.location } : {}) }); res.end(JSON.stringify(r.json ?? {}));
    });
  });
  await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok)); servers.push(s);
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, seen };
}
const msg = (content: unknown[]) => ({ type: "message", role: "assistant", content });
const good: Handler = (path, _m, body) => {
  if (path === "/v1/models") return { status: 200, json: { data: [{ id: "qwen" }, { id: "plain" }] } };
  const last = body.messages[body.messages.length - 1];
  if (Array.isArray(last.content)) return { status: 200, json: msg([{ type: "text", text: "sunny" }]) };
  if (body.tools && body.model === "qwen") return { status: 200, json: msg([{ type: "tool_use", id: "t1", name: "get_weather", input: { city: "Paris" } }]) };
  return { status: 200, json: msg([{ type: "text", text: "hi" }]) };
};
const noDns = async (h: string) => { throw new Error(`unexpected lookup ${h}`); };

describe("probeLocal (#558)", () => {
  it("lists models and marks which ones did the tool-call round trip", async () => {
    const s = await stub(good);
    expect(await probeLocal(createLocalFetch(noDns), s.url, "k1")).toEqual({ ok: true, models: ["qwen", "plain"], toolsOk: { qwen: true, plain: false }, api: "anthropic" });
    expect(s.seen[0]!.headers["authorization"]).toBe("Bearer k1");
  });
  it("sends no credential header when there is no key", async () => {
    const s = await stub(good);
    await probeLocal(createLocalFetch(noDns), s.url);
    expect(s.seen.every((x) => x.headers["authorization"] === undefined && x.headers["x-api-key"] === undefined)).toBe(true);
  });
  it("a server that answers but is not the Anthropic API is local_not_anthropic_api", async () => {
    const s = await stub((p) => (p === "/v1/models" ? { status: 200, json: { data: [{ id: "m" }] } } : { status: 404 }));
    expect(await probeLocal(createLocalFetch(noDns), s.url)).toEqual({ ok: false, code: "local_not_anthropic_api" });
  });
  it("/v1/messages fails but /v1/chat/completions answers is api openai; a model with no tool call is not tools-ok (#562)", async () => {
    const s = await stub((p) => (p === "/v1/models" ? { status: 200, json: { data: [{ id: "m" }] } } : p === "/v1/chat/completions" ? { status: 200, json: { choices: [{ message: { content: "hi" } }] } } : { status: 404 }));
    expect(await probeLocal(createLocalFetch(noDns), s.url)).toEqual({ ok: true, models: ["m"], toolsOk: { m: false }, api: "openai" });
  });
  it("an OpenAI-only server's tool round trip runs over chat completions (#562) [automapal-orcie-be-4]", async () => {
    const bodies: any[] = [];
    const s = await stub((p, _m, body) => {
      if (p === "/v1/models") return { status: 200, json: { data: [{ id: "nim" }, { id: "plain" }] } };
      if (p !== "/v1/chat/completions") return { status: 404 };
      bodies.push(body);
      const call = body.tools && body.model === "nim" && !body.messages.some((m: any) => m.role === "tool");
      return { status: 200, json: { choices: [{ message: call ? { content: null, tool_calls: [{ id: "c9", type: "function", function: { name: "get_weather", arguments: "{\"city\":\"Paris\"}" } }] } : { content: "Sunny" } }] } };
    });
    expect(await probeLocal(createLocalFetch(noDns), s.url, "k1")).toEqual({ ok: true, models: ["nim", "plain"], toolsOk: { nim: true, plain: false }, api: "openai" });
    const back = bodies.find((b) => b.messages.some((m: any) => m.role === "tool"));
    expect(back.messages.slice(1)).toEqual([
      { role: "assistant", content: null, tool_calls: [{ id: "c9", type: "function", function: { name: "get_weather", arguments: "{\"city\":\"Paris\"}" } }] },
      { role: "tool", tool_call_id: "c9", content: "Sunny, 21C" }]);
    expect(bodies.find((b) => b.tool_choice)?.tool_choice).toBe("required");
    expect(s.seen.every((x) => x.headers["authorization"] === "Bearer k1")).toBe(true);
  });
  it("nothing listening is local_unreachable", async () => {
    const s = await stub(good); const dead = s.url; servers[0]!.close(); await new Promise((r) => setTimeout(r, 20));
    expect(await probeLocal(createLocalFetch(noDns), dead)).toEqual({ ok: false, code: "local_unreachable" });
  });
  it("a redirect is not followed (and so is not the Anthropic API)", async () => {
    const target = await stub(good);
    const s = await stub(() => ({ status: 302, location: `${target.url}/v1/models` }));
    expect(await probeLocal(createLocalFetch(noDns), s.url)).toEqual({ ok: false, code: "local_not_anthropic_api" });
    expect(target.seen).toEqual([]);
  });
  it("a name that now resolves to a metadata address is local_bad_url, and no request is made", async () => {
    expect(await probeLocal(createLocalFetch(async () => ["169.254.169.254"]), "http://llm.local:11434")).toEqual({ ok: false, code: "local_bad_url" });
  });
  it("connects to the IP it resolved, whatever the name says", async () => {
    const s = await stub(good); const port = new URL(s.url).port;
    const r = await probeLocal(createLocalFetch(async () => ["127.0.0.1"]), `http://box.local:${port}`);
    expect(r.ok).toBe(true);
    expect(s.seen[0]!.headers["host"]).toBe(`box.local:${port}`);
  });
});

describe("localRules (#558)", () => {
  const r = localRules("http://127.0.0.1:1");
  it("lets only POST /v1/messages through, for the hired model only", () => {
    expect(r.allowed("POST", "/v1/messages")).toBe(true);
    expect(r.allowed("GET", "/v1/models")).toBe(false);
    expect(r.allowed("POST", "/v1/complete")).toBe(false);
    const body = (model: string) => new TextEncoder().encode(JSON.stringify({ model, max_tokens: 5, messages: [{ role: "user", content: "x" }] })).buffer as ArrayBuffer;
    expect(r.bodyRefusal("qwen", body("qwen"), false, "/v1/messages")).toBeUndefined();
    expect(r.bodyRefusal("qwen", body("other"), false, "/v1/messages")).toMatch(/not this agent's model/);
  });
  it("sends the owner's key as the bearer, or none for a keyless endpoint, and never the client's credential", () => {
    const withKey = r.upstream("/v1/messages", { authorization: "Bearer agent-secret", "x-api-key": "agent" }, "k1");
    expect("headers" in withKey && withKey.headers).toMatchObject({ authorization: "Bearer k1" });
    expect("headers" in withKey && withKey.headers["x-api-key"]).toBeUndefined();
    const none = r.upstream("/v1/messages", { authorization: "Bearer agent-secret" }, NO_LOCAL_KEY);
    expect("headers" in none && none.headers["authorization"]).toBeUndefined();
  });
});
