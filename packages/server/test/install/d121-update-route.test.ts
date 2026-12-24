// D121: GET /api/update tells the owner whether a newer Orcie is out; members and viewers are refused. The server's daily refresh.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { CHECK_EVERY_MS, startUpdateChecks, updateInfo, type UpdateInfo } from "../../src/cli/update.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dir = "", srv: RunningServer | undefined;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-upd-")); });
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); });

const INFO: UpdateInfo = { checked: true, current: "0.1.5", latest: "0.1.6", available: true, command: "orcie update", checkedAt: "2026-12-15T00:00:00.000Z" };

async function personSession(url: string, role: "member" | "viewer", owner: { cookie: string; csrf: string }) {
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const l = await fetch(`${url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email: `${role}@example.com` }) });
  const cookie = (l.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await (await fetch(`${url}/api/session`, { headers: { cookie } })).json() as { personId: string };
  const o = (method: string, path: string, body: unknown) => fetch(`${url}${path}`, { method, headers: { "content-type": "application/json", cookie: owner.cookie, "x-csrf-token": owner.csrf }, body: JSON.stringify(body) });
  expect((await o("PATCH", `/api/people/${me.personId}`, { state: "approved" })).status).toBe(200);
  expect((await o("PUT", `/api/people/${me.personId}/access`, { role, canSend: role === "member", rooms: [], agents: [] })).status).toBe(200);
  return cookie;
}

describe("D121 GET /api/update", () => {
  it("the owner gets the update info; a member, a viewer and a caller with no session don't", async () => {
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, updateInfo: () => INFO });
    const owner = await ownerSession(srv.url, dir, true);
    const r = await fetch(`${srv.url}/api/update`, { headers: { cookie: owner.cookie } });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual(INFO);
    for (const role of ["member", "viewer"] as const) {
      const cookie = await personSession(srv.url, role, owner);
      const m = await fetch(`${srv.url}/api/update`, { headers: { cookie } });
      expect([role, m.status]).toEqual([role, 404]); // owner routes answer 404 to anyone else
      expect(JSON.stringify(await m.json().catch(() => ({})))).not.toContain("0.1.6");
    }
    expect((await fetch(`${srv.url}/api/update`)).status).toBe(401);
  });
  it("answers 'not checked' when the server has no update check", async () => {
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
    const owner = await ownerSession(srv.url, dir, true);
    expect(await (await fetch(`${srv.url}/api/update`, { headers: { cookie: owner.cookie } })).json()).toEqual({ checked: false, available: false });
  });
});

describe("D121 updateInfo", () => {
  const cache = { checkedAt: Date.UTC(2026, 11, 15), latest: "0.1.6" };
  it("names the newer version and the command", () => {
    expect(updateInfo("npm", "0.1.5", cache, false)).toEqual({ ...INFO });
    expect(updateInfo("brew", "0.1.5", cache, false).command).toBe("orcie update");
  });
  it("no command when up to date", () => {
    expect(updateInfo("npm", "0.1.6", cache, false)).toEqual({ checked: true, current: "0.1.6", latest: "0.1.6", available: false, checkedAt: INFO.checkedAt });
  });
  it("not checked: other installs, turned off, no cache, no version", () => {
    expect(updateInfo("server", "0.1.5", cache, false)).toEqual({ checked: false, current: "0.1.5", available: false });
    expect(updateInfo("clone", undefined, cache, false)).toEqual({ checked: false, available: false });
    expect(updateInfo("npm", "0.1.5", cache, true).available).toBe(false);
    expect(updateInfo("npm", "0.1.5", undefined, false)).toEqual({ checked: false, current: "0.1.5", available: false });
  });
});

describe("D121 the server's daily refresh", () => {
  const run = (o: { kind?: "npm" | "brew" | "server" | "clone"; disabled?: boolean; checkedAt?: number | undefined }) => {
    let refreshed = 0; const ticks: Array<() => void> = []; let now = CHECK_EVERY_MS * 10;
    const stop = startUpdateChecks({
      kind: o.kind ?? "npm", disabled: o.disabled ?? false, now: () => now,
      cache: () => (o.checkedAt === undefined ? undefined : { checkedAt: o.checkedAt, latest: "0.1.5" }),
      refresh: () => { refreshed++; }, every: (fn, ms) => { expect(ms).toBe(3_600_000); ticks.push(fn); return () => ticks.splice(0); },
    });
    return { refreshed: () => refreshed, tick: () => ticks.forEach((t) => t()), ticks, stop, later: (ms: number) => { now += ms; } };
  };
  it("refreshes at start without a cache, and again only once the cache is a day old", () => {
    const r = run({ checkedAt: undefined });
    expect(r.refreshed()).toBe(1);
    const fresh = run({ checkedAt: CHECK_EVERY_MS * 10 - 60_000 });
    expect(fresh.refreshed()).toBe(0);
    fresh.tick(); expect(fresh.refreshed()).toBe(0);
    fresh.later(CHECK_EVERY_MS); fresh.tick(); expect(fresh.refreshed()).toBe(1);
  });
  it("runs nothing for server and clone installs or when turned off", () => {
    for (const o of [{ kind: "server" as const }, { kind: "clone" as const }, { disabled: true }]) {
      const r = run({ ...o, checkedAt: undefined });
      expect(r.refreshed()).toBe(0);
      expect(r.ticks).toEqual([]);
    }
  });
  it("stop clears the timer", () => {
    const r = run({ checkedAt: CHECK_EVERY_MS * 10 });
    expect(r.ticks.length).toBe(1);
    r.stop();
    expect(r.ticks).toEqual([]);
  });
});
