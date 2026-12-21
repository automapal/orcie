// #385: POST/GET /api/providers/:id/setup build a missing provider's image and report progress. [automapal-orcie-be]
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import { FakeProvider } from "../src/adapters/fake-provider.js";
import { createProviderRegistry } from "../src/domain/provider-registry.js";
import { base32Decode, codeAt } from "../src/domain/totp.js";
import { createProviderSetup } from "../src/domain/provider-setup.js";
import type { ProviderSetupView } from "@orcie/contract";

describe("setup state machine", () => {
  it("walks the steps, publishes each, ends ready", async () => {
    const seen: ProviderSetupView[] = [];
    const s = createProviderSetup({ run: async (_id, step) => { step(1); step(2); return { ok: true }; }, publish: (v) => seen.push(v) });
    expect(s.view("x").state).toBe("idle");
    s.start("x");
    await new Promise((r) => setTimeout(r, 10));
    expect(s.view("x")).toMatchObject({ state: "ready", percent: 100, steps: ["pull", "build", "bootstrap", "verify"] });
    expect(seen.map((v) => v.percent)).toEqual(expect.arrayContaining([0, 25, 50, 100]));
  });
  it("a failing or throwing run ends failed with a stable code", async () => {
    const a = createProviderSetup({ run: async () => ({ ok: false, error: "build_failed" }), publish: () => {} });
    a.start("x"); await new Promise((r) => setTimeout(r, 10));
    expect(a.view("x")).toMatchObject({ state: "failed", error: "build_failed" });
    const b = createProviderSetup({ run: async () => { throw new Error("secret detail"); }, publish: () => {} });
    b.start("x"); await new Promise((r) => setTimeout(r, 10));
    expect(JSON.stringify(b.view("x"))).not.toContain("secret detail");
    expect(b.view("x").state).toBe("failed");
  });
});

let srv: RunningServer; let dir: string; let cookie = ""; let csrf = "";
const post = (p: string) => fetch(`${srv.url}${p}`, { method: "POST", headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, body: "{}" });
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pset-"));
  const reg = createProviderRegistry(); reg.register(new FakeProvider());
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers: reg, notSetUp: ["gemini"], providerSetup: async (_id, step) => { step(1); step(2); return { ok: true }; } });
  const l = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
  cookie = (l.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  csrf = (await (await fetch(`${srv.url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string }).csrfToken;
  const h = { "content-type": "application/json", cookie, "x-csrf-token": csrf };
  const e = await (await fetch(`${srv.url}/api/2fa/enroll`, { method: "POST", headers: h, body: "{}" })).json() as { secret: string };
  const r = await fetch(`${srv.url}/api/2fa/confirm`, { method: "POST", headers: h, body: JSON.stringify({ code: codeAt(base32Decode(e.secret), Math.floor(Date.now() / 30_000)) }) });
  cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? cookie;
  csrf = (await (await fetch(`${srv.url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string }).csrfToken;
}, 60_000);
afterAll(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); });

describe("setup routes", () => {
  it("unknown provider is 404, a registered one is 409, idle GET reports idle", async () => {
    expect((await post("/api/providers/nope/setup")).status).toBe(404);
    expect((await post("/api/providers/fake/setup")).status).toBe(409);
    const g = await fetch(`${srv.url}/api/providers/gemini/setup`, { headers: { cookie } });
    expect(await g.json()).toMatchObject({ id: "gemini", state: "idle", step: 0, percent: 0 });
  });
  it("POST answers 202 and the build ends ready", async () => {
    const r = await post("/api/providers/gemini/setup");
    expect(r.status).toBe(202);
    await new Promise((x) => setTimeout(x, 100));
    const g = await (await fetch(`${srv.url}/api/providers/gemini/setup`, { headers: { cookie } })).json();
    expect(g).toMatchObject({ state: "ready", percent: 100 });
    expect((await post("/api/providers/gemini/setup")).status).toBe(409);
  });
  it("needs a session", async () => {
    expect((await fetch(`${srv.url}/api/providers/gemini/setup`)).status).toBeGreaterThanOrEqual(401);
  });
}, 60_000);
