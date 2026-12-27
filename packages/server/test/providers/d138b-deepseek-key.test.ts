// D138b: the DeepSeek key pasted on the page. PUT / DELETE /api/providers/deepseek: owner, CSRF and two-step gated; the key is
// checked, stored, never returned, logged or audited, and the provider is signed in on the next check with no restart.
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { deepseekProviderKeys, DEEPSEEK_KEY_HINT } from "../../src/adapters/deepseek-provider.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { LAN_SECRET } from "../../src/domain/lan-routes.js";
import type { CredentialStore } from "../../src/ports.js";
import { ownerSession } from "../../test-support/browser-auth.js";

class StoreBackedDeepSeek extends FakeProvider {
  constructor(private readonly creds: CredentialStore) { super("deepseek"); }
  override async checkLogin() { return this.creds.get("provider", "deepseek") ? "ok" as const : "missing" as const; }
}

const CANARY = `sk-CANARY${"q7".repeat(15)}`; // sk- + 39 alphanumerics: inside the key shape
let dir = ""; let srv: RunningServer | undefined;
const logs: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); logs.length = 0; await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });

async function boot() {
  for (const m of ["log", "error", "warn", "info"] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(" ")); });
  dir = mkdtempSync(join(tmpdir(), "orcie-d138b-"));
  const credentials = openFileCredentials(dir, "default");
  const providers = createProviderRegistry(); providers.register(new StoreBackedDeepSeek(credentials)); 
  const claude = new FakeProvider("claude"); providers.register(claude);
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, credentials, hrProviderId: "claude", providerKeys: { deepseek: deepseekProviderKeys(credentials) } });
  const owner = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown, who: { cookie: string; csrf: string } | null = owner, raw?: string) => fetch(`${srv!.url}${path}`, {
    method, headers: { "content-type": "application/json", ...(who ? { cookie: who.cookie, "x-csrf-token": who.csrf } : {}) },
    ...(raw !== undefined ? { body: raw } : body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { credentials, owner, call };
}
const everywhereElse = () => readdirSync(dir, { recursive: true }).map(String).filter((f) => !f.startsWith("credentials")).map((f) => { try { return readFileSync(join(dir, f)).toString("latin1"); } catch { return ""; } }).join("\n");

describe("D138b DeepSeek key from the page", () => {
  it("stores a pasted key (whitespace removed), answers 204 with no body, and shows the provider signed in without ever returning the key", async () => {
    const { call, credentials } = await boot();
    const r = await call("PUT", "/api/providers/deepseek", { token: `${CANARY.slice(0, 20)}\n ${CANARY.slice(20)}\n` });
    expect(r.status).toBe(204);
    expect(await r.text()).toBe("");
    expect(credentials.get("provider", "deepseek")).toBe(CANARY);
    const list = await (await call("GET", "/api/providers")).text();
    expect(list).toContain("deepseek");
    expect(list).not.toContain(CANARY);
    expect(JSON.stringify(await (await call("GET", "/api/audit?limit=200")).json())).toMatch(/provider\.signed_in/);
    expect(JSON.stringify(await (await call("GET", "/api/audit?limit=200")).json())).not.toContain(CANARY);
    expect(logs.join("\n")).not.toContain(CANARY);
    expect(everywhereElse()).not.toContain(CANARY);
  });
  it("refuses a value that isn't a DeepSeek key (an OpenRouter or Claude key, too short, too long) with the hint, and stores nothing", async () => {
    const { call, credentials } = await boot();
    for (const t of ["", "sk-short", "sk-or-v1-" + "a".repeat(40), `sk-ant-oat01-${"a".repeat(40)}`, "sk-" + "a".repeat(48)]) {
      const r = await call("PUT", "/api/providers/deepseek", { token: t });
      expect(r.status, t).toBe(400);
      expect(await r.json()).toMatchObject({ code: "token_invalid", error: DEEPSEEK_KEY_HINT });
    }
    expect(credentials.get("provider", "deepseek")).toBeUndefined();
  });
  it("takes exactly {token}: extra keys, a non-string, bad JSON and a huge body are 400", async () => {
    const { call, credentials } = await boot();
    for (const body of [{ token: CANARY, extra: 1 }, { token: 5 }, { key: CANARY }, [CANARY]]) expect((await call("PUT", "/api/providers/deepseek", body)).status).toBe(400);
    expect((await call("PUT", "/api/providers/deepseek", undefined, undefined, "not json")).status).toBe(400);
    expect((await call("PUT", "/api/providers/deepseek", undefined, undefined, JSON.stringify({ token: CANARY + "a".repeat(20000) }))).status).toBe(400);
    expect(credentials.get("provider", "deepseek")).toBeUndefined();
  });
  it("needs the owner's session and CSRF; DELETE signs out and audits it", async () => {
    const { call, credentials, owner } = await boot();
    expect((await call("PUT", "/api/providers/deepseek", { token: CANARY }, null)).status).toBe(401);
    expect((await call("PUT", "/api/providers/deepseek", { token: CANARY }, { cookie: owner.cookie, csrf: "wrong" })).status).toBeGreaterThanOrEqual(400);
    expect(credentials.get("provider", "deepseek")).toBeUndefined();
    expect((await call("PUT", "/api/providers/deepseek", { token: CANARY })).status).toBe(204);
    expect((await call("DELETE", "/api/providers/deepseek")).status).toBe(204);
    expect(credentials.get("provider", "deepseek")).toBeUndefined();
    expect(JSON.stringify(await (await call("GET", "/api/audit?limit=200")).json())).toMatch(/provider\.signed_out/);
  });
  it("is a secret route on the home network: the key is never pasted over plain http", () => {
    expect(LAN_SECRET.has("PUT /api/providers/:id")).toBe(true);
  });
});
