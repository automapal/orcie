// #558 acceptance audit [automapal-orcie-be] (lead #637, queue Q11): Local model providers. One test per acceptance criterion. A plain `it`
// is a criterion main meets; `it.fails` marks a gap, with its reason in the title, and turns red once the fix lands (then drop `.fails`).
// The server half goes over real HTTP against a stub model server (local-accounts.test.ts has the full route cases) or drives the local
// provider with a fake container (as local-turn.test.ts does); the web half reads the web source and i18n for wiring.
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { createLocalProvider } from "../../src/adapters/local-provider.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { accountCredentials } from "../../src/domain/provider-accounts.js";
import { localRules } from "../../src/adapters/model-proxy.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const root = new URL("../../../../", import.meta.url);
const file = (f: string) => readFileSync(new URL(f, root), "utf8");
const web = (f: string) => file(`apps/web/src/${f}`);
const en = JSON.parse(web("i18n/en.json")) as Record<string, string>;
const KEY = "sekret-local-key-558";
const A = "/api/providers/local/accounts";

const dirs: string[] = []; const servers: http.Server[] = []; let srv: RunningServer | undefined;
afterEach(async () => { vi.restoreAllMocks(); await srv?.stop(); srv = undefined; for (const s of servers.splice(0)) s.close(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** A stub Anthropic-API model server: lists `models`, answers a turn with tools with a tool_use, and records every request. */
async function upstream(models: string[], opts: { noTools?: string[] } = {}) {
  const seen: { path: string; auth?: string | undefined; xkey?: string | undefined; model?: string }[] = [];
  const s = http.createServer((req, res) => { let t = ""; req.on("data", (d) => (t += d)); req.on("end", () => {
    const b = t ? JSON.parse(t) : {};
    seen.push({ path: req.url ?? "", auth: req.headers["authorization"], xkey: req.headers["x-api-key"] as string | undefined, model: b.model });
    res.writeHead(200, { "content-type": "application/json" });
    if (req.url === "/v1/models") return void res.end(JSON.stringify({ data: models.map((id) => ({ id })) }));
    const last = b.messages?.[b.messages.length - 1];
    const tools = b.tools && !(opts.noTools ?? []).includes(b.model) && !Array.isArray(last?.content);
    res.end(JSON.stringify({ type: "message", role: "assistant", content: tools ? [{ type: "tool_use", id: "t1", name: "get_weather", input: { city: "Paris" } }] : [{ type: "text", text: "hi" }], usage: { input_tokens: 3, output_tokens: 2 } }));
  }); });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r)); servers.push(s);
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, seen, close: () => new Promise<void>((ok) => s.close(() => ok())) };
}
async function boot() {
  const dir = mkdtempSync(join(tmpdir(), "orcie-558a-")); dirs.push(dir);
  const providers = createProviderRegistry(); providers.register(new FakeProvider("claude"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude",
    localProvider: (d) => createLocalProvider({ runtime: new FakeRuntime(), credentials: { get: () => undefined, put() {}, delete() {}, list: () => [] } as never, agentToken: () => undefined, ...d }) });
  const { cookie, csrf } = await ownerSession(srv.url, dir, false);
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const j = async (method: string, path: string, body?: unknown) => (await call(method, path, body)).json() as Promise<any>;
  return { dir, call, j };
}
const filesUnder = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? filesUnder(p) : [p]; });

