// C0 (D40) through the routes: with the instance registered and a live key held, Google sign-in and link go through the cloud
// (the in-process test cloud behind the real client), and the existing People approval runs unchanged with the cloud's sub.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import { openSqliteAudit } from "../src/adapters/sqlite-audit.js";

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
    expect(await (await get("/api/auth/methods")).json()).toEqual({ google: false });
    const reg = await register();
    expect(reg).toEqual({ instanceId: "inst_test", available: true });
    expect(await (await get("/api/auth/methods")).json()).toEqual({ google: true });
    const s = await start();
    expect(s.loc.origin + s.loc.pathname).toBe("https://cloud.test.invalid/signin");
    expect(Object.fromEntries(s.loc.searchParams)).toMatchObject({ instance: "inst_test", purpose: "signin", state: s.state });
    expect(s.loc.searchParams.get("nonce")).toMatch(/^[A-Za-z0-9_-]{32}$/);
    // Every key expired and nothing refreshed: no longer offered.
    now += 8 * 24 * 3600_000;
    expect(await (await get("/api/auth/methods")).json()).toEqual({ google: false });
  });

  it("a new person signs in as pending with the cloud's sub; the same assertion is refused the second time", async () => {
    await boot(); await register();
    const s = await start();
    const cb = await authorize(s.state, "pairwise-ada", "Ada@Example.com");
    const r = await get(cb, s.pre);
    expect(r.headers.get("location")).toBe("/");
    const me = (await (await get("/api/session", cookieFrom(r, "sid"))).json()) as { role: string; personState: string };
    expect(me).toMatchObject({ role: "member", personState: "pending" });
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

  it("the callback from another browser (no pre-sign-in cookie) is refused before the cloud is asked", async () => {
    await boot(); await register();
    const s = await start();
    const cb = await authorize(s.state, "pairwise-eve", "eve@example.com");
    expect((await get(cb)).headers.get("location")).toBe("/?signin=failed");
  });
});
