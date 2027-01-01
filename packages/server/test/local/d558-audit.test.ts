// #558 acceptance audit [automapal-orcie-fe-2] (Q11): local LLM providers (vLLM, Ollama, LM Studio) as an AI provider.
// One test per acceptance box. A plain `it` is a box main meets; `it.fails` marks a gap, with its reason in the title, and turns
// red once the fix lands (then drop `.fails`). The server half goes through the API and the local provider's turn against stub
// upstreams; the web half reads the web source and i18n for wiring, and runs the pickers' own helper (apps/web/src/localModels.ts).
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { createLocalProvider } from "../../src/adapters/local-provider.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { accountCredentials } from "../../src/domain/provider-accounts.js";
import type { ContainerSpec } from "../../src/ports.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const web = new URL("../../../../apps/web/src/", import.meta.url);
const src = (f: string) => readFileSync(new URL(f, web), "utf8");
const strings = (locale: string) => JSON.parse(src(`i18n/${locale}.json`)) as Record<string, string>;
const doc = () => readFileSync(new URL("../../../../docs/local-models/tested-servers.md", import.meta.url), "utf8");

let srv: RunningServer | undefined;
const dirs: string[] = [], servers: http.Server[] = [];
afterEach(async () => { vi.restoreAllMocks(); await srv?.stop(); srv = undefined; for (const s of servers.splice(0)) s.close(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-558a-")); dirs.push(d); return d; };
const A = "/api/providers/local/accounts";
type Row = { id: string; label: string; baseUrl?: string; hasKey: boolean; models: string[]; toolsOk: Record<string, boolean> };

/** A stub Anthropic-API model server: /v1/models lists `models`; /v1/messages answers a tool_use when tools are offered
 *  (unless `noTools`), a text once a tool_result comes back, else "hi". */
async function upstream(models = ["qwen"], o: { noTools?: boolean } = {}) {
  const seen: { path: string; headers: http.IncomingHttpHeaders }[] = [];
  const s = http.createServer((req, res) => {
    let t = ""; req.on("data", (d) => (t += d)); req.on("end", () => {
      seen.push({ path: req.url ?? "", headers: req.headers });
      res.writeHead(200, { "content-type": "application/json" });
      if (req.url === "/v1/models") return void res.end(JSON.stringify({ data: models.map((id) => ({ id })) }));
      const b = t ? JSON.parse(t) : { messages: [{ content: "" }] };
      const last = b.messages[b.messages.length - 1];
      const content = Array.isArray(last.content) ? [{ type: "text", text: "sunny" }] : b.tools && !o.noTools ? [{ type: "tool_use", id: "t1", name: "get_weather", input: { city: "Paris" } }] : [{ type: "text", text: "hi" }];
      res.end(JSON.stringify({ type: "message", role: "assistant", content, usage: { input_tokens: 3, output_tokens: 2 } }));
    });
  });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r)); servers.push(s);
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, seen };
}

async function boot(twofa = false) {
  const dir = tmp();
  const providers = createProviderRegistry(); providers.register(new FakeProvider("claude"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude",
    localProvider: (d) => createLocalProvider({ runtime: new FakeRuntime(), credentials: { get: () => undefined, put() {}, delete() {}, list: () => [] } as never, agentToken: () => undefined, ...d }) });
  const { cookie, csrf } = await ownerSession(srv.url, dir, twofa);
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const add = async (label: string, baseUrl: string, key?: string) => {
    const r = await call("POST", A, { label, baseUrl, ...(key ? { key } : {}) });
    expect(r.status, await r.clone().text()).toBe(200);
    return ((await r.json()) as { account: Row }).account;
  };
  const list = async () => ((await (await call("GET", A)).json()) as { accounts: Row[] }).accounts;
  return { dir, call, add, list };
}