/** The local provider on its own, with a fake container whose one model request is {model}; as local-turn.test.ts. */
async function localTurn(baseUrl: string | undefined, model: string, key?: string) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-558a-")); dirs.push(dir);
  const credentials = openFileCredentials(dir, "default");
  if (key) accountCredentials(credentials, "acct1").put("provider", "local", key);
  const spec = { agentId: "alice", image: "orcie-agent:1", storageDir: "/srv/a", env: {}, cpus: 1, memoryMb: 512, servicePort: 7000 };
  const runtime = new FakeRuntime(); await runtime.ensure(spec);
  const B = JSON.stringify({ model, max_tokens: 5, tools: [{ name: "get_weather", input_schema: { type: "object" } }], messages: [{ role: "user", content: "weather?" }] });
  const enc = new TextEncoder(); const containerCalls: { url: string; body?: string }[] = [];
  let answered!: () => void; const answeredP = new Promise<void>((r) => { answered = r; });
  const doFetch = (async (url: string, init?: RequestInit) => {
    containerCalls.push({ url, ...(typeof init?.body === "string" ? { body: init.body } : {}) });
    const u = new URL(url);
    if (u.pathname === "/turn") return new Response(new ReadableStream({ async start(c) {
      c.enqueue(enc.encode(JSON.stringify({ type: "session", id: "sess-1" }) + "\n"));
      c.enqueue(enc.encode(JSON.stringify({ type: "model_request", id: "0123456789abcdef01234567", provider: "anthropic", method: "POST", path: "/v1/messages", headers: { "content-type": "application/json" }, length: B.length }) + "\n"));
      await answeredP; c.enqueue(enc.encode(JSON.stringify({ type: "text", text: "done" }) + "\n")); c.close();
    } }));
    if (u.pathname.startsWith("/modelbody/")) return new Response(B);
    if (u.pathname.startsWith("/modelresponse/")) { answered(); return new Response("{}"); }
    throw new Error(`unexpected container call ${url}`);
  }) as unknown as typeof fetch;
  const provider = createLocalProvider({
    runtime, credentials, agentToken: (id) => (id === "alice" ? "agent-token-1234567890" : undefined), fetch: doFetch,
    accountOf: () => "acct1",
    endpointOf: () => (baseUrl ? { label: "Studio", row: { baseUrl, hasKey: key !== undefined, models: [model], toolsOk: {}, lastCheck: "" } } : undefined),
    resolve: async () => { throw new Error("no lookups: the address is an IP"); },
  });
  const drain = async () => { const out: unknown[] = []; for await (const e of provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "hi", model })) out.push(e); return out; };
  return { drain, containerCalls };
}

