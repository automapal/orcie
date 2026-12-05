// P1, request #7 (owner, 2026-12-05): OpenAI signs in only with the owner's ChatGPT account. The web starts the browser
// sign-in (POST /api/providers/openai/chatgpt); there is no API-key route.
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import { openFileCredentials } from "../src/adapters/file-credentials.js";
import { FakeRuntime } from "../src/adapters/fake-runtime.js";
import { FakeProvider } from "../src/adapters/fake-provider.js";
import { createOpenAIProvider, openaiProviderKeys } from "../src/adapters/openai-provider.js";
import { createProviderRegistry } from "../src/domain/provider-registry.js";
import { ownerSession } from "./browser-auth.js";

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const ACCESS = `eyJhbGciOiJub25lIn0.${b64({ exp: Math.floor(Date.now() / 1000) + 3600, "https://api.openai.com/auth": { chatgpt_account_id: "acct_123" } })}.sig0123456789`;
const REFRESH = "rt_secret_0123456789abcdef";
const issuerCalls: string[] = [];
const issuer = (async (url: string | URL | Request, init?: RequestInit) => {
  if (!String(url).startsWith("http://issuer.fake/")) return fetch(url, init);
  issuerCalls.push(String(url));
  return new Response(JSON.stringify({ access_token: ACCESS, refresh_token: REFRESH }), { status: 200 });
}) as typeof fetch;

let srv: RunningServer; let dir: string; let s: { cookie: string; csrf: string };
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pk-"));
  const credentials = openFileCredentials(dir, "default");
  const reg = createProviderRegistry();
  reg.register(new FakeProvider());
  reg.register(createOpenAIProvider({ runtime: new FakeRuntime(), credentials, agentToken: () => undefined }));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers: reg, credentials, providerKeys: { openai: openaiProviderKeys(credentials, { fetch: issuer, issuer: "http://issuer.fake", port: 0 }) } });
  s = await ownerSession(srv.url, dir, true); // 2FA set up and passed: the routes need it (a3e33cf)
});
afterAll(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); });

const call = (method: string, path: string, body?: unknown, who: { cookie: string; csrf: string } | null = s, csrf = true) => fetch(`${srv.url}${path}`, {
  method, headers: { "content-type": "application/json", ...(who ? { cookie: who.cookie } : {}), ...(who && csrf ? { "x-csrf-token": who.csrf } : {}) },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
const list = async () => ((await (await call("GET", "/api/providers")).json()) as { providers: unknown[] }).providers;
/** The database and log files (not the credential store, which is where the tokens belong). */
const dbText = () => readdirSync(dir, { recursive: true }).map(String).filter((f) => !f.startsWith("credentials")).map((f) => { try { return readFileSync(join(dir, f)).toString("latin1"); } catch { return ""; } }).join("\n");

async function finishInBrowser(url: string) {
  const q = new URL(url).searchParams;
  return fetch(`${q.get("redirect_uri")}?code=the-code&state=${q.get("state")}`);
}

describe("OpenAI sign-in from the web: ChatGPT only (request #7)", () => {
  it("owner only, with the CSRF token", async () => {
    expect((await call("POST", "/api/providers/openai/chatgpt", undefined, null)).status).toBe(401);
    expect((await call("POST", "/api/providers/openai/chatgpt", undefined, s, false)).status).toBe(403);
  });
  it("no API key: PUT is refused with sign_in_with_chatgpt and stores nothing", async () => {
    const r = await call("PUT", "/api/providers/openai", { apiKey: "sk-proj-0123456789abcdefghijklmn" });
    expect(r.status).toBe(400); expect(await r.json()).toMatchObject({ code: "sign_in_with_chatgpt" });
    expect(await list()).toContainEqual({ id: "openai", signedIn: false });
  });
  it("unknown provider is 404; Claude-like providers sign in elsewhere", async () => {
    expect(await (await call("POST", "/api/providers/nope/chatgpt")).json()).toMatchObject({ code: "provider_unknown" });
    const r = await call("POST", "/api/providers/fake/chatgpt");
    expect(r.status).toBe(400); expect(await r.json()).toMatchObject({ code: "sign_in_not_here" });
  });
  it("starts the browser sign-in; once finished, the provider shows signed in with ChatGPT; no token in any response, log or audit row", async () => {
    const r = await call("POST", "/api/providers/openai/chatgpt");
    expect(r.status).toBe(200);
    const { url } = await r.json() as { url: string };
    expect(url).toMatch(/^http:\/\/issuer\.fake\/oauth\/authorize\?/);
    expect(await list()).toContainEqual({ id: "openai", signedIn: false });
    expect((await finishInBrowser(url)).status).toBe(200);
    expect(issuerCalls).toEqual(["http://issuer.fake/oauth/token"]);
    const l = await list();
    expect(l).toContainEqual({ id: "openai", signedIn: true, kind: "chatgpt" });
    const audit = await (await call("GET", "/api/audit")).text();
    expect(audit).toContain("openai chatgpt");
    for (const text of [JSON.stringify(l), audit, dbText()]) { expect(text).not.toContain(REFRESH); expect(text).not.toContain(ACCESS.split(".")[1]!); }
  });
  it("DELETE signs out: 204, the provider shows signed out", async () => {
    expect((await call("DELETE", "/api/providers/openai")).status).toBe(204);
    expect(await list()).toContainEqual({ id: "openai", signedIn: false });
  });
});

describe("the ChatGPT sign-in and sign-out need 2FA set up and passed (plan row P)", () => {
  it("an owner without 2FA, or a session that hasn't passed it: 403 2fa_required; nothing started, nothing removed", async () => {
    issuerCalls.length = 0;
    const plain = await ownerSession(srv.url, dir, false);
    for (const [m, p] of [["POST", "/api/providers/openai/chatgpt"], ["DELETE", "/api/providers/openai"]] as const) {
      const r = await call(m, p, undefined, plain);
      expect(r.status, m).toBe(403);
      const j = await r.json() as { code?: string; error?: string };
      expect(j.code ?? j.error).toBe("2fa_required");
    }
    expect(issuerCalls).toEqual([]);
  });
});