/** One local agent's turn through the real local provider, with a fake container that asks for one model call with `body`. */
const spec: ContainerSpec = { agentId: "alice", image: "orcie-agent:1", storageDir: "/srv/a", env: {}, cpus: 1, memoryMb: 512, servicePort: 7000 };
const enc = new TextEncoder();
async function turnRig(baseUrl: string | undefined, model: string, key?: string) {
  const dir = tmp();
  const credentials = openFileCredentials(dir, "default");
  if (key) accountCredentials(credentials, "acct1").put("provider", "local", key);
  const runtime = new FakeRuntime(); await runtime.ensure(spec);
  const B = JSON.stringify({ model, max_tokens: 5, tools: [{ name: "get_weather", input_schema: { type: "object" } }], messages: [{ role: "user", content: "weather?" }] });
  const toContainer: string[] = [], logs: string[] = [];
  let answered!: () => void; const answeredP = new Promise<void>((r) => { answered = r; });
  const doFetch = (async (url: string, init?: RequestInit) => {
    const body = init?.body === undefined || init.body === null ? "" : typeof init.body === "string" ? init.body : await new Response(init.body).text();
    toContainer.push(`${url} ${JSON.stringify(init?.headers ?? {})} ${body}`);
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
    accountOf: (id) => (id === "alice" ? "acct1" : undefined),
    endpointOf: (aid) => (aid === "acct1" && baseUrl ? { label: "Studio", row: { baseUrl, hasKey: key !== undefined, models: [model], toolsOk: {}, lastCheck: "" } } : undefined),
    resolve: async () => { throw new Error("no lookups: the address is an IP"); },
    modelLog: (l) => logs.push(l), modelAudit: (_a, d) => logs.push(d),
  });
  const run = async () => { const out: unknown[] = []; for await (const e of provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "hi", model })) out.push(e); return out; };
  return { run, toContainer, logs };
}

