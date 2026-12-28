// C0 (D40) through the routes: with the instance registered and a live key held, Google sign-in and link go through the cloud
// (the in-process test cloud behind the real client), and the existing People approval runs unchanged with the cloud's sub.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteAudit } from "../../src/adapters/sqlite-audit.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import { openSqlitePeople } from "../../src/adapters/sqlite-people.js";
import { loadPeerIdentity } from "../../src/adapters/peer-identity.js";

let dir = "", srv: RunningServer | undefined, now = 0;
const clock = { now: () => new Date(now) };
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
async function boot() {
  dir = mkdtempSync(join(tmpdir(), "orcie-c0-"));
  now = Date.parse("2026-12-06T10:00:00Z");
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, clock });
}
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
const get = (path: string, cookie = "") => fetch(srv!.url + path, { redirect: "manual", headers: cookie ? { cookie } : {} });
const cookieFrom = (r: Response, name: string) => (r.headers.getSetCookie().find((c) => c.startsWith(`${name}=`)) ?? "").split(";")[0]!;
const register = async () => (await fetch(`${srv!.url}/api/test/cloud/register`, { method: "POST", headers: { authorization: `Bearer ${token()}` } })).json() as Promise<{ instanceId: string; available: boolean }>;
async function start() {
  const r = await get("/api/auth/google/start");
  expect(r.status).toBe(302);
  const loc = r.headers.get("location")!;
  return { pre: cookieFrom(r, "orcie_pre"), state: new URL(loc, "https://x.invalid").searchParams.get("state")!, loc: new URL(loc, "https://x.invalid") };
}
async function authorize(state: string, sub: string, email: string, over: Record<string, string> = {}) {
  const q = new URLSearchParams({ state, sub, email, ...Object.fromEntries(Object.entries(over).map(([k, v]) => [`over.${k}`, v])) });
  const r = await fetch(`${srv!.url}/api/test/cloud/authorize?${q}`, { headers: { authorization: `Bearer ${token()}` } });
  expect(r.status).toBe(200);
  return ((await r.json()) as { callback: string }).callback;
}
const audits = () => { const a = openSqliteAudit(dir, "default"); const r = a.recent(200); a.close(); return r.map((e) => [e.kind, e.detail]); };