describe("#558 acceptance criteria", () => {
  it("1. add, edit and remove one or more local endpoints (address, optional key, model list) under Settings → AI providers", async () => {
    const one = await upstream(["qwen"]), two = await upstream(["llama", "mistral"]);
    const { call, j } = await boot();
    const a = (await j("POST", A, { label: "Studio", baseUrl: one.url, key: KEY })).account;
    const b = (await j("POST", A, { label: "Office", baseUrl: two.url })).account;
    expect([a.hasKey, a.models, b.hasKey, b.models]).toEqual([true, ["qwen"], false, ["llama", "mistral"]]);
    expect((await call("PATCH", `${A}/${a.id}`, { label: "Studio 2" })).status).toBe(200);
    expect((await j("GET", A)).accounts.map((x: any) => x.label).sort()).toEqual(["Office", "Studio 2"]);
    expect((await call("DELETE", `${A}/${b.id}`)).status).toBe(204);
    expect((await j("GET", A)).accounts.map((x: any) => x.label)).toEqual(["Studio 2"]);
    // Web: the Local model card sits in the AI providers screen and has Add, Edit (label and key) and Remove.
    expect(web("Providers.tsx")).toMatch(/<LocalModelCard/);
    for (const k of ["local.add", "local.edit", "local.remove", "local.urlLabel", "local.keyLabel"]) expect(en[k]).toBeTruthy();
  });

  it("2. the key is stored like other provider secrets, never enters the agent's container, and stays out of logs and chat", async () => {
    const up = await upstream(["qwen"]);
    const { dir, call, j } = await boot();
    const log = vi.spyOn(console, "log"), err = vi.spyOn(console, "error"), warn = vi.spyOn(console, "warn");
    const a = (await j("POST", A, { label: "Studio", baseUrl: up.url, key: KEY })).account;
    const hired = await call("POST", "/api/agents", { name: "Lin", providerId: "local", model: "qwen", providerAccountId: a.id });
    expect(hired.status).toBe(201);
    const agent = (await hired.json()) as any;
    // Listed as "key set" only; not in the audit, the agents, the agent's DM, or any database file (credentials only).
    const out = JSON.stringify([await j("GET", A), await j("GET", "/api/audit"), await j("GET", "/api/agents"), await j("GET", "/api/conversations")]);
    expect(out).not.toContain(KEY);
    const dmMsgs = await call("GET", `/api/conversations/${agent.dmId}/messages`);
    expect(dmMsgs.status).toBe(200);
    expect(await dmMsgs.text()).not.toContain(KEY);
    const dbs = filesUnder(dir).filter((p) => /\.(db|sqlite|db-wal)$/.test(p));
    expect(dbs.length).toBeGreaterThan(0);
    for (const p of dbs) expect(readFileSync(p).includes(KEY)).toBe(false);
    expect(JSON.stringify([log.mock.calls, err.mock.calls, warn.mock.calls])).not.toContain(KEY);
    // The container: its model request carries no key; the server's proxy adds the owner's key on the way to the endpoint only.
    const t = await localTurn(up.url, "qwen", KEY);
    await t.drain();
    expect(JSON.stringify(t.containerCalls)).not.toContain(KEY);
    expect(up.seen.filter((s) => s.path === "/v1/messages").map((s) => s.auth)).toContain(`Bearer ${KEY}`);
    const rules = localRules("http://10.0.0.9:8000").upstream("/v1/messages", { authorization: "Bearer from-container" }, KEY);
    if ("refused" in rules) throw new Error("refused");
    expect(rules.headers["authorization"]).toBe(`Bearer ${KEY}`);
  });

  it("3. a local model can be picked when hiring or editing an agent's model, including from the Agents overview (#393)", async () => {
    const up = await upstream(["qwen"]);
    const { call, j } = await boot();
    const a = (await j("POST", A, { label: "Studio", baseUrl: up.url })).account;
    expect((await call("POST", "/api/agents", { name: "Zed", providerId: "local", model: "gpt-9", providerAccountId: a.id })).status).toBe(400);
    const r = await call("POST", "/api/agents", { name: "Lin", providerId: "local", model: "qwen", providerAccountId: a.id });
    expect(r.status).toBe(201);
    expect(await r.json()).toMatchObject({ providerId: "local", model: "qwen", providerAccountId: a.id });
    // Web: the hire form offers the endpoint's models (and the endpoint, with two or more); the overview groups them per endpoint
    // and saves a move with {providerId, model, providerAccountId} through PUT /api/agents/:id/resources (D100 switch on the server).
    const hire = web("HireForm.tsx");
    expect(hire).toMatch(/data-testid="hire-local-endpoint"/);
    expect(hire).toMatch(/options=\{localEp !== undefined \? endpointOptions\(localEp, tr\)/);
    const ov = web("AgentsOverview.tsx");
    expect(ov).toMatch(/data-testid=\{`overview-endpoint-\$\{agent\.id\}-\$\{id\}`\}/);
    expect(ov).toMatch(/\{ providerId: pp, model: pm, \.\.\.account \}/);
    expect(file("packages/server/src/adapters/http/server.ts")).toMatch(/return switchProvider\(res, a, \{ providerId: a\.providerId, model: [^}]*\}, providerAccountId\)/);
  });

  it.fails("4. GAP: no real run yet of an agent on a vLLM model and one on an Ollama model each answering a chat and running a tool call (commander's walk, docs/local-models/tested-servers.md)", () => {
    const doc = file("docs/local-models/tested-servers.md");
    expect(doc).not.toContain("No real model server has passed yet");
    expect(doc).toMatch(/^\| vLLM[^\n]*\*\*PASS/m);
    expect(doc).toMatch(/^\| Ollama[^\n]*\*\*PASS/m);
  });

  it("5. an agent on a local model sends no traffic to any remote provider (captured here; the egress-blocked container run is local-bridge.docker)", async () => {
    const up = await upstream(["qwen"]);
    const spy = vi.spyOn(globalThis, "fetch");
    const t = await localTurn(up.url, "qwen");
    expect(await t.drain()).toEqual([{ type: "text", text: "done" }]);
    expect(up.seen.map((s) => s.path)).toEqual(["/v1/messages"]);
    expect(spy).not.toHaveBeenCalled();
    expect(t.containerCalls.every((c) => !c.url.startsWith(up.url) && !/anthropic|openrouter|openai|googleapis/.test(c.url))).toBe(true);
    expect(file("packages/server/test/local/local-bridge.docker.test.ts")).toMatch(/local_unreachable/);
  });

  it("6. an unreachable or removed local server fails the turn clearly as local_unreachable, with no fallback to a remote provider", async () => {
    const up = await upstream(["qwen"]); await up.close();
    const spy = vi.spyOn(globalThis, "fetch");
    const down = await localTurn(up.url, "qwen");
    const e = await down.drain().catch((x: unknown) => x) as { code?: string; message?: string };
    expect([e.code, e.message]).toEqual(["local_unreachable", "Local model Studio can't be reached"]);
    const gone = await localTurn(undefined, "qwen");
    const e2 = await gone.drain().catch((x: unknown) => x) as { code?: string };
    expect(e2.code).toBe("local_unreachable");
    expect(gone.containerCalls).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
    expect(en["local.err.unreachable"] ?? Object.entries(en).find(([k]) => /local_unreachable|local\.err\.unreach/.test(k))?.[1]).toBeTruthy();
  });

  it("7. the UI marks each model tools OK or not verified, and the docs list the tested servers and models", async () => {
    const up = await upstream(["qwen", "tiny"], { noTools: ["tiny"] });
    const { j } = await boot();
    const a = (await j("POST", A, { label: "Studio", baseUrl: up.url })).account;
    expect(a.toolsOk).toEqual({ qwen: true, tiny: false });
    const card = web("LocalModelCard.tsx");
    expect(card).toMatch(/e\.toolsOk\[m\] === false\s*\? <span className="local-chip warn"[^>]*>\{tr\("local\.toolsNo"\)\}/);
    expect([en["local.toolsOk"], en["local.toolsNo"]]).toEqual(["tools OK", "no tool calls"]);
    const doc = file("docs/local-models/tested-servers.md");
    expect(doc).toMatch(/\| Server \| Model \| Claude Code \| How \| Result \|/);
    expect(doc).toMatch(/\| vLLM /); expect(doc).toMatch(/\| Ollama/);
  });

  it("8. works alongside several accounts per provider (#474): each endpoint is its own account, and an agent stays on the one it was hired on", async () => {
    const one = await upstream(["qwen"]), two = await upstream(["llama"]);
    const { call, j } = await boot();
    const a = (await j("POST", A, { label: "Studio", baseUrl: one.url })).account;
    const b = (await j("POST", A, { label: "Office", baseUrl: two.url })).account;
    expect((await call("POST", "/api/agents", { name: "Zed", providerId: "local", model: "llama", providerAccountId: a.id })).status).toBe(400);
    const lin = (await j("POST", "/api/agents", { name: "Lin", providerId: "local", model: "llama", providerAccountId: b.id }));
    const kai = (await j("POST", "/api/agents", { name: "Kai", providerId: "local", model: "qwen", providerAccountId: a.id }));
    const agents = (await j("GET", "/api/agents")).agents as any[];
    expect(agents.find((x) => x.id === lin.id)).toMatchObject({ providerId: "local", providerAccountId: b.id });
    expect(agents.find((x) => x.id === kai.id)).toMatchObject({ providerId: "local", providerAccountId: a.id });
    // Another provider's agent is unaffected (the Claude agent HR hired stays on claude).
    expect(agents.some((x) => x.providerId === "claude")).toBe(true);
    expect(web("api.ts")).toMatch(/readonly byAccount\?: Readonly<Record<string, LocalEndpointModels>>/);
  });
});
