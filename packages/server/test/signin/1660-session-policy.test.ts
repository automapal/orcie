// #1660 slice 2 (d1660-sessions.md §1, §2, §4) [automapal-orcie-be-4]: web_sessions records how a session signed in and from
// where; the session_policy table (a '*' workspace row plus per-source overrides) sets the idle / absolute limits sessionOf and
// purge use; GET/PUT /api/settings/sessions are the owner's.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteWebSessions, type WebSession } from "../../src/adapters/sqlite-web-sessions.js";
import { openSqliteSessionPolicy } from "../../src/adapters/sqlite-session-policy.js";
import { SESSION_POLICY_DEFAULTS } from "@orcie/contract";
import { keyPath, ownerSession } from "../../test-support/browser-auth.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const W = { idleMs: 7 * DAY, maxMs: 30 * DAY, renew: true, recheckMs: 15 * MIN, graceMs: HOUR, geo: "off" as const };

let dir = "", keyDir = "", srv: RunningServer | undefined;
afterEach(async () => {
  await srv?.stop(); srv = undefined;
  for (const d of [dir, keyDir]) if (d) rmSync(d, { recursive: true, force: true });
  dir = ""; keyDir = "";
});

const sess = (o: Partial<WebSession> & { created: number; last: number }): WebSession => ({ csrf: "c", passed: true, personId: "owner", publicId: Math.random().toString(36), ...o });

describe("#1660 web_sessions columns and per-source purge", () => {
  it("adds source, sub and the IPs to an old table; old rows read as legacy with no subject or IP", () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-1660m-"));
    const db = new DatabaseSync(join(dir, "orcie.db"));
    db.exec("CREATE TABLE web_sessions (workspace_id TEXT NOT NULL, key_hash TEXT NOT NULL, csrf TEXT NOT NULL, created INTEGER NOT NULL, last INTEGER NOT NULL, PRIMARY KEY (workspace_id, key_hash))");
    db.prepare("INSERT INTO web_sessions VALUES ('default','k0','c',1,1)").run();
    db.close();
    const s = openSqliteWebSessions(dir, "default");
    expect(s.get("k0")).toMatchObject({ source: "legacy", firstIp: "", lastIp: "" });
    expect(s.get("k0")).not.toHaveProperty("sub");
    s.add("k1", sess({ created: 5, last: 5, source: "google", sub: "g-1", firstIp: "192.0.2.1", lastIp: "192.0.2.1" }), 10);
    s.touch("k1", 9, "192.0.2.7");
    expect(s.get("k1")).toMatchObject({ source: "google", sub: "g-1", firstIp: "192.0.2.1", lastIp: "192.0.2.7", last: 9 });
    s.touch("k1", 10);
    expect(s.get("k1")).toMatchObject({ lastIp: "192.0.2.7", last: 10 });
    s.close();
  });

  it("purges each source with its own limits; renew off counts idle from sign-in", () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-1660p-"));
    const s = openSqliteWebSessions(dir, "default");
    const now = 100 * DAY;
    s.add("g-idle", sess({ source: "google", created: now - 10 * DAY, last: now - 8 * DAY }), 99);
    s.add("p-idle", sess({ source: "password", created: now - 10 * DAY, last: now - 8 * DAY }), 99);
    s.add("a-norenew", sess({ source: "automapal", created: now - 8 * DAY, last: now - MIN }), 99);
    s.add("a-new", sess({ source: "automapal", created: now - 2 * DAY, last: now - MIN }), 99);
    s.add("l-old", sess({ source: "legacy", created: now - 31 * DAY, last: now - MIN }), 99);
    const limits: Record<string, { idleMs: number; maxMs: number; renew: boolean }> = {
      google: { idleMs: 7 * DAY, maxMs: 30 * DAY, renew: true }, password: { idleMs: 14 * DAY, maxMs: 30 * DAY, renew: true },
      automapal: { idleMs: 7 * DAY, maxMs: 30 * DAY, renew: false }, legacy: { idleMs: 14 * DAY, maxMs: 30 * DAY, renew: true },
    };
    s.purge(now, (src) => limits[src]!);
    expect(s.list().map((r) => r.keyHash).sort()).toEqual(["a-new", "p-idle"]);
    s.close();
  });

  it("stores the policy, falls back field by field and drops its cache on replace", () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-1660s-"));
    const p = openSqliteSessionPolicy(dir, "default");
    expect(p.get()).toEqual({ overrides: [] });
    expect(p.effective("google", SESSION_POLICY_DEFAULTS)).toEqual(SESSION_POLICY_DEFAULTS);
    p.replace({ workspace: { ...W, geo: "local" }, overrides: [{ source: "acme--main", graceMs: 0, renew: false }] }, new Date(0));
    expect(p.effective("google", SESSION_POLICY_DEFAULTS)).toEqual({ ...W, geo: "local" });
    expect(p.effective("acme--main", SESSION_POLICY_DEFAULTS)).toEqual({ ...W, geo: "local", graceMs: 0, renew: false });
    p.close();
    const again = openSqliteSessionPolicy(dir, "default");
    expect(again.get()).toEqual({ workspace: { ...W, geo: "local" }, overrides: [{ source: "acme--main", renew: false, graceMs: 0 }] });
    expect(openSqliteSessionPolicy(dir, "other").get()).toEqual({ overrides: [] });
    again.close();
  });
});

