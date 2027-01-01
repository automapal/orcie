// #562 acceptance audit [automapal-orcie-be-3] (Q28): OpenAI-only servers (NIM and the like) as a Local model, through an
// owner-run Anthropic-API bridge (LiteLLM). One test per acceptance box; a plain `it` is a box main meets, `it.fails` is a gap
// and turns red once it is closed (then drop `.fails`). Stubs stand in for the OpenAI-only server and for the bridge.
// Gap (it.fails):
// - 3b: the egress-blocked run against real containers (local-bridge.docker.test.ts) is opt-in, no CI job or script turns it
//   on, and tested-servers.md records no pass for it or for any real OpenAI-only server (only the spike's LiteLLM → stub).
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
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

const repo = join(import.meta.dirname, "../../../..");
const src = (p: string) => readFileSync(join(repo, p), "utf8");
const A = "/api/providers/local/accounts";
const BRIDGE_KEY = "sk-d562-bridge-key-0123"; const NIM_KEY = "nim-d562-upstream-key-0123";

let srv: RunningServer | undefined;
const dirs: string[] = [], servers: http.Server[] = [];
afterEach(async () => { vi.restoreAllMocks(); await srv?.stop(); srv = undefined; for (const s of servers.splice(0)) s.close(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-562a-")); dirs.push(d); return d; };

async function listen(h: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => unknown) {
  const s = http.createServer((req, res) => { let t = ""; req.on("data", (d) => (t += d)); req.on("end", () => void h(req, t, res)); });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r)); servers.push(s);
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, close: () => new Promise<void>((r) => s.close(() => r())) };
}
const json = (res: http.ServerResponse, status: number, v: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };

/** NIM-like: /v1/models and /v1/chat/completions only. Tools offered and no tool result yet: a tool call; otherwise text. */
async function nim() {
  const seen: { path: string; auth?: string; tool: boolean }[] = [];
  const s = await listen((req, raw, res) => {
    const b = JSON.parse(raw || "{}"); const tool = (b.messages ?? []).some((m: { role: string }) => m.role === "tool");
    seen.push({ path: req.url ?? "", auth: req.headers["authorization"], tool });
    if (req.url === "/v1/models") return json(res, 200, { data: [{ id: "qwen" }] });
    if (req.url !== "/v1/chat/completions") return json(res, 404, {});
    const message = b.tools && !tool ? { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "get_weather", arguments: "{\"city\":\"Paris\"}" } }] }
      : { role: "assistant", content: tool ? "It is sunny in Paris." : "hi" };
    json(res, 200, { choices: [{ message }], usage: { prompt_tokens: 3, completion_tokens: 2 } });
  });
  return { ...s, seen };
}

/** The LiteLLM role: Anthropic /v1/messages in (bridge key), OpenAI chat completions out to the server (its own key). */
async function bridge(upstream: string) {
  const seen: { path: string; auth?: string }[] = [];
  const s = await listen(async (req, raw, res) => {
    seen.push({ path: req.url ?? "", auth: req.headers["authorization"] });
    if (req.url === "/v1/models") return json(res, 200, { data: [{ id: "qwen" }] });
    if (req.url !== "/v1/messages") return json(res, 404, {});
    const a = JSON.parse(raw);
    const messages = (a.messages as { role: string; content: any }[]).flatMap((m) => typeof m.content === "string" ? [{ role: m.role, content: m.content }] : [
      ...m.content.filter((c: any) => c.type === "tool_result").map((c: any) => ({ role: "tool", tool_call_id: c.tool_use_id, content: String(c.content) })),
      ...(m.role === "assistant" ? [{ role: "assistant", content: null, tool_calls: m.content.filter((c: any) => c.type === "tool_use").map((u: any) => ({ id: u.id, type: "function", function: { name: u.name, arguments: JSON.stringify(u.input) } })) }] : []),
    ]);
    const tools = (a.tools as any[] | undefined)?.map((t) => ({ type: "function", function: { name: t.name, parameters: t.input_schema } }));
    const o = await (await fetch(`${upstream}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${NIM_KEY}` }, body: JSON.stringify({ model: a.model, messages, ...(tools ? { tools } : {}) }) })).json() as any;
    const m = o.choices[0].message;
    json(res, 200, { type: "message", role: "assistant", model: a.model, stop_reason: m.tool_calls ? "tool_use" : "end_turn",
      content: [...(m.content ? [{ type: "text", text: m.content }] : []), ...(m.tool_calls ?? []).map((c: any) => ({ type: "tool_use", id: c.id, name: c.function.name, input: JSON.parse(c.function.arguments) }))],
      usage: { input_tokens: 3, output_tokens: 2 } });
  });
  return { ...s, seen };
}

