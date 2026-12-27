import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createOpenRouterProvider } from "../../src/adapters/openrouter-provider.js";
import { createDeepSeekProvider } from "../../src/adapters/deepseek-provider.js";
import { createClaudeProvider, extractToken, RESTRICTED_UNSUPPORTED, runContainerTurn, TURN_QUIET_ERROR } from "../../src/adapters/claude-provider.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import type { ContainerSpec } from "../../src/ports.js";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const OAUTH = "sk-ant-oat01-abcdefghijklmnopqrstuvwxyz";
const spec: ContainerSpec = { agentId: "alice", image: "orcie-agent:1", storageDir: "/srv/a", env: {}, cpus: 1, memoryMb: 512, servicePort: 7000 };
const ndjson = (...l: object[]) => new Response(l.map((x) => JSON.stringify(x) + "\n").join(""));

async function setup(respond: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const credentials = openFileCredentials(tmp(), "default");
  const runtime = new FakeRuntime(); await runtime.ensure(spec);
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const provider = createClaudeProvider({
    runtime, credentials, agentToken: (id) => (id === "alice" ? "agent-token-1234567890" : undefined),
    fetch: (async (url: string, init: RequestInit) => { calls.push({ url, init }); return respond(url, init); }) as unknown as typeof fetch,
    runSignIn: async () => `Your token: ${OAUTH}\n`,
  });
  return { credentials, runtime, provider, calls };
}
const drain = async (t: AsyncIterable<unknown>) => { const out: unknown[] = []; for await (const e of t) out.push(e); return out; };