describe("#1660 session policy on the server", { timeout: 60_000 }, () => {
  let nowMs = 0;
  type Who = { cookie: string; csrf: string };
  async function boot() {
    dir = mkdtempSync(join(tmpdir(), "orcie-1660-"));
    nowMs = Date.now();
    const key = keyPath(); keyDir = dirname(dirname(key));
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, serverKeyPath: key, clock: { now: () => new Date(nowMs) } });
    const url = srv.url;
    const owner = await ownerSession(url, dir, true);
    const api = (w: Who | undefined, method: string, path: string, body?: unknown) => fetch(`${url}${path}`, {
      method, headers: { "content-type": "application/json", ...(w ? { cookie: w.cookie, "x-csrf-token": w.csrf } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const put = (body: unknown, w: Who = owner) => api(w, "PUT", "/api/settings/sessions", body);
    const login = async (as: Record<string, string>): Promise<Who & { id: string }> => {
      const r = await fetch(`${url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify(as) });
      const cookie = (r.headers.getSetCookie().find((c) => /^(__Host-)?sid=/.test(c)) ?? "").split(";")[0]!;
      const me = (await (await fetch(`${url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string; personId: string };
      return { cookie, csrf: me.csrfToken, id: me.personId };
    };
    const alive = async (w: Who) => (await fetch(`${url}/api/session`, { headers: { cookie: w.cookie } })).status;
    const audit = async () => ((await (await api(owner, "GET", "/api/audit")).json()) as { entries: Array<{ kind: string; detail?: string }> }).entries;
    const rows = () => { const s = openSqliteWebSessions(dir, "default"); try { return s.list(); } finally { s.close(); } };
    return { url, owner, api, put, login, alive, audit, rows };
  }

  it("GET answers the built-in defaults until the first save; a member gets 404, no session 401", async () => {
    const w = await boot();
    const g = await w.api(w.owner, "GET", "/api/settings/sessions");
    expect([g.status, await g.json()]).toEqual([200, { workspace: SESSION_POLICY_DEFAULTS, overrides: [], defaults: SESSION_POLICY_DEFAULTS }]);
    expect((await w.api(undefined, "GET", "/api/settings/sessions")).status).toBe(401);
    const mia = await w.login({ as: "person", email: "mia@example.com" });
    expect((await w.api(w.owner, "PATCH", `/api/people/${mia.id}`, { state: "approved" })).status).toBe(200);
    // An owner route answers a member as if it were not there.
    expect((await w.api(mia, "GET", "/api/settings/sessions")).status).toBe(404);
    expect((await w.put({ workspace: W }, mia)).status).toBe(404);
  });

  it("PUT refuses a bad body with the field name, saves a good one and audits each changed row", async () => {
    const w = await boot();
    const cases: Array<[unknown, string]> = [
      [{ workspace: W, overrides: [{ source: "automapal", geo: "local" }] }, "overrides[0].geo"],
      [{ workspace: W, overrides: [{ source: "password", graceMs: 0 }] }, "overrides[0].graceMs"],
      [{ workspace: { ...W, idleMs: MIN } }, "workspace.idleMs"],
      [{ workspace: { ...W, extra: 1 } }, "workspace.extra"],
      [{ workspace: W, overrides: [{ source: "google" }, { source: "google" }] }, "overrides[1].source"],
    ];
    for (const [body, field] of cases) {
      const r = await w.put(body);
      expect([r.status, await r.json()]).toEqual([400, { error: "policy_invalid", code: "policy_invalid", field }]);
    }
    const ok = await w.put({ workspace: W, overrides: [{ source: "automapal", idleMs: DAY, renew: false }] });
    expect([ok.status, await ok.json()]).toEqual([200, { workspace: W, overrides: [{ source: "automapal", idleMs: DAY, renew: false }], defaults: SESSION_POLICY_DEFAULTS }]);
    expect((await (await w.api(w.owner, "GET", "/api/settings/sessions")).json())).toMatchObject({ workspace: W });
    // The same workspace row again, the override gone: only the removal is a new line.
    expect((await w.put({ workspace: W, overrides: [] })).status).toBe(200);
    expect((await w.audit()).filter((e) => e.kind === "session.policy").map((e) => e.detail).reverse()).toEqual([
      "* idle=7d max=30d renew=on recheck=15m grace=1h geo=off", "automapal idle=1d renew=off", "automapal removed",
    ]);
  });

  it("records the source and client address at sign-in and keeps the source across the 2FA rotation", async () => {
    const w = await boot();
    const mine = w.rows().filter((r) => r.personId === "owner");
    // ownerSession signed in through the test login, then passed 2FA (a new key carrying the old row's source).
    expect(mine.length).toBe(1);
    expect(mine[0]).toMatchObject({ source: "automapal", passed: true });
    expect(mine[0]!.firstIp).toMatch(/127\.0\.0\.1$/);
    expect(mine[0]!.lastIp).toBe(mine[0]!.firstIp);
  });

  it("idle 7 d / max 30 d as the workspace row: activity on day 29 keeps it, day 31 asks to sign in, 8 idle days ask", async () => {
    const w = await boot();
    expect((await w.put({ workspace: W })).status).toBe(200);
    const start = nowMs;
    const idle = await w.login({ as: "owner" });
    for (let d = 6; d <= 29; d += 6) { nowMs = start + d * DAY; expect(await w.alive(w.owner)).toBe(200); }
    nowMs = start + 29 * DAY;
    expect(await w.alive(w.owner)).toBe(200);
    nowMs = start + 8 * DAY;
    expect(await w.alive(idle)).toBe(401);
    nowMs = start + 31 * DAY;
    expect(await w.alive(w.owner)).toBe(401);
  });

  it("the same limits as an override for the session's source; another source's override leaves it alone", async () => {
    const w = await boot();
    expect((await w.put({ workspace: SESSION_POLICY_DEFAULTS, overrides: [{ source: "google", idleMs: DAY }] })).status).toBe(200);
    const start = nowMs;
    nowMs = start + 2 * DAY; // past google's 1 d, inside the workspace's 14 d: an automapal session is untouched
    expect(await w.alive(w.owner)).toBe(200);
    expect((await w.put({ workspace: SESSION_POLICY_DEFAULTS, overrides: [{ source: "google", idleMs: DAY }, { source: "automapal", idleMs: 7 * DAY, maxMs: 30 * DAY }] })).status).toBe(200);
    const idle = await w.login({ as: "owner" });
    for (let d = 8; d <= 29; d += 6) { nowMs = start + d * DAY; expect(await w.alive(w.owner)).toBe(200); }
    nowMs = start + 2 * DAY + 8 * DAY;
    expect(await w.alive(idle)).toBe(401);
    nowMs = start + 31 * DAY;
    expect(await w.alive(w.owner)).toBe(401);
  });

  it("renew off: idle is counted from sign-in, so daily use still ends it after the idle limit", async () => {
    const w = await boot();
    expect((await w.put({ workspace: { ...W, renew: false } })).status).toBe(200);
    const start = nowMs;
    for (let d = 1; d <= 7; d++) { nowMs = start + d * DAY - HOUR; expect(await w.alive(w.owner)).toBe(200); }
    nowMs = start + 7 * DAY + HOUR;
    expect(await w.alive(w.owner)).toBe(401);
  });
});