async function boot() {
  const dir = tmp();
  const providers = createProviderRegistry(); providers.register(new FakeProvider("claude"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude",
    localProvider: (d) => createLocalProvider({ runtime: new FakeRuntime(), credentials: { get: () => undefined, put() {}, delete() {}, list: () => [] } as never, agentToken: () => undefined, ...d }) });
  const { cookie, csrf } = await ownerSession(srv.url, dir, false);
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const list = async () => ((await (await call("GET", A)).json()) as { accounts: { label: string; toolsOk: Record<string, boolean> }[] }).accounts;
  const refusal = async (r: Response) => [r.status, ((await r.json()) as { code?: string }).code];
  return { call, list, refusal };
}

/** A local agent's turn through the real local provider: a fake container asks for the model twice (the second call carries
 *  the tool result) and says what came back. Records every call made to the container. */
const spec: ContainerSpec = { agentId: "alice", image: "orcie-agent:1", storageDir: "/srv/a", env: {}, cpus: 1, memoryMb: 512, servicePort: 7000 };
const enc = new TextEncoder();
const TOOLS = [{ name: "get_weather", input_schema: { type: "object", properties: { city: { type: "string" } } } }];
async function turnRig(baseUrl: string) {
  const credentials = openFileCredentials(tmp(), "default");
  accountCredentials(credentials, "acct1").put("provider", "local", BRIDGE_KEY);
  const runtime = new FakeRuntime(); await runtime.ensure(spec);
  const ids = ["0123456789abcdef01234567", "0123456789abcdef01234568"];
  const bodies = new Map<string, string>(), answers = new Map<string, string>(), waiters = new Map<string, () => void>();
  const toContainer: string[] = [];
  const ask = (c: ReadableStreamDefaultController<Uint8Array>, id: string, body: unknown) => {
    bodies.set(id, JSON.stringify(body));
    c.enqueue(enc.encode(JSON.stringify({ type: "model_request", id, provider: "anthropic", method: "POST", path: "/v1/messages", headers: { "content-type": "application/json" }, length: bodies.get(id)!.length }) + "\n"));
    return new Promise<any>((r) => waiters.set(id, () => r(JSON.parse(answers.get(id)!))));
  };
  const doFetch = (async (url: string, init?: RequestInit) => {
    const body = init?.body == null ? "" : typeof init.body === "string" ? init.body : await new Response(init.body as BodyInit).text();
    toContainer.push(`${url} ${JSON.stringify(init?.headers ?? {})} ${body}`);
    const u = new URL(url);
    if (u.pathname === "/turn") return new Response(new ReadableStream({ async start(c) {
      c.enqueue(enc.encode(JSON.stringify({ type: "session", id: "sess-1" }) + "\n"));
      const q = { role: "user", content: "Weather in Paris?" };
      const first = await ask(c, ids[0]!, { model: "qwen", max_tokens: 50, tools: TOOLS, messages: [q] });
      const use = first.content.find((x: { type: string }) => x.type === "tool_use");
      const second = await ask(c, ids[1]!, { model: "qwen", max_tokens: 50, tools: TOOLS, messages: [q, { role: "assistant", content: first.content }, { role: "user", content: [{ type: "tool_result", tool_use_id: use.id, content: "sunny" }] }] });
      c.enqueue(enc.encode(JSON.stringify({ type: "tool", name: use.name }) + "\n"));
      c.enqueue(enc.encode(JSON.stringify({ type: "text", text: second.content[0].text }) + "\n")); c.close();
    } }));
    if (u.pathname.startsWith("/modelbody/")) return new Response(bodies.get(u.pathname.split("/")[2]!));
    if (u.pathname.startsWith("/modelresponse/")) { const id = u.pathname.split("/")[2]!; answers.set(id, body); waiters.get(id)?.(); return new Response("{}"); }
    throw new Error(`unexpected container call ${url}`);
  }) as unknown as typeof fetch;
  const provider = createLocalProvider({ runtime, credentials, agentToken: (id) => (id === "alice" ? "agent-token-1234567890" : undefined), fetch: doFetch,
    accountOf: (id) => (id === "alice" ? "acct1" : undefined),
    endpointOf: (aid) => (aid === "acct1" ? { label: "Bridge", row: { baseUrl, hasKey: true, models: ["qwen"], toolsOk: { qwen: true }, lastCheck: "" } } : undefined),
    resolve: async () => { throw new Error("no lookups: the address is an IP"); } });
  const run = async () => { const out: unknown[] = []; for await (const e of provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "hi", model: "qwen" })) out.push(e); return out; };
  return { run, toContainer, answers: () => [...answers.values()].map((a) => JSON.parse(a)) };
}

