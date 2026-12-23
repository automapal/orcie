// Per-account model list: OpenAI offers only the built-in models the owner's ChatGPT account lists for Codex. The list narrows,
// never adds, never resets an agent, and an unknown list (signed out, a failed fetch) leaves the built-in one.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PROVIDERS } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { accountModelsReader, CODEX_CLIENT_VERSION, parseCodexModels } from "../../src/adapters/openai-models.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { offeredModels } from "../../src/domain/provider-models.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const BUILT_IN = PROVIDERS["openai"]!.models; // gpt-6-luna, gpt-5.6-luna
const cred = (account = "acct-1") => JSON.stringify({ kind: "chatgpt", accessToken: "x".repeat(40), accountId: account });
const listed = (...slugs: string[]) => ({ models: slugs.map((slug) => ({ slug, display_name: slug, visibility: "list", supported_in_api: true, priority: 1 })) });

describe("the account's list", () => {
  it("keeps only the slugs the CLI would show; anything that isn't a list is no answer", () => {
    expect(parseCodexModels({ models: [
      { slug: "gpt-6-luna", visibility: "list" }, { slug: "gpt-hidden", visibility: "hide" }, { slug: "gpt-none", visibility: "none" },
      { slug: "bad slug/..", visibility: "list" }, { slug: 5, visibility: "list" }, null, { slug: "gpt-6-luna", visibility: "list" },
    ] })).toEqual(["gpt-6-luna"]);
    expect(parseCodexModels({ models: [] })).toEqual([]);
    // D123 (QA): remote ids are checked before the picker, the agent config or the CLI's model argument; a bad one is dropped.
    const bad = ["-gpt", "--model=x", ".hidden", "a".repeat(101), "gpt\n6", "gpt 6", "gpt/6", "gpt;rm", "gpt-6\u00e9", "", "../x"];
    expect(parseCodexModels(listed(...bad, "gpt-ok.1_x", "a".repeat(100)))).toEqual(["gpt-ok.1_x", "a".repeat(100)]);
    for (const b of [null, [], {}, { models: "x" }, { models: Array.from({ length: 501 }, (_, i) => ({ slug: `m${i}`, visibility: "list" })) }]) expect(parseCodexModels(b)).toBeUndefined();
  });
  it("narrows the built-in list in its own order, never adds; unknown or nothing in common leaves the built-in list", () => {
    expect(offeredModels(["a", "b", "c"], ["c", "zzz", "a"])).toEqual(["a", "c"]);
    expect(offeredModels(["a", "b"], undefined)).toEqual(["a", "b"]);
    expect(offeredModels(["a", "b"], [])).toEqual(["a", "b"]);
    expect(offeredModels(["a", "b"], ["zzz"])).toEqual(["a", "b"]);
  });
  it("asks as the pinned CLI version", () => {
    const pinned = /^CODEX_VERSION=(.+)$/m.exec(readFileSync(join(__dirname, "../../../../tools/versions.env"), "utf8"))?.[1]?.trim();
    expect(CODEX_CLIENT_VERSION).toBe(pinned);
  });
});