describe("claude provider", () => {
  it("D112: the /turn body says `limited` for an OpenRouter turn (Claude's runner, another provider's rules) and never for a Claude turn", async () => {
    const turnBody = async (make: (o: Parameters<typeof createClaudeProvider>[0]) => ReturnType<typeof createClaudeProvider>, model: string) => {
      const runtime = new FakeRuntime(); await runtime.ensure(spec);
      const bodies: Record<string, unknown>[] = [];
      const provider = make({ runtime, credentials: openFileCredentials(tmp(), "default"), agentToken: () => "agent-token-1234567890",
        fetch: (async (_u: string, init: RequestInit) => { bodies.push(JSON.parse(String(init.body))); return ndjson({ type: "session", id: "sess-1" }); }) as unknown as typeof fetch });
      await drain(provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "hi", model, relaxed: true }));
      return bodies[0]!;
    };
    expect(await turnBody(createOpenRouterProvider, "openai/gpt-5")).toMatchObject({ limited: true, relaxed: true, model: "openai/gpt-5" });
    expect(await turnBody(createClaudeProvider, "sonnet")).not.toHaveProperty("limited");
  });
  it("D150: a DeepSeek turn names the dsh runtime on /turn; the restricted capabilities check names it too", async () => {
    const runtime = new FakeRuntime(); await runtime.ensure(spec);
    const bodies: Record<string, unknown>[] = [];
    const urls: string[] = [];
    const provider = createDeepSeekProvider({ runtime, credentials: openFileCredentials(tmp(), "default"), agentToken: () => "agent-token-1234567890",
      fetch: (async (url: string, init: RequestInit) => {
        urls.push(url);
        if (url.includes("/capabilities")) return new Response(JSON.stringify({ restricted: true }), { headers: { "content-type": "application/json" } });
        bodies.push(JSON.parse(String(init.body)));
        return new Response(`${JSON.stringify({ type: "session", id: "sess-1" })}\n`, { headers: { "content-type": "application/x-ndjson", "x-orcie-restricted": "1" } });
      }) as unknown as typeof fetch });
    await drain(provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "hi", model: "deepseek-flash" }));
    await drain(provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "hi", model: "deepseek-flash", restricted: true }));
    expect(bodies[0]).toMatchObject({ runtime: "dsh", limited: true, model: "deepseek-flash" });
    expect(bodies[1]).toMatchObject({ runtime: "dsh", restricted: true });
    expect(urls.some((u) => u.includes("/capabilities?runtime=dsh"))).toBe(true);
    // A Claude turn still has no runtime field: the default runner answers.
    const claude = await setup(() => ndjson({ type: "session", id: "sess-1" }));
    claude.credentials.put("provider", "claude", OAUTH);
    await drain(claude.provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "hi", model: "sonnet" }));
    expect(JSON.parse(String(claude.calls[0]!.init.body))).not.toHaveProperty("runtime");
  });
  it("passes a web tool's host on only when it is a bare host name, and sends the web flag", async () => {
    const { provider, credentials, calls } = await setup(() => ndjson(
      { type: "session", id: "sess-1" },
      { type: "tool", name: "WebFetch", summary: "", host: "docs.example.com" },
      { type: "tool", name: "WebFetch", summary: "", host: "evil.example/path?token=secret" },
      { type: "text", text: "ok" },
    ));
    credentials.put("provider", "claude", OAUTH);
    const out = await drain(provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "hi", model: "sonnet", web: true }));
    expect(out.filter((e: any) => e.type === "tool")).toEqual([
      { type: "tool", name: "WebFetch", summary: "", host: "docs.example.com" },
      { type: "tool", name: "WebFetch", summary: "" },
    ]);
    expect(JSON.parse(String(calls[0]!.init.body)).web).toBe(true);
  });
  it("D37: asks the server for every decision line, answers on /decideresult with the agent token, and says the server decides", async () => {
    const asked: Array<[string, unknown]> = [];
    const { provider, credentials, calls } = await setup((url) => (url.endsWith("/decideresult") ? new Response("{}") : ndjson(
      { type: "session", id: "sess-1" },
      { type: "decide", id: "d1", tool: "Bash", input: null },
      { type: "decide", id: "d2", tool: "WebFetch", input: { host: "login.example" } },
      { type: "decide", id: "d3", tool: "Boom", input: null },
      { type: "text", text: "ok" },
    )));
    credentials.put("provider", "claude", OAUTH);
    await drain(provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "hi", model: "sonnet", decide: (tool, input) => {
      asked.push([tool, input]);
      if (tool === "Boom") throw new Error("broken rule");
      return tool === "Bash" ? { allow: false, reason: "Bash is not allowed after vault_get" } : { allow: true };
    } }));
    await new Promise((r) => setTimeout(r, 10));
    expect(asked).toEqual([["Bash", null], ["WebFetch", { host: "login.example" }], ["Boom", null]]);
    expect(JSON.parse(String(calls[0]!.init.body)).serverDecides).toBe(true);
    const answers = calls.filter((c) => c.url.endsWith("/decideresult"));
    expect(answers.map((c) => JSON.parse(String(c.init.body)))).toEqual([
      { id: "d1", allow: false, reason: "Bash is not allowed after vault_get" },
      { id: "d2", allow: true },
      { id: "d3", allow: false, reason: "the platform could not decide" }, // a rule that throws refuses
    ]);
    expect(answers.every((c) => (c.init.headers as Record<string, string>)["Authorization"] === "Bearer agent-token-1234567890")).toBe(true);
  });
  it("D66: answers a credential line from git's helper on /credentialresult with the agent token, empty when refused", async () => {
    const asked: string[] = [];
    const { provider, credentials, calls } = await setup((url) => (url.endsWith("/credentialresult") ? new Response("{}") : ndjson(
      { type: "session", id: "sess-1" },
      { type: "credential", id: "a".repeat(24), host: "github.com" },
      { type: "credential", id: "b".repeat(24), host: "gitlab.example" },
      { type: "credential", id: "c".repeat(24), host: "boom.example" },
      { type: "credential", id: "not-an-id", host: "github.com" },
      { type: "credential", id: "d".repeat(24), host: "amb.example" },
      { type: "credential", id: "e".repeat(24), host: "nm.example" },
      { type: "text", text: "ok" },
    )));
    credentials.put("provider", "claude", OAUTH);
    const out = await drain(provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "hi", model: "sonnet", codeHost: (host) => {
      asked.push(host);
      if (host === "boom.example") throw new Error("broken");
      // #1264: an ambiguous refusal carries the tied entries' names on to the container.
      if (host === "amb.example") return { refused: "ambiguous", entries: ["gh-a", "gh-b"] };
      if (host === "nm.example") return { refused: "no_match" };
      return host === "github.com" ? { username: "x-access-token", password: "tok-CanaryCodeHost-123" } : undefined;
    } }));
    await new Promise((r) => setTimeout(r, 10));
    expect(asked).toEqual(["github.com", "gitlab.example", "boom.example", "amb.example", "nm.example"]); // a malformed id is dropped unasked
    const answers = calls.filter((c) => c.url.endsWith("/credentialresult"));
    expect(answers.map((c) => JSON.parse(String(c.init.body)))).toEqual([
      { id: "a".repeat(24), username: "x-access-token", password: "tok-CanaryCodeHost-123" },
      { id: "b".repeat(24) },
      { id: "c".repeat(24) },
      { id: "d".repeat(24), refused: "ambiguous", entries: ["gh-a", "gh-b"] },
      { id: "e".repeat(24), refused: "no_match" },
    ]);
    expect(answers.every((c) => (c.init.headers as Record<string, string>)["Authorization"] === "Bearer agent-token-1234567890")).toBe(true);
    // The token goes back to the container only; never into the turn's events.
    expect(JSON.stringify(out)).not.toContain("CanaryCodeHost");
  });
  it("closes the request to the container at once on Stop, even while no line is coming", async () => {
    let reqSignal: AbortSignal | undefined;
    const { provider, credentials } = await setup((_url, init) => {
      reqSignal = init.signal ?? undefined;
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode(JSON.stringify({ type: "session", id: "sess-1" }) + "\n"));
          init.signal?.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError")));
          // then nothing: the model is thinking
        },
      });
      return new Response(body);
    });
    credentials.put("provider", "claude", OAUTH);
    const stop = new AbortController();
    const turn = provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "hi", model: "sonnet", signal: stop.signal });
    turn.session.catch(() => {});
    const done = drain(turn).then(() => "ended", () => "ended");
    await new Promise((r) => setTimeout(r, 20));
    expect(reqSignal?.aborted).toBe(false);
    stop.abort();
    expect(reqSignal?.aborted).toBe(true); // the agent service sees the close and kills the CLI
    expect(await done).toBe("ended");
  });
  it("signs in by storing the token, and reports the login state", async () => {
    const { provider, credentials } = await setup(() => ndjson());
    expect(await provider.checkLogin()).toBe("missing");
    await provider.signIn();
    expect(credentials.get("provider", "claude")).toBe(OAUTH);
    expect(await provider.checkLogin()).toBe("ok");
    expect(extractToken("nothing here")).toBeUndefined();
  });
  it("fails sign-in when no token appears in the output", async () => {
    const credentials = openFileCredentials(tmp(), "default");
    const p = createClaudeProvider({ runtime: new FakeRuntime(), credentials, agentToken: () => undefined, runSignIn: async () => "done" });
    await expect(p.signIn()).rejects.toThrow(/no token/);
    expect(credentials.list("provider")).toEqual([]);
  });
  it("falls back to a pasted token when the sign-in output holds none, or the tool fails", async () => {
    const mk = (runSignIn: () => Promise<string>, askToken: () => Promise<string | undefined>) => {
      const credentials = openFileCredentials(tmp(), "default");
      return { credentials, provider: createClaudeProvider({ runtime: new FakeRuntime(), credentials, agentToken: () => undefined, runSignIn, askToken }) };
    };
    const pasted = "sk-ant-oat01-PASTED-abcdefghijklmnop";
    const a = mk(async () => "no recognisable token in here", async () => ` ${pasted}\n`);
    await a.provider.signIn(); expect(a.credentials.get("provider", "claude")).toBe(pasted);
    const b = mk(async () => { throw new Error("claude not found"); }, async () => pasted);
    await b.provider.signIn(); expect(b.credentials.get("provider", "claude")).toBe(pasted);
    const c = mk(async () => `Your token: ${OAUTH}`, async () => { throw new Error("must not ask"); });
    await c.provider.signIn(); expect(c.credentials.get("provider", "claude")).toBe(OAUTH); // recognised token: no prompt
  });
  it("rejects a pasted token that is empty, too short, has spaces or line breaks, and stores nothing", async () => {
    for (const bad of [undefined, "", "short", "has a space in the middle of it 123456", "line1\nline2-abcdefghijklmnopqrstuvwxyz", "tab\tabcdefghijklmnopqrstuvwxyz1234", "x".repeat(2001)]) {
      const credentials = openFileCredentials(tmp(), "default");
      const p = createClaudeProvider({ runtime: new FakeRuntime(), credentials, agentToken: () => undefined, runSignIn: async () => "nothing", askToken: async () => bad });
      await expect(p.signIn(), JSON.stringify(bad)).rejects.toThrow();
      expect(credentials.list("provider")).toEqual([]);
    }
  });
  it("reports the tool's own failure when there is no paste fallback", async () => {
    const credentials = openFileCredentials(tmp(), "default");
    const p = createClaudeProvider({ runtime: new FakeRuntime(), credentials, agentToken: () => undefined, runSignIn: async () => { throw new Error("claude not found"); } });
    await expect(p.signIn()).rejects.toThrow("claude not found");
  });
  it("runs a turn through the agent's own container with its own token and resumes the session", async () => {
    const { provider, calls, runtime } = await setup(() => ndjson({ type: "session", id: "s-1" }, { type: "text", text: "hello" }, { type: "usage", inputTokens: 2, outputTokens: 3 }));
    const t = provider.runTurn({ agentId: "alice", sessionRef: { providerId: "claude", value: "s-0" }, prompt: "hi", model: "sonnet" });
    expect(await drain(t)).toEqual([{ type: "text", text: "hello" }, { type: "usage", inputTokens: 2, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 3 }]);
    expect(await t.session).toEqual({ providerId: "claude", value: "s-1" });
    const port = (await runtime.inspect("alice")).hostPort;
    expect(calls[0]!.url).toBe(`http://127.0.0.1:${port}/turn`);
    expect((calls[0]!.init.headers as Record<string, string>)["Authorization"]).toBe("Bearer agent-token-1234567890");
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ prompt: "hi", model: "sonnet", sessionId: "s-0", web: false, browser: false, serverDecides: true });
  });
  it("#374: passes the four usage buckets and estimated flag through from the agent service", async () => {
    const { provider, credentials } = await setup(() => ndjson(
      { type: "session", id: "s-1" },
      { type: "usage", inputTokens: 10, cacheWriteTokens: 20, cacheReadTokens: 30, outputTokens: 40, estimated: true },
    ));
    credentials.put("provider", "claude", OAUTH);
    const out = await drain(provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "hi", model: "sonnet" }));
    expect(out).toEqual([{ type: "usage", inputTokens: 10, cacheWriteTokens: 20, cacheReadTokens: 30, outputTokens: 40, estimated: true }]);
  });
  it("#454: passes the model that ran and its per-model split through, dropping an odd id", async () => {
    const { provider, credentials } = await setup(() => ndjson(
      { type: "session", id: "s-1" }, { type: "ran", model: "claude-haiku-4-5" }, { type: "ran", model: "bad id!" },
      { type: "models", models: [{ model: "claude-haiku-4-5", inputTokens: 1, cacheWriteTokens: 2, cacheReadTokens: 3, outputTokens: 4 }, { model: "no good", inputTokens: 9 }] },
    ));
    credentials.put("provider", "claude", OAUTH);
    const out = await drain(provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "hi", model: "sonnet" }));
    expect(out).toEqual([{ type: "ran", model: "claude-haiku-4-5" }, { type: "models", models: [{ model: "claude-haiku-4-5", inputTokens: 1, cacheWriteTokens: 2, cacheReadTokens: 3, outputTokens: 4 }] }]);
  });
  it("commander 3b: a container that isn't running or doesn't take the connection fails the turn as container_down", async () => {
    const { provider, runtime } = await setup(() => ndjson());
    await runtime.stop("alice");
    await expect(drain(provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "hi", model: "sonnet" }))).rejects.toMatchObject({ code: "container_down" });
    const refused = await setup(() => { throw new TypeError("fetch failed"); });
    await expect(drain(refused.provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "hi", model: "sonnet" }))).rejects.toMatchObject({ code: "container_down" });
    // The cause is named the way the doctor row names it.
    const why = async (r: { provider: { runTurn: (i: never) => AsyncIterable<unknown> } }) => ((await drain(r.provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "hi", model: "sonnet" } as never)).catch((x: unknown) => x)) as { code?: string; reason?: unknown });
    expect((await why({ provider })).reason).toEqual({ cause: "not_running" });
    expect((await why(refused)).reason).toMatchObject({ cause: "no_connect", port: expect.any(Number) });
    const broken = await setup(() => new Response("", { status: 500 }));
    expect(await why(broken)).toMatchObject({ code: "container_down", reason: { cause: "http", status: 500 } });
  });

  it("commander's check: a container that crashes mid-turn (the stream drops) fails as container_down; a drop while it still runs does not", async () => {
    for (const crash of [true, false]) {
      const enc = new TextEncoder();
      let rt!: FakeRuntime;
      const { provider, runtime } = await setup(() => new Response(new ReadableStream({ async start(c) {
        c.enqueue(enc.encode(JSON.stringify({ type: "text", text: "working" }) + "\n"));
        if (crash) await rt.stop("alice");
        c.error(new TypeError("terminated"));
      } })));
      rt = runtime;
      const e = await drain(provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "hi", model: "sonnet" })).catch((x: unknown) => x);
      expect([crash, (e as { code?: string }).code]).toEqual([crash, crash ? "container_down" : undefined]);
    }
  });

  it("a Stop is never reported as a container that is down, even when the container is gone by then", async () => {
    const enc = new TextEncoder(); const stop = new AbortController();
    let rt!: FakeRuntime;
    const { provider, runtime } = await setup(() => new Response(new ReadableStream({ async start(c) {
      c.enqueue(enc.encode(JSON.stringify({ type: "text", text: "working" }) + "\n"));
      await rt.stop("alice"); stop.abort(); c.error(new TypeError("terminated"));
    } })));
    rt = runtime;
    const e = await drain(provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "hi", model: "sonnet", signal: stop.signal })).catch((x: unknown) => x);
    expect((e as { code?: string } | undefined)?.code).not.toBe("container_down");
  });

  it("commander 3b: a turn that fails after the provider answered 429 fails as provider_limit; after a 200, as a plain error", async () => {
    for (const status of [429, 200]) {
      const id = "0123456789abcdef01234567", B = JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 100, messages: [{ role: "user", content: "q" }] });
      let answered!: () => void; const answeredP = new Promise<void>((r) => { answered = r; });
      const enc = new TextEncoder();
      const { provider } = await setup((url) => {
        const u = new URL(url);
        if (u.pathname === "/turn") return new Response(new ReadableStream({ async start(c) {
          c.enqueue(enc.encode(JSON.stringify({ type: "model_request", id, provider: "anthropic", method: "POST", path: "/v1/messages", headers: { "content-type": "application/json" }, length: B.length }) + "\n"));
          await answeredP;
          c.enqueue(enc.encode(JSON.stringify({ type: "error", message: "the CLI gave up" }) + "\n")); c.close();
        } }));
        if (u.pathname.startsWith("/modelbody/")) return new Response(B);
        if (u.pathname.startsWith("/modelresponse/")) { answered(); return new Response("{}"); }
        return new Response('{"type":"error"}', { status, headers: { "content-type": "application/json" } }); // the provider
      });
      await provider.signIn();
      const e = await drain(provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "hi", model: "sonnet" })).catch((x: unknown) => x);
      expect([status, (e as { code?: string }).code]).toEqual([status, status === 429 ? "provider_limit" : undefined]);
    }
  });

  it("D102: tells the agent a relaxed turn (its Codex runner widens its rule by it)", async () => {
    const { provider, calls } = await setup(() => ndjson({ type: "session", id: "s-1" }));
    await drain(provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "hi", model: "sonnet", relaxed: true }));
    expect(JSON.parse(calls[0]!.init.body as string)).toMatchObject({ relaxed: true });
  });
  it("#642: sends the agent's picked skills on a normal turn, none when there are none (and never on a restricted turn)", async () => {
    const { provider, calls } = await setup((url) => (String(url).includes("/capabilities") ? new Response('{"restricted":true}', { headers: { "content-type": "application/json" } })
      : new Response(`${JSON.stringify({ type: "session", id: "s-1" })}\n`, { headers: { "content-type": "application/x-ndjson", "x-orcie-restricted": "1" } })));
    await drain(provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "hi", model: "sonnet", skills: ["pdf", "deploy"] }));
    expect(JSON.parse(calls[0]!.init.body as string).skills).toEqual(["pdf", "deploy"]);
    await drain(provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "hi", model: "sonnet", skills: [] }));
    expect(JSON.parse(calls.at(-1)!.init.body as string)).not.toHaveProperty("skills");
    await drain(provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "hi", model: "sonnet", restricted: true, skills: ["pdf"] }));
    const turn = calls.filter((c) => String(c.url).endsWith("/turn")).at(-1)!;
    expect(JSON.parse(turn.init.body as string)).toMatchObject({ restricted: true });
    expect(JSON.parse(turn.init.body as string)).not.toHaveProperty("skills");
  });
  it("handles lines split across chunks", async () => {
    const enc = new TextEncoder(); const line = JSON.stringify({ type: "text", text: "split" }) + "\n" + JSON.stringify({ type: "session", id: "s-2" }) + "\n";
    const body = new ReadableStream({ start(c) { c.enqueue(enc.encode(line.slice(0, 10))); c.enqueue(enc.encode(line.slice(10))); c.close(); } });
    const { provider } = await setup(() => new Response(body));
    const t = provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "x", model: "m" });
    expect(await drain(t)).toEqual([{ type: "text", text: "split" }]);
    expect((await t.session).value).toBe("s-2");
  });
  it("fails the turn and the session promise when the service reports an error, is down, or answers non-200", async () => {
    const err = (await setup(() => ndjson({ type: "error", message: "bad login" }))).provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "x", model: "m" });
    await expect(drain(err)).rejects.toThrow(/bad login/);
    await expect(err.session).rejects.toThrow();
    const s = await setup(() => new Response("no", { status: 401 }));
    await expect(drain(s.provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "x", model: "m" }))).rejects.toThrow(/401/);
    await s.runtime.stop("alice");
    await expect(drain(s.provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "x", model: "m" }))).rejects.toThrow(/not running/);
    await expect(drain(s.provider.runTurn({ agentId: "nobody", sessionRef: undefined, prompt: "x", model: "m" }))).rejects.toThrow();
    expect(s.calls).toHaveLength(1);
  });
  it("fails closed in the registry until signed in, with no other provider used", async () => {
    const { provider, credentials } = await setup(() => ndjson());
    const r = createProviderRegistry(); r.register(provider);
    expect(await r.resolve("claude")).toEqual({ ok: false, reason: "login-required" });
    credentials.put("provider", "claude", OAUTH);
    expect((await r.resolve("claude")).ok).toBe(true);
  });
});

