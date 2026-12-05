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

const KEY = "sk-proj-0123456789abcdefghijklmn";
let srv: RunningServer; let dir: string; let s: { cookie: string; csrf: string };
let openai: number | "down" = 200; const upstream: string[] = [];
const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
  upstream.push(`${String(url)} ${new Headers(init?.headers).get("authorization") ?? ""}`);
  if (openai === "down") throw new TypeError("fetch failed");
  return new Response("{}", { status: openai });
}) as typeof fetch;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pk-"));
  const credentials = openFileCredentials(dir, "default");
  const reg = createProviderRegistry();
  reg.register(new FakeProvider());
  reg.register(createOpenAIProvider({ runtime: new FakeRuntime(), credentials, agentToken: () => undefined }));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers: reg, credentials, providerKeys: { openai: openaiProviderKeys(credentials, fakeFetch, "http://api.fake") } });
  const tok = readFileSync(join(dir, "service-token"), "utf8").trim();
  const l = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tok}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (l.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  s = { cookie, csrf: ((await (await fetch(`${srv.url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string }).csrfToken };
});
afterAll(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); });

const call = (method: string, path: string, body?: unknown, auth = true, csrf = true) => fetch(`${srv.url}${path}`, {
  method, headers: { "content-type": "application/json", ...(auth ? { cookie: s.cookie } : {}), ...(csrf ? { "x-csrf-token": s.csrf } : {}) },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
const list = async () => ((await (await call("GET", "/api/providers")).json()) as { providers: unknown[] }).providers;
const auditText = () => readdirSync(dir, { recursive: true }).map((f) => { try { return readFileSync(join(dir, String(f))).toString("latin1"); } catch { return ""; } }).join("\n");

describe("PUT/DELETE /api/providers/:id (P1, plan row P)", () => {
  it("owner only, with the CSRF token", async () => {
    expect((await call("PUT", "/api/providers/openai", { apiKey: KEY }, false, false)).status).toBe(401);
    expect((await call("PUT", "/api/providers/openai", { apiKey: KEY }, true, false)).status).toBe(403);
    expect(upstream).toEqual([]);
  });
  it("unknown provider is 404; Claude-like providers sign in elsewhere", async () => {
    expect(await (await call("PUT", "/api/providers/nope", { apiKey: KEY })).json()).toMatchObject({ code: "provider_unknown" });
    const r = await call("PUT", "/api/providers/fake", { apiKey: KEY });
    expect(r.status).toBe(400); expect(await r.json()).toMatchObject({ code: "sign_in_not_here" });
    expect(upstream).toEqual([]);
  });
  it("a badly formed key or body is bad_key and goes nowhere", async () => {
    for (const b of [{ apiKey: "short" }, { apiKey: KEY, extra: 1 }, { key: KEY }, [KEY], "x"]) {
      const r = await call("PUT", "/api/providers/openai", b);
      expect(r.status, JSON.stringify(b)).toBe(400); expect(await r.json()).toMatchObject({ code: "bad_key" });
    }
    expect(upstream).toEqual([]);
  });
  it("rejected is 400 bad_key, unreachable is 502; nothing stored either way", async () => {
    openai = 401; let r = await call("PUT", "/api/providers/openai", { apiKey: KEY });
    expect(r.status).toBe(400); expect(await r.json()).toMatchObject({ code: "bad_key" });
    openai = "down"; r = await call("PUT", "/api/providers/openai", { apiKey: KEY });
    expect(r.status).toBe(502); expect(await r.json()).toMatchObject({ code: "provider_unreachable" });
    expect(await list()).toContainEqual({ id: "openai", signedIn: false });
  });
  it("saves a key OpenAI accepts: one GET /v1/models; the key is in no response and no audit row", async () => {
    upstream.length = 0; openai = 200;
    const r = await call("PUT", "/api/providers/openai", { apiKey: KEY });
    const text = await r.text();
    expect(r.status).toBe(200);
    expect(JSON.parse(text)).toEqual({ id: "openai", signedIn: true, kind: "api_key" });
    expect(text).not.toContain("sk-");
    expect(upstream).toEqual([`http://api.fake/v1/models Bearer ${KEY}`]);
    const l = await list();
    expect(l).toContainEqual({ id: "openai", signedIn: true, kind: "api_key" });
    expect(JSON.stringify(l)).not.toContain("sk-");
    const audit = await (await call("GET", "/api/audit")).text();
    expect(audit).not.toContain(KEY.slice(8));
  });
  it("DELETE signs out: 204, the key is gone, the provider shows signed out", async () => {
    const r = await call("DELETE", "/api/providers/openai");
    expect(r.status).toBe(204);
    expect(await list()).toContainEqual({ id: "openai", signedIn: false });
    expect(auditText()).not.toContain(KEY.slice(8));
  });
});

// Plan row P (a3e33cf): a provider key decides where every Codex agent's conversation goes, so PUT and DELETE need the same check
// as pairing: 2FA set up and passed. A server of its own, so the cases above keep their order. QA, it.fails until the routes check it.
describe("PUT/DELETE /api/providers/:id need 2FA set up and passed (plan row P)", () => {
  let srv2: RunningServer; let dir2: string; const up2: string[] = [];
  let keys: ReturnType<typeof openaiProviderKeys>;
  const ok = (async (url: string | URL | Request) => { up2.push(String(url)); return new Response("{}", { status: 200 }); }) as typeof fetch;
  beforeAll(async () => {
    dir2 = mkdtempSync(join(tmpdir(), "pk2fa-"));
    const credentials = openFileCredentials(dir2, "default");
    const reg = createProviderRegistry();
    reg.register(createOpenAIProvider({ runtime: new FakeRuntime(), credentials, agentToken: () => undefined }));
    keys = openaiProviderKeys(credentials, ok, "http://api.fake");
    srv2 = await startServer({ port: 0, dataDir: dir2, testLogin: true, providers: reg, credentials, providerKeys: { openai: keys } });
  });
  afterAll(async () => { await srv2.stop(); rmSync(dir2, { recursive: true, force: true }); });
  const call2 = (who: { cookie: string; csrf: string }, method: string, body?: unknown) => fetch(`${srv2.url}/api/providers/openai`, {
    method, headers: { "content-type": "application/json", cookie: who.cookie, "x-csrf-token": who.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const state = async (who: { cookie: string; csrf: string }) => ((await (await fetch(`${srv2.url}/api/providers`, { headers: { cookie: who.cookie } })).json()) as { providers: { id: string; signedIn: boolean }[] }).providers.find((p) => p.id === "openai");

  it.fails("an owner without 2FA set up gets 403 2fa_required: nothing stored, nothing removed, no call to OpenAI", async () => {
    const plain = await ownerSession(srv2.url, dir2, false);
    const put = await call2(plain, "PUT", { apiKey: KEY });
    expect(put.status).toBe(403); expect(await put.json()).toMatchObject({ code: "2fa_required" });
    expect(up2).toEqual([]);
    expect(await state(plain)).toMatchObject({ signedIn: false });
    await keys.save(KEY); up2.length = 0; // a key saved by `orcie setup` on the machine
    const del = await call2(plain, "DELETE");
    expect(del.status).toBe(403); expect(await del.json()).toMatchObject({ code: "2fa_required" });
    expect(await state(plain)).toMatchObject({ signedIn: true });
  });
  it("with 2FA set up, a session that has not passed it is refused; one that passed may save and remove the key", async () => {
    await keys.remove(); up2.length = 0;
    const passed = await ownerSession(srv2.url, dir2, true);
    const notPassed = await ownerSession(srv2.url, dir2, false);
    expect((await call2(notPassed, "PUT", { apiKey: KEY })).status).toBe(403);
    expect(up2).toEqual([]);
    expect(await state(passed)).toMatchObject({ signedIn: false });
    const put = await call2(passed, "PUT", { apiKey: KEY });
    expect(put.status).toBe(200); expect(up2).toEqual(["http://api.fake/v1/models"]);
    expect((await call2(notPassed, "DELETE")).status).toBe(403);
    expect(await state(passed)).toMatchObject({ signedIn: true });
    expect((await call2(passed, "DELETE")).status).toBe(204);
    expect(await state(passed)).toMatchObject({ signedIn: false });
  });
});