describe("#558 acceptance audit", () => {
  it("1. the owner adds, edits and removes several local endpoints (address, optional key, model list) under Settings → AI providers", async () => {
    const a = await upstream(["qwen", "llama"]), b = await upstream(["gemma"]);
    const { call, add, list } = await boot();
    const ra = await add("Mac Studio", a.url, "k-1234567890");
    const rb = await add("Ollama box", b.url);
    expect((await list()).map((x) => [x.label, x.baseUrl, x.hasKey, x.models])).toEqual([["Mac Studio", a.url, true, ["qwen", "llama"]], ["Ollama box", b.url, false, ["gemma"]]]);
    expect((await call("PATCH", `${A}/${rb.id}`, { label: "Ollama 2" })).status).toBe(200);
    expect((await call("PATCH", `${A}/${ra.id}`, { key: "" })).status).toBe(200);
    expect((await call("DELETE", `${A}/${rb.id}`)).status).toBe(204);
    expect((await list()).map((x) => [x.label, x.hasKey])).toEqual([["Mac Studio", false]]);
    // Web: the card sits in Settings → AI providers and has add, edit and remove controls per endpoint.
    expect(src("Providers.tsx")).toMatch(/p\.id === "local"[^\n]*<LocalModelCard/);
    const card = src("LocalModelCard.tsx");
    for (const t of ["local-card", "local-edit-${e.id}", "local-remove-${e.id}", "local-url-${e.id}"]) expect(card).toContain(t);
    expect(card).toMatch(/data-testid="local-add/);
  });

  it("2. the key is stored like other provider secrets: never in the db, API, audit, logs, chat or the agent's container", async () => {
    const KEY = "sk-local-SEKRET-9876543210";
    const a = await upstream();
    const { dir, call, add, list } = await boot();
    const row = await add("Mac", a.url, KEY);
    expect(JSON.stringify(row) + JSON.stringify(await list()) + JSON.stringify(await (await call("GET", "/api/audit")).json())).not.toContain(KEY);
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".db"))) expect(readFileSync(join(dir, f)).includes(KEY)).toBe(false);
    // In a turn the key goes to the endpoint only: not to the container, not to the model log or audit, not to the console.
    const up = await upstream();
    const con = [vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn"), vi.spyOn(console, "info")];
    const rig = await turnRig(up.url, "qwen", KEY);
    expect(await rig.run()).toEqual([{ type: "text", text: "done" }]);
    expect(up.seen.map((s) => s.headers["authorization"])).toEqual([`Bearer ${KEY}`]);
    expect(rig.toContainer.length).toBeGreaterThan(0);
    expect(rig.toContainer.join("\n") + rig.logs.join("\n") + JSON.stringify(con.map((c) => c.mock.calls))).not.toContain(KEY);
    // An unreachable endpoint's error names the endpoint, not the key.
    const dead = await turnRig("http://127.0.0.1:1", "qwen", KEY);
    const e = await dead.run().catch((x: unknown) => x) as Error;
    expect(e.message).not.toContain(KEY);
  });

  it("3. the owner can pick a local model when hiring and when editing an agent's model, including from the Agents overview", async () => {
    const a = await upstream(["qwen"]);
    const { call, add } = await boot(true);
    const ep = await add("Mac", a.url);
    const hire = await call("POST", "/api/agents", { name: "Lin", providerId: "local", model: "qwen", providerAccountId: ep.id });
    expect(hire.status).toBe(201);
    const ada = await (await call("POST", "/api/agents", { name: "Ada", providerId: "claude", model: "opus" })).json() as { id: string };
    const sw = await call("PUT", `/api/agents/${ada.id}/resources`, { providerId: "local", model: "qwen", providerAccountId: ep.id });
    expect(sw.status, await sw.clone().text()).toBeLessThan(300);
    await srv!.idle();
    const now = ((await (await call("GET", "/api/agents")).json()) as { agents: { id: string; providerId: string; model: string }[] }).agents.find((x) => x.id === ada.id);
    expect(now).toMatchObject({ providerId: "local", model: "qwen" });
    // Web: hire form, model dialog and the Agents overview all list the picked endpoint's models.
    for (const f of ["HireForm.tsx", "ResourcesDialog.tsx", "AgentsOverview.tsx"]) expect(src(f)).toMatch(/endpointOptions\(/);
    expect(src("AgentsOverview.tsx")).toContain("overview-endpoint-");
  });

  // Done-when: needs a real vLLM and a real Ollama run. docs/local-models/tested-servers.md records Ollama qwen2.5:7b as FAIL
  // (unrecognized_model, 0 /v1/messages calls) and vLLM as not run; the in-repo checks use stubs only.
  it.fails("4. gap: no agent on a real vLLM or Ollama model has answered a chat and run a tool call (tested-servers.md: vLLM not run, Ollama FAIL)", () => {
    const rows = doc().split("\n").filter((l) => l.startsWith("|"));
    const pass = (server: RegExp) => rows.some((l) => server.test(l.split("|")[1] ?? "") && /\*\*PASS/.test(l));
    expect(doc()).not.toContain("No real model server has passed yet");
    expect(pass(/vLLM/)).toBe(true);
    expect(pass(/Ollama/)).toBe(true);
  });

  // In process the turn makes no global fetch and calls nothing but its endpoint and its own container (local-turn.test.ts),
  // but the box asks for a network capture or egress block during the real run, and the egress-blocked walk hasn't been run.
  it.fails("5. gap: no network capture or egress-blocked run against a real local model (tested-servers.md: walk with egress blocked not run)", async () => {
    const up = await upstream();
    const spy = vi.spyOn(globalThis, "fetch");
    const rig = await turnRig(up.url, "qwen");
    await rig.run();
    expect(spy).not.toHaveBeenCalled(); // holds in process
    const walk = doc().split("\n").find((l) => /egress blocked/.test(l) && l.startsWith("|"));
    expect(walk).toMatch(/\*\*PASS/);
  });

  it("6. an unreachable or removed local endpoint gives a clear error and never falls back to a remote provider", async () => {
    const spy = vi.spyOn(globalThis, "fetch");
    const dead = await turnRig("http://127.0.0.1:1", "qwen");
    const e = await dead.run().catch((x: unknown) => x) as { code?: string; message?: string };
    expect([e.code, e.message]).toEqual(["local_unreachable", "Local model Studio can't be reached"]);
    const gone = await turnRig(undefined, "qwen");
    const g = await gone.run().catch((x: unknown) => x) as { code?: string };
    expect(g.code).toBe("local_unreachable");
    expect(gone.toContainer).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
    expect(dead.toContainer.join("\n")).not.toMatch(/anthropic\.com|openrouter|openai\.com/);
    // Web: the refusal has its own text in both locales.
    for (const l of ["en", "zh-CN"]) expect(strings(l)["local.err.unreachable"]).toBeTruthy();
  });

  it("7a. the UI marks each model tool-calling capable or not, from the probe", async () => {
    const good = await upstream(["qwen"]), bad = await upstream(["tiny"], { noTools: true });
    const { add } = await boot();
    expect((await add("Good", good.url)).toolsOk).toEqual({ qwen: true });
    expect((await add("Bad", bad.url)).toolsOk).toEqual({ tiny: false });
    const card = src("LocalModelCard.tsx");
    expect(card).toContain("local-chip-${e.id}-${m}");
    expect(card).toMatch(/toolsOk\[m\] === false[\s\S]{0,200}local\.toolsNo[\s\S]{0,200}local\.toolsOk/);
    const { endpointOptions } = await import(new URL("localModels.ts", web).href) as { endpointOptions: (e: { label: string; models: string[]; toolsOk: Record<string, boolean> }, tr: (k: string, v: { model: string }) => string) => { label: string }[] };
    const tr = (_k: string, v: { model: string }) => `${v.model} (no tool calls)`;
    expect(endpointOptions({ label: "Bad", models: ["tiny", "qwen"], toolsOk: { tiny: false, qwen: true } }, tr).map((o) => o.label)).toEqual(["tiny (no tool calls)", "qwen"]);
    for (const l of ["en", "zh-CN"]) for (const k of ["local.toolsOk", "local.toolsNo", "local.toolsWarn", "local.toolsNote"]) expect(strings(l)[k], `${l} ${k}`).toBeTruthy();
  });

  // [automapal-orcie-fe-2] Q21: the UI half of 7b is fixed: a model the probe hasn't judged (toolsOk[m] undefined) reads "not verified".
  it("7b. a model the probe hasn't judged shows 'not verified', never 'tools OK'", () => {
    const card = src("LocalModelCard.tsx");
    expect(card).toMatch(/toolsOk\[m\] === undefined[\s\S]{0,80}local\.toolsUnverified/);
    for (const l of ["en", "zh-CN"]) expect(strings(l)["local.toolsUnverified"], l).toBeTruthy();
  });

  // The docs half stays open with gap 4: no real server has passed (tested-servers.md: Ollama FAIL, vLLM not run).
  it.fails("7c. gap: the docs list no real server and model that passed (tested-servers.md)", () => {
    expect(doc().split("\n").some((l) => /^\| *(vLLM|Ollama)/.test(l) && /\*\*PASS/.test(l))).toBe(true);
  });

  it("8. works alongside several accounts per provider (#474): each endpoint is its own account and a hire is checked against the picked one", async () => {
    const a = await upstream(["qwen"]), b = await upstream(["llama"]);
    const { call, add, list } = await boot();
    const ea = await add("A", a.url), eb = await add("B", b.url);
    expect(ea.id).not.toBe(eb.id);
    expect((await list()).map((x) => [x.label, x.models])).toEqual([["A", ["qwen"]], ["B", ["llama"]]]);
    expect((await call("POST", "/api/agents", { name: "Zed", providerId: "local", model: "llama", providerAccountId: ea.id })).status).toBe(400);
    expect((await call("POST", "/api/agents", { name: "Lin", providerId: "local", model: "llama", providerAccountId: eb.id })).status).toBe(201);
    expect((await call("POST", "/api/agents", { name: "Kai", providerId: "local", model: "qwen", providerAccountId: ea.id })).status).toBe(201);
    const agents = ((await (await call("GET", "/api/agents")).json()) as { agents: { name: string; providerAccountId?: string }[] }).agents;
    expect(Object.fromEntries(agents.filter((x) => x.name === "Lin" || x.name === "Kai").map((x) => [x.name, x.providerAccountId]))).toEqual({ Lin: eb.id, Kai: ea.id });
  });
});
