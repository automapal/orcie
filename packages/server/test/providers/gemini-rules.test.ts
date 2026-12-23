import { describe, expect, it } from "vitest";
import { allowedGemini, geminiBodyRefusal, geminiRules, parseGeminiPath, parseGoogleCredential, unwrapCodeAssistLine, wrapForCodeAssist } from "../../src/adapters/gemini-rules.js";
import { createModelLimiter, proxyModelCall } from "../../src/adapters/model-proxy.js";

const buf = (o: unknown) => { const b = new TextEncoder().encode(JSON.stringify(o)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; };
const CRED = JSON.stringify({ kind: "google", accessToken: "ya29.REAL-GOOGLE-ACCESS-TOKEN-abcdefghijk", refreshToken: "1//REAL-REFRESH-TOKEN-abcdefghijklmnop", projectId: "proj-1" });
const STREAM = "/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse";
const BODY = { contents: [{ role: "user", parts: [{ text: "hi" }] }], systemInstruction: { parts: [{ text: "You are Ann." }] }, tools: [{ functionDeclarations: [{ name: "mcp_orcie_exec" }] }], generationConfig: { temperature: 1 } };

describe("what a Gemini agent may send (D103, allow-lists)", () => {
  it("allows only the CLI's generate and count calls on the provider's models", () => {
    expect(allowedGemini("POST", STREAM)).toBe(true);
    expect(allowedGemini("POST", "/v1beta/models/gemini-2.5-pro:generateContent")).toBe(true);
    expect(allowedGemini("POST", "/v1beta/models/gemini-2.5-pro:countTokens")).toBe(true);
    for (const [m, p] of [["GET", STREAM], ["POST", "/v1beta/models/gpt-6-luna:generateContent"], ["POST", "/v1beta/models/gemini-2.5-pro:embedContent"], ["POST", "/v1beta/files"], ["POST", "/v1beta/cachedContents"], ["POST", "/upload/v1beta/files"], ["POST", "/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse&key=x"]] as const)
      expect(allowedGemini(m, p), `${m} ${p}`).toBe(false);
    expect(parseGeminiPath(STREAM)).toEqual({ model: "gemini-2.5-pro", method: "streamGenerateContent" });
  });
  it("accepts the CLI's request and refuses provider-side tools, file ids, stored state and a model other than the hired one", () => {
    expect(geminiBodyRefusal("gemini-2.5-pro", STREAM, buf(BODY))).toBeUndefined();
    const bad: Array<[string, unknown]> = [
      ["googleSearch", { ...BODY, tools: [{ googleSearch: {} }] }], ["codeExecution", { ...BODY, tools: [{ codeExecution: {} }] }], ["urlContext", { ...BODY, tools: [{ urlContext: {} }] }],
      ["fileData", { ...BODY, contents: [{ role: "user", parts: [{ fileData: { fileUri: "https://x.test/a" } }] }] }],
      ["non-image inline", { ...BODY, contents: [{ role: "user", parts: [{ inlineData: { mimeType: "application/pdf", data: "AA" } }] }] }],
      ["cachedContent", { ...BODY, cachedContent: "cachedContents/1" }], ["labels", { ...BODY, labels: { a: "b" } }],
      ["generationConfig field", { ...BODY, generationConfig: { responseModalities: ["IMAGE"] } }],
    ];
    for (const [name, b] of bad) expect(geminiBodyRefusal("gemini-2.5-pro", STREAM, buf(b)), name).toMatch(/not allowed|must be/);
    expect(geminiBodyRefusal("gemini-2.5-flash", STREAM, buf(BODY))).toMatch(/hired/);
    expect(geminiBodyRefusal("gemini-2.5-pro", STREAM, new TextEncoder().encode("nope").buffer as ArrayBuffer)).toMatch(/JSON/);
  });
});

describe("the account's call (D103: the real token never leaves the server)", () => {
  it("wraps the call as Code Assist does, unwraps the answer, and sends the account's token only to the Code Assist host", () => {
    const wrapped = JSON.parse(new TextDecoder().decode(wrapForCodeAssist(STREAM, buf(BODY), "proj-1", "pid-1")));
    expect(wrapped).toEqual({ model: "gemini-2.5-pro", project: "proj-1", user_prompt_id: "pid-1", request: BODY });
    expect(unwrapCodeAssistLine('data: {"response":{"candidates":[{"x":1}]},"traceId":"t"}')).toBe('data: {"candidates":[{"x":1}]}');
    expect(unwrapCodeAssistLine("")).toBe("");
    const r = geminiRules({ base: "https://ca.test" });
    const up = r.upstream(STREAM, { "content-type": "application/json", "x-goog-api-key": "turnkey", "user-agent": "GeminiCLI" }, CRED);
    expect(up).toEqual({ url: "https://ca.test/v1internal:streamGenerateContent?alt=sse", headers: { "content-type": "application/json", authorization: "Bearer ya29.REAL-GOOGLE-ACCESS-TOKEN-abcdefghijk" } });
    expect(r.upstream(STREAM, {}, "not a credential")).toEqual({ refused: expect.stringContaining("sign in again") });
    expect(parseGoogleCredential(JSON.stringify({ kind: "chatgpt", accessToken: "x".repeat(30), projectId: "p" }))).toBeUndefined();
  });

  it("through proxyModelCall: a tunnelled call reaches the fake Code Assist wrapped, with the real token, and the container gets the unwrapped stream", async () => {
    const up: Array<{ url: string; auth: string | null; body: string }> = [];
    let answered = "";
    const ID = "0123456789abcdef01234567";
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      if (url.endsWith(`/modelbody/${ID}`)) return new Response(JSON.stringify(BODY));
      if (url.endsWith(`/modelresponse/${ID}`)) { answered = await new Response(init?.body as BodyInit).text(); return new Response("ok"); }
      up.push({ url, auth: new Headers(init?.headers).get("authorization"), body: new TextDecoder().decode(init?.body as ArrayBuffer) });
      return new Response('data: {"response":{"candidates":[{"content":{"parts":[{"text":"hi"}]}}]},"traceId":"t"}\n\n', { headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    await proxyModelCall({ fetch: fakeFetch, base: "http://agent.test", agentToken: "tok", agentId: "a1", hiredModel: "gemini-2.5-pro", webAllowed: () => false, credential: () => CRED, rules: geminiRules({ base: "https://ca.test", promptId: () => "pid-1" }), limiter: createModelLimiter() },
      { id: ID, provider: "gemini", method: "POST", path: STREAM, headers: { "x-goog-api-key": "turnkey" } }, new AbortController().signal);
    expect(up).toHaveLength(1);
    expect(up[0]!.url).toBe("https://ca.test/v1internal:streamGenerateContent?alt=sse");
    expect(up[0]!.auth).toBe("Bearer ya29.REAL-GOOGLE-ACCESS-TOKEN-abcdefghijk");
    expect(JSON.parse(up[0]!.body)).toMatchObject({ model: "gemini-2.5-pro", project: "proj-1", user_prompt_id: "pid-1", request: { contents: BODY.contents } });
    expect(answered).toContain('data: {"candidates"');
    expect(answered).not.toContain("traceId");
    expect(answered).not.toContain("REAL-GOOGLE"); // nothing of the credential reaches the container's answer
  });
  it("refuses a call for another provider, and a Gemini call from an agent hired on another model, before anything leaves", async () => {
    const calls: string[] = [];
    const ID = "0123456789abcdef01234567";
    const fakeFetch = (async (url: string) => { calls.push(url); return url.endsWith(`/modelbody/${ID}`) ? new Response(JSON.stringify(BODY)) : new Response("ok"); }) as unknown as typeof fetch;
    const deps = (hired: string) => ({ fetch: fakeFetch, base: "http://agent.test", agentToken: "tok", agentId: "a1", hiredModel: hired, webAllowed: () => false, credential: () => CRED, rules: geminiRules({ base: "https://ca.test" }), limiter: createModelLimiter() });
    await proxyModelCall(deps("gemini-2.5-pro"), { id: ID, provider: "openai", method: "POST", path: STREAM }, new AbortController().signal);
    await proxyModelCall(deps("gemini-2.5-flash"), { id: ID, provider: "gemini", method: "POST", path: STREAM }, new AbortController().signal);
    expect(calls.some((u) => u.startsWith("https://ca.test"))).toBe(false);
  });
});