// D61 (QA's two tests): a stream that goes quiet for longer than the idle limit survives on pings, and without them ends with the
// fixed error; pings never become events.
describe("turn stream idle limit (D61)", () => {
  /** A /turn answer: session, then `quietMs` with a ping every `pingMs` (0: none), then the text. */
  const slowStream = (quietMs: number, pingMs: number) => new Response(new ReadableStream<Uint8Array>({
    async start(c) {
      const enc = new TextEncoder(); const line = (o: object) => c.enqueue(enc.encode(JSON.stringify(o) + "\n"));
      line({ type: "session", id: "s-1" });
      const end = Date.now() + quietMs;
      while (Date.now() < end) { await new Promise((r) => setTimeout(r, pingMs || quietMs)); if (pingMs) line({ type: "ping" }); }
      line({ type: "text", text: "after the quiet stretch" });
      c.close();
    },
  }));
  async function turn(body: () => Response) {
    const runtime = new FakeRuntime(); await runtime.ensure(spec);
    return runContainerTurn({
      providerId: "claude", runtime, agentToken: () => "agent-token-1234567890",
      fetch: (async () => body()) as unknown as typeof fetch,
      limiter: { take: () => true } as never, credential: () => OAUTH, rules: {} as never, idleMs: 150,
    }, { agentId: "alice", sessionRef: undefined, prompt: "x", model: "m" });
  }

  it("with pings every 50 ms, a 500 ms quiet stretch (over the 150 ms limit) keeps the turn alive; pings are not events", async () => {
    const out = await drain(await turn(() => slowStream(500, 50)));
    expect(out).toEqual([{ type: "text", text: "after the quiet stretch" }]);
  });

  it("without pings, the same stretch ends the turn with the fixed error", async () => {
    await expect(drain(await turn(() => slowStream(500, 0)))).rejects.toThrow(TURN_QUIET_ERROR);
  });
});