describe("#562 acceptance audit", () => {
  it("1. the approach is decided and recorded: an owner-run LiteLLM bridge, no Codex runner, no translator in Orcie", () => {
    const d = src("docs/local-models/openai-bridge.md");
    expect(d).toMatch(/The Codex runner is not used for local models: Codex 0\.174 needs `\/v1\/responses`/);
    expect(d).toContain("Orcie has no translator of its own");
    expect(d).toContain("model: openai/chat_completions/<name>");
    // The spike behind the decision is in the tested-servers record, and the contract points the refusal at #562.
    expect(src("docs/local-models/tested-servers.md")).toMatch(/\| LiteLLM 1\.114\.2 → chat-only stub .*#562 spike.*\*\*PASS\./);
    expect(src("packages/contract/src/providers.ts")).toMatch(/local_openai_only[\s\S]{0,400}#562|#562[\s\S]{0,400}local_openai_only/);
  });

  it("2. registering an OpenAI-only server is refused with its own code and a next step (the bridge); nothing is stored; the bridge in front registers", async () => {
    const n = await nim(); const b = await bridge(n.url);
    const plain = await listen((_q, _b, res) => json(res, 404, {}));
    const { call, list, refusal } = await boot();
    const r = await call("POST", A, { label: "NIM", baseUrl: n.url });
    const body = await r.clone().json() as { code?: string; error?: string };
    expect([r.status, body.code]).toEqual([502, "local_openai_only"]);
    expect(body.error).toMatch(/only speaks the OpenAI API.*LiteLLM.*register the bridge's address/);
    // A server that speaks neither API keeps the old code, so the new one really is about OpenAI.
    expect(await refusal(await call("POST", A, { label: "Plain", baseUrl: plain.url }))).toEqual([502, "local_not_anthropic_api"]);
    expect(await list()).toEqual([]);
    const ok = await call("POST", A, { label: "Bridge", baseUrl: b.url, key: BRIDGE_KEY });
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect((await list()).map((x) => [x.label, x.toolsOk])).toEqual([["Bridge", { qwen: true }]]);
    // Web: the refusal has its own text in both locales and links the bridge doc, which is in the repo.
    const card = src("apps/web/src/LocalModelCard.tsx");
    expect(card).toContain('e.code === "local_openai_only") return "local.err.openaiOnly"');
    const doc = /OPENAI_BRIDGE_DOC = "https:\/\/github\.com\/automapal\/orcie\/blob\/main\/([^"]+)"/.exec(card)?.[1];
    expect(doc).toBe("docs/local-models/openai-bridge.md"); expect(statSync(join(repo, doc!)).isFile()).toBe(true);
    for (const l of ["en", "zh-CN"]) expect((JSON.parse(src(`apps/web/src/i18n/${l}.json`)) as Record<string, string>)["local.err.openaiOnly"], l).toMatch(/LiteLLM/);
  });

  it("3a. an agent on the bridged model makes a tool call and answers; the model is only reached through the bridge (in process)", async () => {
    const n = await nim(); const b = await bridge(n.url);
    const spy = vi.spyOn(globalThis, "fetch");
    const rig = await turnRig(b.url);
    const events = await rig.run();
    expect(events).toContainEqual({ type: "text", text: "It is sunny in Paris." });
    expect(rig.answers()[0].content).toContainEqual({ type: "tool_use", id: "call_1", name: "get_weather", input: { city: "Paris" } });
    expect(b.seen.map((s) => s.path)).toEqual(["/v1/messages", "/v1/messages"]);
    expect(n.seen.map((s) => [s.path, s.tool])).toEqual([["/v1/chat/completions", false], ["/v1/chat/completions", true]]);
    // The only global fetch is the bridge stub's own call upstream: the server made none.
    expect(spy.mock.calls.every(([u]) => String(u).startsWith(n.url))).toBe(true);
  });

  // The box asks for the agent to run "with egress blocked": local-bridge.docker.test.ts does that, but only when
  // ORCIE_LOCAL_DOCKER and two image variables are set, which no CI job or tools script does, and no run of it is recorded.
  it.fails("3b. gap: no egress-blocked run on an OpenAI-only server is in CI or recorded (docker test is opt-in; tested-servers.md: none passed)", () => {
    const ci = [...readdirSync(join(repo, ".github/workflows")).map((f) => `.github/workflows/${f}`), ...readdirSync(join(repo, "tools")).filter((f) => f.endsWith(".sh")).map((f) => `tools/${f}`)];
    expect(ci.some((f) => src(f).includes("ORCIE_LOCAL_DOCKER"))).toBe(true);
    const rows = src("docs/local-models/tested-servers.md").split("\n").filter((l) => l.startsWith("|"));
    expect(rows.some((l) => /egress blocked/.test(l) && /OpenAI|NIM|chat-only|LiteLLM/.test(l) && /\*\*PASS/.test(l))).toBe(true);
  });

  it("4. the #558 rules hold for the bridge: address rules, the key stays out of the container, and no fallback when it is down", async () => {
    const { call, list, refusal } = await boot();
    for (const u of ["https://169.254.169.254", "https://[fe80::1]:4000", "http://93.184.216.34:4000"]) expect(await refusal(await call("POST", A, { label: "B", baseUrl: u })), u).toEqual([400, "local_bad_url"]);
    expect(await list()).toEqual([]);
    // In a turn the bridge key goes to the bridge only; neither key reaches the container.
    const n = await nim(); const b = await bridge(n.url);
    const rig = await turnRig(b.url);
    await rig.run();
    expect(b.seen.map((s) => s.auth)).toEqual([`Bearer ${BRIDGE_KEY}`, `Bearer ${BRIDGE_KEY}`]);
    expect(n.seen.every((s) => s.auth === `Bearer ${NIM_KEY}`)).toBe(true);
    expect(rig.toContainer.length).toBeGreaterThan(0);
    expect(rig.toContainer.join("\n")).not.toMatch(new RegExp(`${BRIDGE_KEY}|${NIM_KEY}`));
    // Bridge down: local_unreachable; the server behind it is not tried and nothing else is.
    await b.close(); n.seen.length = 0;
    const spy = vi.spyOn(globalThis, "fetch");
    const e = await (await turnRig(b.url)).run().catch((x: unknown) => x) as { code?: string };
    expect(e.code).toBe("local_unreachable");
    expect(n.seen).toEqual([]); expect(spy).not.toHaveBeenCalled();
  });
});
