import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openFileCredentials } from "../src/adapters/file-credentials.js";
import { FakeRuntime } from "../src/adapters/fake-runtime.js";
import { createOpenAIProvider, openaiKind, saveOpenAIKey } from "../src/adapters/openai-provider.js";

const KEY = "sk-proj-0123456789abcdefghijklmn";
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function creds() { const d = mkdtempSync(join(tmpdir(), "oai-")); dirs.push(d); return openFileCredentials(d, "ws"); }
function fakeOpenAI(status: number | "down") {
  const calls: Array<{ url: string; auth: string | null; redirect?: string }> = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), auth: new Headers(init?.headers).get("authorization"), ...(init?.redirect ? { redirect: init.redirect } : {}) });
    if (status === "down") throw new TypeError("fetch failed");
    return new Response("{}", { status, ...(status === 307 ? { headers: { location: "http://evil.example" } } : {}) });
  }) as typeof fetch;
  return { f, calls };
}

describe("OpenAI API-key sign-in (plan row P)", () => {
  it("checks the key with one GET /v1/models, then stores it as an api_key credential", async () => {
    const c = creds(); const o = fakeOpenAI(200);
    expect(await saveOpenAIKey(c, KEY, o.f, "http://api.fake")).toEqual({ ok: true });
    expect(o.calls).toEqual([{ url: "http://api.fake/v1/models", auth: `Bearer ${KEY}`, redirect: "manual" }]);
    expect(JSON.parse(c.get("provider", "openai")!)).toEqual({ kind: "api_key", key: KEY });
    expect(openaiKind(c)).toBe("api_key");
  });
  it("a badly formed key is bad_key and is sent nowhere", async () => {
    for (const k of [undefined, 5, "", "sk-short", "pk-0123456789abcdefghijklmn", `${KEY} `, `${KEY}\n`]) {
      const c = creds(); const o = fakeOpenAI(200);
      expect(await saveOpenAIKey(c, k, o.f), String(k)).toEqual({ ok: false, code: "bad_key" });
      expect(o.calls).toEqual([]); expect(c.get("provider", "openai")).toBeUndefined();
    }
  });
  it("rejected is bad_key, unreachable/error/redirect is provider_unreachable; nothing stored", async () => {
    for (const [st, code] of [[401, "bad_key"], [403, "bad_key"], [500, "provider_unreachable"], [307, "provider_unreachable"], ["down", "provider_unreachable"]] as const) {
      const c = creds(); const o = fakeOpenAI(st);
      expect(await saveOpenAIKey(c, KEY, o.f), String(st)).toEqual({ ok: false, code });
      expect(o.calls).toHaveLength(1); expect(c.get("provider", "openai")).toBeUndefined();
    }
  });
  it("checkLogin: ok with a stored key; missing with none, a broken one, or a ChatGPT login while that route is off", async () => {
    const c = creds();
    const p = (allowChatGPT = false) => createOpenAIProvider({ runtime: new FakeRuntime(), credentials: c, agentToken: () => "t", allowChatGPT });
    expect(await p().checkLogin()).toBe("missing");
    c.put("provider", "openai", "not json"); expect(await p().checkLogin()).toBe("missing");
    c.put("provider", "openai", JSON.stringify({ kind: "api_key", key: KEY })); expect(await p().checkLogin()).toBe("ok");
    c.put("provider", "openai", JSON.stringify({ kind: "chatgpt", accessToken: "eyJ0123456789abcdefghijkl", accountId: "acct_1" }));
    expect(await p().checkLogin()).toBe("missing");
    expect(await p(true).checkLogin()).toBe("ok");
  });
  it("setup's signIn stores only a key OpenAI accepts, and never echoes it in an error", async () => {
    const c = creds();
    const bad = createOpenAIProvider({ runtime: new FakeRuntime(), credentials: c, agentToken: () => "t", fetch: fakeOpenAI(401).f, askKey: async () => KEY });
    await expect(bad.signIn()).rejects.toThrow(/did not accept/);
    await bad.signIn().catch((e: Error) => expect(e.message).not.toContain(KEY));
    expect(c.get("provider", "openai")).toBeUndefined();
    const good = createOpenAIProvider({ runtime: new FakeRuntime(), credentials: c, agentToken: () => "t", fetch: fakeOpenAI(200).f, askKey: async () => ` ${KEY}\n` });
    await good.signIn(); expect(await good.checkLogin()).toBe("ok");
  });
});