// QA on #98: every early stop cancels the body (the socket closes at once); a stream read to its end is not cancelled.
describe("turn stream: cancelled on every early stop (D61, QA)", () => {
  /** A stream of `lines`, then open (or closed when `close`), whose cancel() is counted. */
  const counted = (lines: object[], close: boolean) => {
    const seen = { cancelled: 0 };
    const body = new ReadableStream<Uint8Array>({
      start(c) { for (const l of lines) c.enqueue(new TextEncoder().encode(JSON.stringify(l) + "\n")); if (close) c.close(); },
      cancel() { seen.cancelled++; },
    });
    return { seen, response: () => new Response(body) };
  };
  async function turn(respond: () => Response) {
    const runtime = new FakeRuntime(); await runtime.ensure(spec);
    return runContainerTurn({
      providerId: "claude", runtime, agentToken: () => "agent-token-1234567890",
      fetch: (async () => respond()) as unknown as typeof fetch,
      limiter: { take: () => true } as never, credential: () => OAUTH, rules: {} as never, idleMs: 5_000,
    }, { agentId: "alice", sessionRef: undefined, prompt: "x", model: "m" });
  }

  it("an invalid session id after a few lines: the turn fails and the body is cancelled", async () => {
    const s = counted([{ type: "text", text: "a" }, { type: "text", text: "b" }, { type: "session", id: "--not a session" }], false);
    await expect(drain(await turn(s.response))).rejects.toThrow(/invalid session id/);
    expect(s.seen.cancelled).toBe(1);
  });

  it("an error line: cancelled", async () => {
    const s = counted([{ type: "session", id: "s-1" }, { type: "error", message: "bad login" }], false);
    await expect(drain(await turn(s.response))).rejects.toThrow(/bad login/);
    expect(s.seen.cancelled).toBe(1);
  });

  it("the consumer stops early: cancelled", async () => {
    const s = counted([{ type: "session", id: "s-1" }, { type: "text", text: "one" }, { type: "text", text: "two" }], false);
    for await (const e of await turn(s.response)) { expect(e).toEqual({ type: "text", text: "one" }); break; }
    expect(s.seen.cancelled).toBe(1);
  });

  it("a stream read to its end is not cancelled", async () => {
    const s = counted([{ type: "session", id: "s-1" }, { type: "text", text: "done" }], true);
    expect(await drain(await turn(s.response))).toEqual([{ type: "text", text: "done" }]);
    expect(s.seen.cancelled).toBe(0);
  });

  describe("restricted turns (C3)", () => {
    const turnOk = () => new Response([{ type: "session", id: "s1" }, { type: "text", text: "ok" }].map((x) => JSON.stringify(x) + "\n").join(""), { headers: { "X-Orcie-Restricted": "1" } });
    const run = async (cap: () => Response | Promise<Response>, turn: () => Response = turnOk, restricted = true) => {
      const { provider, credentials, calls } = await setup((url) => (url.endsWith("/capabilities") ? cap() : turn()));
      credentials.put("provider", "claude", OAUTH);
      const res = await drain(provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "hi", model: "sonnet", ...(restricted ? { restricted: true } : {}) })).then(() => "ok", (e: Error) => e.message);
      return { res, calls };
    };
    const turned = (calls: Array<{ url: string }>) => calls.filter((c) => c.url.endsWith("/turn")).length;
    it("asks /capabilities with the agent token first, then sends restricted: true on /turn", async () => {
      const { res, calls } = await run(() => new Response(JSON.stringify({ restricted: true })));
      expect(res).toBe("ok");
      expect(calls.map((c) => c.url.replace(/^.*:\d+/, ""))).toEqual(["/capabilities", "/turn"]);
      expect((calls[0]!.init.headers as Record<string, string>)["Authorization"]).toBe("Bearer agent-token-1234567890");
      expect(JSON.parse(String(calls[1]!.init.body)).restricted).toBe(true);
    });
    it("never sends /turn when the image can't: 404, false, a string, an empty body, garbage or a failed call", async () => {
      for (const cap of [
        () => new Response("{}", { status: 404 }), () => new Response(JSON.stringify({ restricted: false })), () => new Response(JSON.stringify({ restricted: "true" })),
        () => new Response(JSON.stringify({ restricted: 1 })), () => new Response(""), () => new Response("not json"), () => { throw new Error("connection refused"); },
      ]) {
        const { res, calls } = await run(cap);
        expect(res).toBe(RESTRICTED_UNSUPPORTED);
        expect(turned(calls)).toBe(0);
      }
    });
    it("asks every time: a second turn checks again", async () => {
      let n = 0;
      const { provider, credentials, calls } = await setup((url) => (url.endsWith("/capabilities") ? (n++ === 0 ? new Response(JSON.stringify({ restricted: true })) : new Response(JSON.stringify({ restricted: false }))) : turnOk()));
      credentials.put("provider", "claude", OAUTH);
      const go = () => drain(provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "hi", model: "sonnet", restricted: true })).then(() => "ok", (e: Error) => e.message);
      expect(await go()).toBe("ok");
      expect(await go()).toBe(RESTRICTED_UNSUPPORTED);
      expect(calls.filter((c) => c.url.endsWith("/capabilities"))).toHaveLength(2);
    });
    it("refuses a stream that doesn't carry the restricted header, and drops nothing into the turn", async () => {
      const { res } = await run(() => new Response(JSON.stringify({ restricted: true })), () => new Response(JSON.stringify({ type: "text", text: "leak" }) + "\n"));
      expect(res).toBe(RESTRICTED_UNSUPPORTED);
    });
    it("a normal turn never asks /capabilities and never sends the flag", async () => {
      const { res, calls } = await run(() => new Response("{}", { status: 404 }), () => ndjson({ type: "session", id: "s1" }, { type: "text", text: "ok" }), false);
      expect(res).toBe("ok");
      expect(calls.map((c) => c.url.replace(/^.*:\d+/, ""))).toEqual(["/turn"]);
      expect(JSON.parse(String(calls[0]!.init.body)).restricted).toBeUndefined();
    });
  });
});

