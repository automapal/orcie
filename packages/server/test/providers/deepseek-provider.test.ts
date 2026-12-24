import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEEPSEEK_API, DEEPSEEK_KEY, deepseekRules, proxyModelCall, createModelLimiter } from "../../src/adapters/model-proxy.js";
import { cleanDeepSeekKey, deepseekProviderKeys } from "../../src/adapters/deepseek-provider.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { PROVIDERS, defaultModel } from "@orcie/contract";
import { usageCost } from "@orcie/contract";
import { RELAXED_BROWSER_PROVIDERS } from "../../src/domain/relaxed.js";
import { crossProviderModels } from "../../src/domain/provider-models.js";
import { providerCommand } from "../../src/cli/ops.js";

// D138: what a DeepSeek agent's model calls may do on the way out, and what the owner's key does and doesn't touch.
const KEY = "sk-" + "a1B2c3D4".repeat(4);
const msg = (o: Record<string, unknown> = {}) => new TextEncoder().encode(JSON.stringify({ model: "deepseek-flash", max_tokens: 100, messages: [{ role: "user", content: "hi" }], ...o })).buffer as ArrayBuffer;

describe("the provider's entry", () => {
  it("lists the two models, deepseek-chat first, as a fixed list; its calls are priced and it has the relaxed browser like OpenRouter", () => {
    expect(PROVIDERS["deepseek"]).toEqual({ name: "DeepSeek", models: ["deepseek-flash", "deepseek-v4-pro"], retired: ["deepseek-chat", "deepseek-reasoner"] });
    expect(defaultModel("deepseek")).toBe("deepseek-flash");
    expect(usageCost("deepseek", "deepseek-flash", 1_000_000, 1_000_000)).toBeGreaterThan(0);
    expect(usageCost("deepseek", "deepseek-v4-pro", 1000, 1000)).toBeGreaterThan(0);
    expect(usageCost("deepseek", "other", 1000, 1000)).toBeNull();
    expect(RELAXED_BROWSER_PROVIDERS).toContain("deepseek");
  });
});

describe("the first release's model names", () => {
  it("an agent still on deepseek-chat or deepseek-reasoner moves to deepseek-flash at start-up (DeepSeek's Anthropic API answers 400 to them)", () => {
    const moves = crossProviderModels([{ id: "a1", providerId: "deepseek", model: "deepseek-chat" }, { id: "a2", providerId: "deepseek", model: "deepseek-reasoner" }, { id: "a3", providerId: "deepseek", model: "deepseek-v4-pro" }]);
    expect(moves).toEqual([{ agentId: "a1", from: "deepseek-chat", to: "deepseek-flash", retired: true }, { agentId: "a2", from: "deepseek-reasoner", to: "deepseek-flash", retired: true }]);
  });
});