describe("accountModelsReader", () => {
  function setup(answer: () => Response | Promise<Response>) {
    let now = 1_000_000; let stored: string | undefined = cred();
    const calls: Array<{ url: string; headers: Record<string, string>; redirect?: string }> = [];
    const fetchFn = (async (url: string, init: RequestInit) => { calls.push({ url, headers: init.headers as Record<string, string>, redirect: init.redirect as string }); return answer(); }) as unknown as typeof fetch;
    const read = accountModelsReader({ credential: async () => stored, fetch: fetchFn, base: "https://chatgpt.test/backend-api/codex", now: () => now });
    return { read, calls, advance: (ms: number) => { now += ms; }, signOut: () => { stored = undefined; }, as: (a: string) => { stored = cred(a); } };
  }
  it("reads the list with the account's token and id, caches it 10 minutes per account, shares one request", async () => {
    const s = setup(() => Response.json(listed("gpt-5.6-luna", "gpt-other")));
    const [a, b] = await Promise.all([s.read(), s.read()]);
    expect(a).toEqual(["gpt-5.6-luna", "gpt-other"]); expect(b).toBe(a);
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0]).toMatchObject({ url: `https://chatgpt.test/backend-api/codex/models?client_version=${CODEX_CLIENT_VERSION}`, redirect: "manual", headers: { authorization: `Bearer ${"x".repeat(40)}`, "chatgpt-account-id": "acct-1" } });
    s.advance(9 * 60_000); await s.read(); expect(s.calls).toHaveLength(1);
    s.as("acct-2"); await s.read(); expect(s.calls).toHaveLength(2); // another account: its own list
    s.advance(11 * 60_000); await s.read(); expect(s.calls).toHaveLength(3);
  });
  it("signed out: no request and no list", async () => {
    const s = setup(() => Response.json(listed("gpt-6-luna")));
    s.signOut();
    expect(await s.read()).toBeUndefined();
    expect(s.calls).toHaveLength(0);
  });
  it("a refusal, a redirect, a network error, an oversized or malformed answer: no list, retried after a minute", async () => {
    for (const answer of [
      () => new Response("no", { status: 401 }),
      () => new Response(null, { status: 302, headers: { location: "https://evil.test/" } }),
      () => { throw new Error("offline"); },
      () => new Response("x".repeat(1024 * 1024 + 1)),
      () => new Response("{not json"),
      () => Response.json({ data: [] }),
    ]) {
      const s = setup(answer);
      expect(await s.read()).toBeUndefined();
      await s.read(); expect(s.calls).toHaveLength(1);
      s.advance(61_000); await s.read(); expect(s.calls).toHaveLength(2);
    }
  });
});

let dir = ""; let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

async function boot() {
  dir = mkdtempSync(join(tmpdir(), "orcie-acct-models-"));
  const providers = createProviderRegistry();
  const claude = new FakeProvider("claude"); const openai = new FakeProvider("openai");
  providers.register(claude); providers.register(openai);
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude" });
  const { cookie, csrf } = await ownerSession(srv.url, dir, false);
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const group = async () => ((await (await call("GET", "/api/models")).json()) as { providers: Array<{ id: string; models: string[]; defaultModel: string }> }).providers.find((p) => p.id === "openai")!;
  const agent = async (id: string) => ((await (await call("GET", "/api/agents")).json()) as { agents: Array<{ id: string; name: string; model: string; dmId: string; role: string }> }).agents.find((a) => a.id === id || a.role === id);
  return { claude, openai, call, group, agent };
}
const code = async (r: Response) => [r.status, ((await r.json()) as { code?: string }).code];

