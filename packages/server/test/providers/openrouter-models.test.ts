import { describe, expect, it } from "vitest";
import { openrouterModelsReader, parseOpenRouterModels } from "../../src/adapters/openrouter-models.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";

// D112: the picker lists OpenRouter's own models: the ones that take tools, with ids the agent can run.
const entry = (id: unknown, sp: unknown = ["tools", "temperature"]) => ({ id, supported_parameters: sp });
describe("parseOpenRouterModels", () => {
  it("keeps tool-capable models with runnable ids, once each, and nothing else", () => {
    expect(parseOpenRouterModels({ data: [entry("openai/gpt-5"), entry("x/y:free"), entry("x/y:free"), entry("no/tools", ["temperature"]), entry("no/params", null),
      entry("bad id"), entry("../etc/passwd"), entry("a".repeat(70)), entry(5), "junk", null] })).toEqual(["openai/gpt-5", "x/y:free"]);
  });
  it("is undefined for an answer that is not a list", () => { for (const b of [null, "x", {}, { data: "no" }]) expect(parseOpenRouterModels(b)).toBeUndefined(); });
  it("caps the list", () => { expect(parseOpenRouterModels({ data: Array.from({ length: 900 }, (_, i) => entry(`v/m${i}`)) })!.length).toBe(400); });
});
describe("openrouterModelsReader", () => {
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  it("reads the public list with no credential, caches it, retries a failure after a minute", async () => {
    let t = 0, calls = 0, fail = false; const seen: Array<Record<string, string>> = [];
    const r = openrouterModelsReader({ now: () => t, base: "https://or.test/api", fetch: (async (u: string, init: RequestInit) => { calls++; seen.push(init.headers as Record<string, string>); expect(u).toBe("https://or.test/api/v1/models"); return fail ? reply({}, 500) : reply({ data: [entry("a/b")] }); }) as unknown as typeof fetch });
    expect(await r()).toEqual(["a/b"]); expect(await r()).toEqual(["a/b"]); expect(calls).toBe(1);
    expect(Object.keys(seen[0]!)).toEqual(["accept"]); // no authorization, no key
    t = 11 * 60_000; fail = true; expect(await r()).toBeUndefined(); expect(calls).toBe(2);
    t += 30_000; expect(await r()).toBeUndefined(); expect(calls).toBe(2);
    t += 40_000; fail = false; expect(await r()).toEqual(["a/b"]);
  });
  it("is undefined for an empty or unreachable list", async () => {
    expect(await openrouterModelsReader({ fetch: (async () => reply({ data: [] })) as unknown as typeof fetch })()).toBeUndefined();
    expect(await openrouterModelsReader({ fetch: (async () => { throw new Error("down"); }) as unknown as typeof fetch })()).toBeUndefined();
  });
});
describe("the registry's list for OpenRouter", () => {
  it("is OpenRouter's whole list when known (not a narrowing of the built-in four), the built-in list when not; Codex's is its whole list too (D123)", async () => {
    const reg = createProviderRegistry(); const or = new FakeProvider("openrouter"); const oa = new FakeProvider("openai");
    reg.register(or); reg.register(oa);
    or.account = ["meta-llama/llama-3.3-70b-instruct", "openai/gpt-5"];
    expect(await reg.models("openrouter")).toEqual(["meta-llama/llama-3.3-70b-instruct", "openai/gpt-5"]);
    or.account = undefined;
    expect((await reg.models("openrouter"))[0]).toBe("anthropic/claude-sonnet-4.5");
    oa.account = ["gpt-6-luna", "something-new"];
    expect(await reg.models("openai")).toEqual(["gpt-6-luna", "something-new"]);
    oa.account = ["gpt-6-sol", "something-new", "gpt-5.5"];
    expect(await reg.models("openai")).toEqual(["something-new"]); // retired ids stay hidden
    oa.account = undefined;
    expect(await reg.models("openai")).toEqual(["gpt-6-luna", "gpt-5.6-luna", "gpt-6.3-astra"]); // the built-in list (#236 adds astra)
  });
});
