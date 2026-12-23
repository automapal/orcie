// #385: POST/GET /api/providers/:id/setup and the provider-setup event. Author: automapal-orcie-be
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { createProviderSetup, plainError, type SetupReport } from "../../src/domain/provider-setup.js";
import { base32Decode, codeAt } from "../../src/domain/totp.js";
import type { ProviderSetupStatus } from "@orcie/contract";

describe("createProviderSetup (the state machine)", () => {
  const make = (build: (id: string, r: SetupReport) => Promise<void>) => {
    const events: ProviderSetupStatus[] = []; const audits: string[] = []; let builds = 0;
    const s = createProviderSetup({ buildable: () => ["gemini"], ready: (id) => id === "fake", build: (id, r) => { builds++; return build(id, r); }, publish: (_id, st) => events.push(st), audit: (k, id, d) => audits.push(`${k} ${id}${d ? ` ${d}` : ""}`) });
    return { s, events, audits, builds: () => builds };
  };
  it("is idle before a start, and a second start during a build starts nothing", async () => {
    let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
    const t = make(async () => { await gate; });
    expect(t.s.status("gemini")).toMatchObject({ state: "idle", steps: ["pull", "build", "bootstrap", "verify"], step: 0, percent: 0 });
    expect(t.s.start("gemini")!.state).toBe("building");
    expect(t.s.start("gemini")!.state).toBe("building");
    expect(t.builds()).toBe(1);
    release(); await t.s.settled("gemini");
    expect(t.s.status("gemini")).toMatchObject({ state: "ready", percent: 100, step: 3 });
    expect(t.s.start("gemini")!.state).toBe("ready");
    expect(t.builds()).toBe(1);
  });
  it("moves forward through each step and never back", async () => {
    const t = make(async (_id, report) => { report(0, 0.5); report(1, 0.2); report(0, 0.9); report(2); report(3, 0.5); });
    t.s.start("gemini"); await t.s.settled("gemini");
    const building = t.events.filter((e) => e.state === "building");
    const steps = building.map((e) => e.step);
    expect([...new Set(steps)]).toEqual([0, 1, 2, 3]);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    const pcts = building.map((e) => e.percent);
    expect(pcts).toEqual([...pcts].sort((a, b) => a - b));
    expect(Math.max(...pcts)).toBeLessThan(100);
    expect(t.events.at(-1)).toMatchObject({ state: "ready", percent: 100 });
    expect(t.audits).toEqual(["provider.setup_started gemini", "provider.setup_done gemini"]);
  });
  it("fails in plain words, then a retry builds again", async () => {
    let n = 0;
    const t = make(async (_id, report) => { report(1, 0.3); if (++n === 1) throw new Error("Error: no space left on device\n    at build (/app/x.js:1:1)\n    at run (/app/y.js:2:2)"); });
    t.s.start("gemini"); await t.s.settled("gemini");
    const f = t.s.status("gemini")!;
    expect(f).toMatchObject({ state: "failed", step: 1, error: "no space left on device", errorCode: "unknown" });
    expect(f.error).not.toMatch(/\bat \w|\/app\//);
    expect(t.s.start("gemini")!.state).toBe("building");
    await t.s.settled("gemini");
    expect(t.s.status("gemini")!.state).toBe("ready");
    expect(t.builds()).toBe(2);
    expect(t.audits.filter((a) => a.startsWith("provider.setup_failed"))).toEqual(["provider.setup_failed gemini no space left on device"]);
  });
  it("knows only listed or running providers", () => {
    const t = make(async () => {});
    expect(t.s.status("nope")).toBeUndefined();
    expect(t.s.start("nope")).toBeUndefined();
    expect(t.s.status("fake")!.state).toBe("ready");
    expect(t.builds()).toBe(0);
  });
  it("plainError never returns a stack or an empty text", () => {
    expect(plainError(new Error("boom"))).toBe("boom");
    expect(plainError(new Error("   \n  at x (y:1:1)"))).toMatch(/Try again/);
    expect(plainError(undefined)).toMatch(/Try again/);
  });
});

describe("the setup routes", () => {
  let srv: RunningServer; let dir: string; let cookie = ""; let csrf = ""; let release!: () => void; let calls = 0; let failNext = true;
  const call = (method: string, path: string) => fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(method === "GET" ? {} : { body: "{}" }) });
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "b385-"));
    const reg = createProviderRegistry(); reg.register(new FakeProvider());
    const gate = () => new Promise<void>((r) => { release = r; });
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers: reg, notSetUp: ["gemini"],
      buildProviderImage: async (_id, report) => { calls++; report(0, 1); report(1, 0.5); await gate(); if (failNext) { failNext = false; throw new Error("the image build failed: no network"); } } });
    const l = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
    cookie = (l.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    csrf = (await (await fetch(`${srv.url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string }).csrfToken;
    const h = { "content-type": "application/json", cookie, "x-csrf-token": csrf };
    const e = await (await fetch(`${srv.url}/api/2fa/enroll`, { method: "POST", headers: h, body: "{}" })).json() as { secret: string };
    const r = await fetch(`${srv.url}/api/2fa/confirm`, { method: "POST", headers: h, body: JSON.stringify({ code: codeAt(base32Decode(e.secret), Math.floor(Date.now() / 30_000)) }) });
    cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? cookie;
    csrf = (await (await fetch(`${srv.url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string }).csrfToken;
  });
  afterAll(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); });

  it("404 for an unknown provider, on both routes", async () => {
    expect((await call("GET", "/api/providers/nope/setup")).status).toBe(404);
    expect((await call("POST", "/api/providers/nope/setup")).status).toBe(404);
  });
  it("needs an owner session", async () => {
    const r = await fetch(`${srv.url}/api/providers/gemini/setup`);
    expect([401, 403, 404]).toContain(r.status);
  });
  it("start, a second POST during the build, a failure with its reason, a retry, the event and the audit", async () => {
    const ac = new AbortController(); let seen = "";
    void fetch(`${srv.url}/api/events`, { headers: { cookie }, signal: ac.signal }).then(async (r) => { const rd = r.body!.getReader(); for (;;) { const x = await rd.read(); if (x.done) break; seen += Buffer.from(x.value).toString(); } }).catch(() => {});
    expect(((await (await call("GET", "/api/providers/gemini/setup")).json()) as { state: string }).state).toBe("idle");
    const first = await call("POST", "/api/providers/gemini/setup");
    expect(first.status).toBe(202);
    expect(((await first.json()) as { state: string }).state).toBe("building");
    const second = await call("POST", "/api/providers/gemini/setup");
    expect(second.status).toBe(202);
    expect(calls).toBe(1);
    const mid = await (await call("GET", "/api/providers/gemini/setup")).json() as { state: string; step: number; percent: number; steps: string[] };
    expect(mid).toMatchObject({ state: "building", step: 1, steps: ["pull", "build", "bootstrap", "verify"] });
    expect(mid.percent).toBeGreaterThan(0);
    release();
    await new Promise((r) => setTimeout(r, 100));
    const failed = await (await call("GET", "/api/providers/gemini/setup")).json() as { state: string; error: string };
    expect(failed).toMatchObject({ state: "failed", error: "the image build failed: no network" });
    expect((await call("POST", "/api/providers/gemini/setup")).status).toBe(202);
    expect(calls).toBe(2);
    release();
    await new Promise((r) => setTimeout(r, 100));
    expect(((await (await call("GET", "/api/providers/gemini/setup")).json()) as { state: string }).state).toBe("ready");
    ac.abort();
    expect(seen).toContain("provider-setup");
    expect(seen).toMatch(/"providerId":"gemini"/);
    expect(seen).toContain("the image build failed: no network");
    const audit = (await (await call("GET", "/api/audit?kind=provider.setup_started")).json()) as { entries: Array<{ detail: string }> };
    expect(audit.entries.length).toBe(2);
    const fails = (await (await call("GET", "/api/audit?kind=provider.setup_failed")).json()) as { entries: Array<{ detail: string }> };
    expect(fails.entries[0]!.detail).toContain("no network");
  });
});
