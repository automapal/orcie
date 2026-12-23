import { describe, expect, it } from "vitest";
import { OPENROUTER_KEY, openrouterRules, proxyModelCall, createModelLimiter } from "../../src/adapters/model-proxy.js";
import { cleanOpenRouterKey, openrouterProviderKeys } from "../../src/adapters/openrouter-provider.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// D112: what an OpenRouter agent's model calls may do on the way out, and what the owner's key does and doesn't touch.
const KEY = "sk-or-v1-" + "a1B2c3D4".repeat(5);
const msg = (o: Record<string, unknown> = {}) => new TextEncoder().encode(JSON.stringify({ model: "openai/gpt-5", max_tokens: 100, messages: [{ role: "user", content: "hi" }], ...o })).buffer as ArrayBuffer;

describe("openrouterRules", () => {
  const r = openrouterRules("https://or.test/api");
  it("allows only POST /v1/messages (Claude Code's own beta query too)", () => {
    expect(r.allowed("POST", "/v1/messages")).toBe(true);
    expect(r.allowed("POST", "/v1/messages?beta=true")).toBe(true);
    for (const [m, p] of [["GET", "/v1/messages"], ["POST", "/v1/messages/count_tokens"], ["GET", "/v1/models"], ["POST", "/v1/chat/completions"], ["POST", "/v1/messages/../keys"], ["POST", "/api/v1/auth/key"]] as const) expect(r.allowed(m, p), `${m} ${p}`).toBe(false);
  });
  it("locks the model to the hired one: no other OpenRouter model, no Claude family fallback", () => {
    expect(r.bodyRefusal("openai/gpt-5", msg(), false, "/v1/messages")).toBeUndefined();
    expect(r.bodyRefusal("openai/gpt-5", msg({ model: "anthropic/claude-opus-4" }), false, "/v1/messages")).toMatch(/not this agent's model/);
    expect(r.bodyRefusal("openai/gpt-5", msg({ model: "claude-haiku-4-5" }), false, "/v1/messages")).toMatch(/not this agent's model/);
    expect(r.bodyRefusal("openai/gpt-5", msg({ model: undefined }), false, "/v1/messages")).toMatch(/not this agent's model/);
    expect(r.bodyRefusal("openai/gpt-5", msg({ plugins: [{ id: "web" }] }), false, "/v1/messages")).toMatch(/not allowed/); // OpenRouter's own extras (plugins, route) are not in the CLI's body
  });
  it("sends the owner's key as the bearer on OpenRouter's host and nothing of the container's credential headers", () => {
    const u = r.upstream("/v1/messages", { "x-api-key": "tunnel-key", authorization: "Bearer tunnel", "anthropic-beta": "claude-code-20250219", "content-type": "application/json", "anthropic-version": "2023-06-01" }, KEY);
    expect(u).toEqual({ url: "https://or.test/api/v1/messages", headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json", "anthropic-version": "2023-06-01" } });
  });
  it("refuses a stored value that isn't an OpenRouter key rather than send it", () => {
    for (const bad of ["sk-ant-oat01-" + "x".repeat(30), "sk-or-v1-short", "sk-or-v1-" + "a".repeat(30) + "\r\nx: y", ""]) expect(r.upstream("/v1/messages", {}, bad)).toEqual({ refused: expect.any(String) });
  });
});

describe("the call through proxyModelCall", () => {
  it("reaches the fake OpenRouter with the owner's key, and the tunnel's key never leaves", async () => {
    const seen: { url: string; auth: string | null; xkey: string | null }[] = [];
    const replies: string[] = [];
    const doFetch = (async (u: string | URL | Request, init?: RequestInit) => {
      const url = String(u);
      if (url.startsWith("http://agent/modelbody/")) return new Response(msg(), { status: 200 });
      if (url.startsWith("http://agent/modelresponse/")) { replies.push(String((init?.headers as Record<string, string>)["x-orcie-status"])); return new Response(null, { status: 204 }); }
      const h = new Headers(init?.headers);
      seen.push({ url, auth: h.get("authorization"), xkey: h.get("x-api-key") });
      return new Response('{"ok":true}', { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    await proxyModelCall({ fetch: doFetch, base: "http://agent", agentToken: "t", agentId: "a1", hiredModel: "openai/gpt-5", webAllowed: () => false, credential: () => KEY, rules: openrouterRules("https://or.test/api"), limiter: createModelLimiter() },
      { id: "0123456789abcdef01234567", provider: "anthropic", method: "POST", path: "/v1/messages", headers: { "x-api-key": "tunnel-key" }, length: 10 }, new AbortController().signal);
    expect(seen).toEqual([{ url: "https://or.test/api/v1/messages", auth: `Bearer ${KEY}`, xkey: null }]);
    expect(replies).toEqual(["200"]);
  });
});

describe("the key", () => {
  it("is accepted only in OpenRouter's shape, whitespace removed", () => {
    expect(cleanOpenRouterKey(` ${KEY}\n`)).toBe(KEY);
    for (const bad of ["", "sk-ant-oat01-" + "x".repeat(30), "sk-or-" + "x".repeat(30), "sk-or-v1-short", "sk-or-v1-" + "a".repeat(30) + "!"]) expect(cleanOpenRouterKey(bad), bad).toBeUndefined();
    expect(OPENROUTER_KEY.test(KEY)).toBe(true);
  });
  it("is stored in the credential store, removed on sign-out, and the page's kind never shows it", () => {
    const dir = mkdtempSync(join(tmpdir(), "orcie-or-"));
    try {
      const creds = openFileCredentials(dir, "default");
      const k = openrouterProviderKeys(creds);
      k.paste(k.check(KEY)!);
      expect(creds.get("provider", "openrouter")).toBe(KEY);
      expect(k.kind()).toBeUndefined();
      expect(k.remove()).toBe(true);
      expect(creds.get("provider", "openrouter")).toBeUndefined();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