describe("C0: Google through the cloud", () => {
  it("offered only once registered with a live key; the browser goes to the cloud with the instance, purpose, state and nonce", async () => {
    await boot();
    // #1632 slice 2 [automapal-orcie-be-4]: methods also lists the enabled sources; google is one only while the cloud offers it.
    expect(await (await get("/api/auth/methods")).json()).toEqual({ google: false, sources: [{ id: "password", kind: "password", label: "Password", state: "ok" }] });
    const reg = await register();
    expect(reg).toEqual({ instanceId: "inst_test", available: true, result: "registered" });
    expect(await (await get("/api/auth/methods")).json()).toEqual({ google: true, sources: [{ id: "google", kind: "google", label: "Google", state: "ok" }, { id: "password", kind: "password", label: "Password", state: "ok" }] });
    const s = await start();
    expect(s.loc.origin + s.loc.pathname).toBe("https://cloud.test.invalid/signin");
    expect(Object.fromEntries(s.loc.searchParams)).toMatchObject({ instance: "inst_test", purpose: "signin", state: s.state });
    expect(s.loc.searchParams.get("nonce")).toMatch(/^[A-Za-z0-9_-]{32}$/);
    // The registered loopback kind: 127.0.0.1 on this server's port, the cloud callback.
    expect(s.loc.searchParams.get("redirect_uri")).toBe(`http://127.0.0.1:${new URL(srv!.url).port}/api/auth/cloud/callback`);
    // Every key expired and nothing refreshed: no longer offered.
    now += 8 * 24 * 3600_000;
    expect(await (await get("/api/auth/methods")).json()).toEqual({ google: false, sources: [{ id: "password", kind: "password", label: "Password", state: "ok" }] });
  });

  it("a new person signs in as pending with the cloud's sub; the same assertion is refused the second time", async () => {
    await boot(); await register();
    const s = await start();
    const cb = await authorize(s.state, "pairwise-ada", "Ada@Example.com");
    const r = await get(cb, s.pre);
    expect(r.headers.get("location")).toBe("/");
    const me = (await (await get("/api/session", cookieFrom(r, "sid"))).json()) as { role: string; personState: string };
    expect(me).toMatchObject({ role: "member", personState: "pending" });
    // Stored as cloud:<sub>, apart from a direct Google sub with the same text (QA on C0).
    const ppl = openSqlitePeople(dir, "default", new Date(now));
    expect(ppl.bySub("cloud:pairwise-ada")).toBeDefined();
    expect(ppl.bySub("pairwise-ada")).toBeUndefined();
    ppl.close();
    expect((await get(cb, s.pre)).headers.get("location")).toBe("/?signin=failed"); // the state is used
  });

  it("refuses an assertion that fails a check, with an audit row and no session; never falls back", async () => {
    await boot(); await register();
    const overs: Array<Record<string, string>> = [{ aud: "inst_other" }, { purpose: "link" }, { nonce: "x".repeat(32) }, { exp: String(Math.floor(now / 1000) + 600) }];
    for (const over of overs) {
      const s = await start();
      const r = await get(await authorize(s.state, "pairwise-eve", "eve@example.com", over), s.pre);
      expect(r.headers.get("location"), JSON.stringify(over)).toBe("/?signin=failed");
      expect(cookieFrom(r, "sid")).toBe("");
    }
    expect(audits().filter(([k]) => k === "google.signin_failed").map(([, d]) => d)).toEqual(expect.arrayContaining(["cloud: aud", "cloud: purpose", "cloud: nonce", "cloud: lifetime"]));
  });

  it("a cloud code on the Google callback is refused (each flow returns only on its own route)", async () => {
    await boot(); await register();
    const s = await start();
    const cb = await authorize(s.state, "pairwise-ada", "ada@example.com");
    const r = await get(cb.replace("/api/auth/cloud/callback", "/api/auth/google/callback"), s.pre);
    expect(r.headers.get("location")).toBe("/?signin=failed");
    expect(cookieFrom(r, "sid")).toBe("");
    expect((await get(cb, s.pre)).headers.get("location")).toBe("/?signin=failed"); // and the flow is spent
  });

  it("the callback from another browser (no pre-sign-in cookie) is refused before the cloud is asked", async () => {
    await boot(); await register();
    const s = await start();
    const cb = await authorize(s.state, "pairwise-eve", "eve@example.com");
    expect((await get(cb)).headers.get("location")).toBe("/?signin=failed");
  });

  it("the owner connects from Settings with no second-factor gate (D94), the cloud's approval page returned, registered once approved", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-c0-"));
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true }); // real time: the two-step code is made from it
    const plain = await ownerSession(srv.url, dir, false);
    const post = (o: { cookie: string; csrf: string }) => fetch(`${srv!.url}/api/cloud/register`, { method: "POST", headers: { cookie: o.cookie, "x-csrf-token": o.csrf } });
    const status = async (o: { cookie: string }) => (await fetch(`${srv!.url}/api/cloud`, { headers: { cookie: o.cookie } })).json() as Promise<Record<string, unknown>>;
    expect(await status(plain)).toEqual({ offered: true, registered: false, signInReady: false, nameDomain: "user.orcie.automapal.com", keyPrefix: expect.stringMatching(/^[A-Za-z0-9_-]{8}$/), nameState: "none",
      cloudAccess: false, tunnel: "off" });
    // The key prefix is this instance's own key, as the cloud's approve page shows it, so the owner can compare the two.
    expect((await status(plain))["keyPrefix"]).toBe(loadPeerIdentity(dir).publicKey.toString("base64url").slice(0, 8));
    const owner = plain; // D94: no second-factor gate after sign-in
    const r = await post(owner);
    expect(r.status).toBe(200);
    expect(((await r.json()) as { approveUrl: string }).approveUrl).toMatch(/^https:\/\/cloud\.test\.invalid\/approve\//);
    for (let i = 0; i < 50 && (await status(owner))["registered"] !== true; i++) await new Promise((ok) => setTimeout(ok, 20));
    expect(await status(owner)).toEqual({ offered: true, registered: true, signInReady: true, nameDomain: "user.orcie.automapal.com", keyPrefix: expect.stringMatching(/^[A-Za-z0-9_-]{8}$/), instanceId: "inst_test", nameState: "none",
      cloudAccess: false, tunnel: "off" });
    expect((await post(owner)).status).toBe(409);
    expect(audits().map(([k]) => k)).toEqual(expect.arrayContaining(["cloud.register_started", "cloud.registered"]));
  });
});