describe("per-account models over HTTP", () => {
  it("GET /api/models, the hire and a model change use the account's list; an agent keeps a model its account dropped", async () => {
    const { openai, call, group, agent } = await boot();
    // Unknown list: the built-in one.
    expect(await group()).toMatchObject({ models: [...BUILT_IN], defaultModel: BUILT_IN[0] });
    openai.account = ["gpt-not-reviewed", "gpt-5.6-luna"];
    // D123: the whole account list is shown; a model openai-rules.ts hasn't checked is named, never the default.
    expect(await group()).toMatchObject({ models: ["gpt-not-reviewed", "gpt-5.6-luna"], defaultModel: "gpt-5.6-luna", unsupported: ["gpt-not-reviewed"] });
    // Hire: the default is the account's first supported one; a built-in model the account doesn't offer is refused,
    // and a listed but unchecked one gets the clear "not supported yet" refusal.
    expect(await code(await call("POST", "/api/agents", { name: "Ada", providerId: "openai", model: "gpt-6-luna" }))).toEqual([400, "model_not_for_provider"]);
    const notYet = await call("POST", "/api/agents", { name: "Ada", providerId: "openai", model: "gpt-not-reviewed" });
    expect(notYet.status).toBe(400);
    expect(await notYet.json()).toMatchObject({ code: "model_not_supported", error: expect.stringMatching(/gpt-not-reviewed isn't supported in Orcie yet.*Pick gpt-6-luna or gpt-5\.6-luna/) });
    const ada = (await (await call("POST", "/api/agents", { name: "Ada", providerId: "openai" })).json()) as { id: string; model: string };
    expect(ada.model).toBe("gpt-5.6-luna");
    // The account drops it: the agent keeps it, and a resources change that leaves the model as it is still goes through.
    openai.account = ["gpt-6-luna"];
    expect((await agent(ada.id))!.model).toBe("gpt-5.6-luna");
    expect((await call("PUT", `/api/agents/${ada.id}/resources`, { model: "gpt-5.6-luna", cpus: 1 })).status).toBe(200);
    expect((await call("PUT", `/api/agents/${ada.id}/resources`, { model: "gpt-6-luna" })).status).toBe(200);
    expect(await code(await call("PUT", `/api/agents/${ada.id}/resources`, { model: "gpt-5.6-luna" }))).toEqual([400, "model_not_for_provider"]);
    // A switch to a listed but unchecked model is refused the same way, before any turn runs.
    openai.account = ["gpt-6-luna", "gpt-not-reviewed"];
    expect(await code(await call("PUT", `/api/agents/${ada.id}/resources`, { model: "gpt-not-reviewed" }))).toEqual([400, "model_not_supported"]);
    expect((await agent(ada.id))!.model).toBe("gpt-6-luna");
    // Nothing checked in the account's list: it's still shown, all marked, and a hire without a model is refused
    // as not supported (never silently put on an unchecked model).
    openai.account = ["gpt-elsewhere"];
    expect(await group()).toMatchObject({ models: ["gpt-elsewhere"], defaultModel: "gpt-elsewhere", unsupported: ["gpt-elsewhere"] });
    expect(await code(await call("POST", "/api/agents", { name: "Bea", providerId: "openai" }))).toEqual([400, "model_not_supported"]);
  });

  it("D123: retired ids stay hidden even when the account lists them; an agent already on an unchecked model gets a notice, no turn", async () => {
    const { claude, openai, call, group } = await boot();
    openai.account = ["gpt-5.5", "gpt-6-luna", "gpt-6-sol", "gpt-not-reviewed"];
    expect(await group()).toMatchObject({ models: ["gpt-6-luna", "gpt-not-reviewed"], unsupported: ["gpt-not-reviewed"] });
    expect(await code(await call("POST", "/api/agents", { name: "Ret", providerId: "openai", model: "gpt-6-sol" }))).toEqual([400, "model_not_for_provider"]);
    // Only retired ids listed: the built-in pair.
    openai.account = ["gpt-5.5"];
    expect((await group()).models).toEqual([...BUILT_IN]);
    // An agent stored on an unchecked model (from before D123, or a restore): a clear notice, and the provider is never asked.
    const old = srv!.store.createAgent({ name: "Old", providerId: "openai", model: "gpt-not-reviewed" });
    const before = openai.turnCount;
    await call("POST", `/api/conversations/${old.dmId}/messages`, { text: "hi", clientMessageId: "o1" });
    await srv!.idle();
    expect(openai.turnCount).toBe(before);
    const msgs = ((await (await call("GET", `/api/conversations/${old.dmId}/messages`)).json()) as { messages: Array<{ senderRole: string; text: string }> }).messages;
    expect(msgs.filter((m) => m.senderRole === "system").map((m) => m.text)).toContainEqual(expect.stringMatching(/^Old cannot answer: OpenAI's gpt-not-reviewed isn't supported in Orcie yet.*Change its model under Resources\.$/));
    void claude;
  });

  it("HR's hire_agent gets the account's default and the same refusal", async () => {
    const { claude, openai, call, agent } = await boot();
    openai.account = ["gpt-not-reviewed", "gpt-5.6-luna"];
    const hr = (await agent("hr"))!;
    claude.script([{ tools: [{ name: "hire_agent", args: { name: "Bo", providerId: "openai", model: "gpt-6-luna" } }, { name: "hire_agent", args: { name: "Cy", providerId: "openai" } }, { name: "hire_agent", args: { name: "Di", providerId: "openai", model: "gpt-not-reviewed" } }] }]);
    await call("POST", `/api/conversations/${hr.dmId}/messages`, { text: "hire Bo and Cy", clientMessageId: "h1" });
    await srv!.idle();
    const results = claude.turns.at(-1)!.toolResults;
    expect(results[0]).toMatchObject({ name: "hire_agent", ok: false, out: expect.stringMatching(/^model_not_for_provider: /) });
    expect(results[1]).toMatchObject({ name: "hire_agent", ok: true });
    const all = ((await (await call("GET", "/api/agents")).json()) as { agents: Array<{ name: string; model: string }> }).agents;
    expect(all.find((a) => a.name === "Bo")).toBeUndefined();
    expect(all.find((a) => a.name === "Cy")).toMatchObject({ model: "gpt-5.6-luna" });
  });
});
