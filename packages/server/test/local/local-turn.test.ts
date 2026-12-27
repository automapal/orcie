// #558 slice 1: a local agent's turn goes to its endpoint and nowhere else; an unreachable endpoint fails the turn. Author: automapal-orcie-be.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLocalProvider } from "../../src/adapters/local-provider.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { accountCredentials } from "../../src/domain/provider-accounts.js";
import type { ContainerSpec } from "../../src/ports.js";
import { localRules, NO_LOCAL_KEY } from "../../src/adapters/model-proxy.js";

const dirs: string[] = []; const servers: http.Server[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); for (const s of servers.splice(0)) s.close(); });
const spec: ContainerSpec = { agentId: "alice", image: "orcie-agent:1", storageDir: "/srv/a", env: {}, cpus: 1, memoryMb: 512, servicePort: 7000 };
const drain = async (t: AsyncIterable<unknown>) => { const out: unknown[] = []; for await (const e of t) out.push(e); return out; };
const enc = new TextEncoder();
const ID = "0123456789abcdef01234567";

async function stubUpstream() {
  const seen: { path: string; auth: string | undefined; model: string }[] = [];
  const s = http.createServer((req, res) => { let t = ""; req.on("data", (d) => (t += d)); req.on("end", () => {
    seen.push({ path: req.url ?? "", auth: req.headers["authorization"], model: JSON.parse(t || "{}").model });
    res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ type: "message", role: "assistant", content: [{ type: "text", text: "ok" }], usage: { input_tokens: 3, output_tokens: 2 } }));
  }); });
  await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok)); servers.push(s);
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, seen, close: () => new Promise<void>((ok) => s.close(() => ok())) };
}

async function boot(baseUrl: string | undefined, model: string, modelSent: string, key?: string) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-local-")); dirs.push(dir);
  const credentials = openFileCredentials(dir, "default");
  if (key) accountCredentials(credentials, "acct1").put("provider", "local", key);
  const runtime = new FakeRuntime(); await runtime.ensure(spec);
  const B = JSON.stringify({ model: modelSent, max_tokens: 5, messages: [{ role: "user", content: "q" }] });
  const containerCalls: string[] = [];
  let answered!: () => void; const answeredP = new Promise<void>((r) => { answered = r; });
  const doFetch = (async (url: string) => {
    containerCalls.push(url);
    const u = new URL(url);
    if (u.pathname === "/turn") return new Response(new ReadableStream({ async start(c) {
      c.enqueue(enc.encode(JSON.stringify({ type: "session", id: "sess-1" }) + "\n"));
      c.enqueue(enc.encode(JSON.stringify({ type: "model_request", id: ID, provider: "anthropic", method: "POST", path: "/v1/messages", headers: { "content-type": "application/json" }, length: B.length }) + "\n"));
      await answeredP; c.enqueue(enc.encode(JSON.stringify({ type: "text", text: "done" }) + "\n")); c.close();
    } }));
    if (u.pathname.startsWith("/modelbody/")) return new Response(B);
    if (u.pathname.startsWith("/modelresponse/")) { answered(); return new Response("{}"); }
    throw new Error(`unexpected container call ${url}`);
  }) as unknown as typeof fetch;
  const provider = createLocalProvider({
    runtime, credentials, agentToken: (id) => (id === "alice" ? "agent-token-1234567890" : undefined), fetch: doFetch,
    accountOf: (id) => (id === "alice" ? "acct1" : undefined),
    endpointOf: (aid) => (aid === "acct1" && baseUrl ? { label: "Studio", row: { baseUrl, hasKey: key !== undefined, models: [model], toolsOk: {}, lastCheck: "" } } : undefined),
    resolve: async () => { throw new Error("no lookups: the address is an IP"); },
  });
  return { provider, containerCalls };
}
const turn = (p: ReturnType<typeof createLocalProvider>, model: string) => p.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "hi", model });

describe("local agent's turn (#558)", () => {
  it("reaches its own endpoint with the owner's key and no request goes to any other host", async () => {
    const up = await stubUpstream();
    const spy = vi.spyOn(globalThis, "fetch");
    const { provider, containerCalls } = await boot(up.url, "qwen", "qwen", "k-secret");
    expect(await drain(turn(provider, "qwen"))).toEqual([{ type: "text", text: "done" }]);
    expect(up.seen).toEqual([{ path: "/v1/messages", auth: "Bearer k-secret", model: "qwen" }]);
    expect(spy).not.toHaveBeenCalled(); // nothing through the global fetch: the model call used the pinned local one
    // Everything else the turn did was to the agent's own container, never to the endpoint's address or a cloud.
    expect(containerCalls.every((u) => !u.startsWith(up.url) && !/anthropic|openrouter|openai/.test(u))).toBe(true);
  });

  it("a model other than the hired one is refused before anything reaches the endpoint", async () => {
    const up = await stubUpstream();
    const { provider } = await boot(up.url, "qwen", "some-other-model");
    await drain(turn(provider, "qwen")).catch(() => undefined);
    expect(up.seen).toEqual([]);
  });

  it("an unreachable endpoint fails the turn as local_unreachable naming it; nothing else is tried", async () => {
    const up = await stubUpstream(); await up.close();
    const spy = vi.spyOn(globalThis, "fetch");
    const { provider } = await boot(up.url, "qwen", "qwen");
    const e = await drain(turn(provider, "qwen")).catch((x: unknown) => x) as { code?: string; message?: string };
    expect([e.code, e.message]).toEqual(["local_unreachable", "Local model Studio can't be reached"]);
    expect(spy).not.toHaveBeenCalled();
  });

  it("an agent whose endpoint was removed fails the same way, with no fallback", async () => {
    const { provider, containerCalls } = await boot(undefined, "qwen", "qwen");
    expect(() => turn(provider, "qwen")).toThrowError(/can't be reached/);
    expect(containerCalls).toEqual([]);
  });
  // #191 QA-1: whatever the agent's request carries, the endpoint gets only the whitelisted headers and the owner's own local key.
  it("a hostile request's own credentials, cookie, host and container address never reach the endpoint", () => {
    const hostile = { "content-type": "application/json", accept: "*/*", "anthropic-version": "2023-06-01", authorization: "Bearer sk-ant-oat01-AGENT", "x-api-key": "sk-or-v1-OTHER", cookie: "s=1", host: "172.17.0.5:7000", origin: "http://172.17.0.5:7000", "x-forwarded-for": "172.17.0.5", forwarded: "for=172.17.0.5", "anthropic-beta": "x" };
    const t = localRules("http://10.0.0.9:8000").upstream("/v1/messages", hostile, "k-owner");
    if ("refused" in t) throw new Error("refused");
    expect(Object.keys(t.headers).sort()).toEqual(["accept", "anthropic-version", "authorization", "content-type"]);
    expect(t.headers["authorization"]).toBe("Bearer k-owner");
    expect(JSON.stringify(t)).not.toMatch(/172\.17|OTHER|AGENT|cookie/);
    const nokey = localRules("http://10.0.0.9:8000").upstream("/v1/messages", hostile, NO_LOCAL_KEY);
    if ("refused" in nokey) throw new Error("refused");
    expect(nokey.headers["authorization"]).toBeUndefined();
  });
});