// #642 slice 4 [automapal-orcie-be-4]: the container turn carries the connector tools for Claude, Codex and Gemini only.
describe("connector tools in the container turn", () => {
  const notes = [{ server: "notes", tools: [{ name: "search", inputSchema: { type: "object" } }] }];
  async function sent(providerId: string) {
    const runtime = new FakeRuntime(); await runtime.ensure(spec);
    const bodies: Array<Record<string, unknown>> = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body))); return ndjson({ type: "session", id: "s-1" }, { type: "text", text: "ok" });
    }) as unknown as typeof fetch;
    await drain(await runContainerTurn({ providerId, runtime, agentToken: () => "agent-token-1234567890", fetch: fetchFn,
      limiter: { take: () => true } as never, credential: () => OAUTH, rules: {} as never, idleMs: 5_000 },
    { agentId: "alice", sessionRef: undefined, prompt: "x", model: "m", connectorTools: notes }));
    return bodies[0]!;
  }
  it("sent for claude, openai (Codex) and gemini; not for deepseek, openrouter or local", async () => {
    for (const p of ["claude", "openai", "gemini"]) expect((await sent(p)).connectorTools, p).toEqual(notes);
    for (const p of ["deepseek", "openrouter", "local"]) expect((await sent(p)).connectorTools, p).toBeUndefined();
  });
});