describe("deepseekRules", () => {
  const r = deepseekRules("https://ds.test/anthropic");
  it("defaults to DeepSeek's Anthropic-compatible host", () => { expect(DEEPSEEK_API).toBe("https://api.deepseek.com/anthropic"); expect(deepseekRules().upstream("/v1/messages", {}, KEY)).toMatchObject({ url: "https://api.deepseek.com/anthropic/v1/messages" }); });
  it("allows only POST /v1/messages", () => {
    expect(r.allowed("POST", "/v1/messages")).toBe(true);
    expect(r.allowed("POST", "/v1/messages?beta=true")).toBe(true);
    for (const [m, p] of [["GET", "/v1/messages"], ["POST", "/v1/messages/count_tokens"], ["GET", "/v1/models"], ["POST", "/chat/completions"], ["POST", "/v1/messages/../user/balance"]] as const) expect(r.allowed(m, p), `${m} ${p}`).toBe(false);
  });
  it("locks the model to the hired one", () => {
    expect(r.bodyRefusal("deepseek-flash", msg(), false, "/v1/messages")).toBeUndefined();
    expect(r.bodyRefusal("deepseek-flash", msg({ model: "deepseek-v4-pro" }), false, "/v1/messages")).toMatch(/not this agent's model/);
    expect(r.bodyRefusal("deepseek-flash", msg({ model: "claude-haiku-4-5" }), false, "/v1/messages")).toMatch(/not this agent's model/);
  });
  it("sends the owner's key as the bearer and none of the container's credential headers", () => {
    const u = r.upstream("/v1/messages", { "x-api-key": "tunnel-key", authorization: "Bearer tunnel", "content-type": "application/json", "anthropic-version": "2023-06-01" }, KEY);
    expect(u).toEqual({ url: "https://ds.test/anthropic/v1/messages", headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json", "anthropic-version": "2023-06-01" } });
  });
  it("refuses a stored value that isn't a DeepSeek key rather than send it (an OpenRouter key too)", () => {
    for (const bad of ["sk-or-v1-" + "a".repeat(30) + "-", "sk-short", "sk-" + "a".repeat(30) + "\r\nx: y", "sk-ant-oat01-" + "x".repeat(30), ""]) expect(r.upstream("/v1/messages", {}, bad), bad).toEqual({ refused: expect.stringMatching(/DeepSeek key/) });
  });
});

describe("the call through proxyModelCall", () => {
  it("reaches the fake DeepSeek with the owner's key, and the tunnel's key never leaves", async () => {
    const seen: { url: string; auth: string | null; xkey: string | null }[] = [];
    const doFetch = (async (u: string | URL | Request, init?: RequestInit) => {
      const url = String(u);
      if (url.startsWith("http://agent/modelbody/")) return new Response(msg(), { status: 200 });
      if (url.startsWith("http://agent/modelresponse/")) return new Response(null, { status: 204 });
      const h = new Headers(init?.headers);
      seen.push({ url, auth: h.get("authorization"), xkey: h.get("x-api-key") });
      return new Response('{"ok":true}', { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    await proxyModelCall({ fetch: doFetch, base: "http://agent", agentToken: "t", agentId: "a1", hiredModel: "deepseek-flash", webAllowed: () => false, credential: () => KEY, rules: deepseekRules("https://ds.test/anthropic"), limiter: createModelLimiter() },
      { id: "0123456789abcdef01234567", provider: "anthropic", method: "POST", path: "/v1/messages", headers: { "x-api-key": "tunnel-key" }, length: 10 }, new AbortController().signal);
    expect(seen).toEqual([{ url: "https://ds.test/anthropic/v1/messages", auth: `Bearer ${KEY}`, xkey: null }]);
  });
});

describe("the key", () => {
  it("is accepted only in DeepSeek's shape, whitespace removed; stored, removed, never shown as a kind", () => {
    expect(cleanDeepSeekKey(` ${KEY}\n`)).toBe(KEY);
    for (const bad of ["", "sk-or-v1-" + "a".repeat(30) + "-", "sk-" + "a".repeat(10), "sk-" + "a".repeat(48), "sk-" + "a".repeat(30) + "!", "pk-" + "a".repeat(30)]) expect(cleanDeepSeekKey(bad), bad).toBeUndefined();
    expect(DEEPSEEK_KEY.test(KEY)).toBe(true);
    const dir = mkdtempSync(join(tmpdir(), "orcie-ds-"));
    try {
      const creds = openFileCredentials(dir, "default");
      const k = deepseekProviderKeys(creds);
      k.paste(k.check(KEY)!);
      expect(creds.get("provider", "deepseek")).toBe(KEY);
      expect(k.kind()).toBeUndefined();
      expect(k.remove()).toBe(true);
      expect(creds.get("provider", "deepseek")).toBeUndefined();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("orcie provider … deepseek", () => {
  const mk = (signInDeepSeek?: () => Promise<void>) => {
    const dir = mkdtempSync(join(tmpdir(), "orcie-dsc-"));
    const logs: string[] = [];
    const credentials = openFileCredentials(dir, "default");
    const deps = { log: (l: string) => logs.push(l), credentials, confirm: async () => true, ...(signInDeepSeek ? { signInDeepSeek } : {}) } as unknown as Parameters<typeof providerCommand>[0];
    return { deps, logs, credentials, done: () => rmSync(dir, { recursive: true, force: true }) };
  };
  it("signin goes through the dependency (never argv); a refused key says so; remove signs out; unavailable is plain", async () => {
    const w = mk(); w.credentials.put("provider", "deepseek", KEY);
    const ok = mk(async () => undefined);
    expect(await providerCommand(ok.deps, ["signin", "deepseek"])).toBe(0);
    expect(ok.logs.at(-1)).toMatch(/DeepSeek is signed in/);
    const bad = mk(async () => { throw new Error("that is not a DeepSeek key; nothing was saved"); });
    expect(await providerCommand(bad.deps, ["signin", "deepseek"])).toBe(1);
    expect(bad.logs.at(-1)).toMatch(/Sign-in failed: that is not a DeepSeek key/);
    expect(await providerCommand(w.deps, ["signin", "deepseek"])).toBe(1);
    expect(w.logs.at(-1)).toMatch(/not available/);
    expect(await providerCommand(w.deps, ["remove", "deepseek"])).toBe(0);
    expect(w.credentials.get("provider", "deepseek")).toBeUndefined();
    for (const x of [w, ok, bad]) x.done();
  });
});
