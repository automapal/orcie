import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createClaudeProvider, extractToken } from "../src/adapters/claude-provider.js";
import { openFileCredentials } from "../src/adapters/file-credentials.js";
import { FakeRuntime } from "../src/adapters/fake-runtime.js";
import { createProviderRegistry } from "../src/domain/provider-registry.js";
import type { ContainerSpec } from "../src/ports.js";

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
    expect(await drain(t)).toEqual([{ type: "text", text: "hello" }, { type: "usage", inputTokens: 2, outputTokens: 3 }]);
    expect(await t.session).toEqual({ providerId: "claude", value: "s-1" });
    const port = (await runtime.inspect("alice")).hostPort;
    expect(calls[0]!.url).toBe(`http://127.0.0.1:${port}/turn`);
    expect((calls[0]!.init.headers as Record<string, string>)["Authorization"]).toBe("Bearer agent-token-1234567890");
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ prompt: "hi", model: "sonnet", sessionId: "s-0", web: false, browser: false, serverDecides: true });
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
