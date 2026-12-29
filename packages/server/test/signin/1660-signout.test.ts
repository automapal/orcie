// #1660 slice 4 (d1660-sessions.md §5, §8 item 4) [automapal-orcie-be-4]: force sign-out. POST /api/people/:id/signout ends
// every sign-in of a person, POST /api/sessions/:id/revoke ends one; either way the rows go, SSE ends and every WebSocket of
// those sign-ins closes 1008 "signed_out" within 5 s (one connsByKey map walked by cutStreams), and the sign-out is audited.
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { PERMISSION_KEYS, OWNER_ONLY_PERMISSIONS } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteWebSessions } from "../../src/adapters/sqlite-web-sessions.js";
import { openSqlitePeople } from "../../src/adapters/sqlite-people.js";
import type { AgentContainers } from "../../src/domain/agent-containers.js";
import type { BrowserLiveStream } from "../../src/ports.js";
import type { Ifaces } from "../../src/domain/lan-net.js";
import { base32Decode, codeAt } from "../../src/domain/totp.js";
import { keyPath, ownerSession } from "../../test-support/browser-auth.js";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const W = { idleMs: 7 * DAY, maxMs: 30 * DAY, renew: true, recheckMs: 15 * MIN, graceMs: HOUR, geo: "off" as const };
const LAN_IP = "192.168.1.20";
const FAKE: Ifaces = { eth0: [{ address: LAN_IP, netmask: "255.255.255.0", family: "IPv4", internal: false, cidr: `${LAN_IP}/24` }] };

let dir = "", keyDir = "", srv: RunningServer | undefined;
afterEach(async () => {
  await srv?.stop(); srv = undefined;
  for (const d of [dir, keyDir]) if (d) rmSync(d, { recursive: true, force: true });
  dir = ""; keyDir = "";
});

function containers() {
  return {
    useBrowser: () => undefined, useProvider: () => undefined, useLimits: () => undefined, ensure: async () => undefined, stopBrowser: async () => undefined,
    removeBrowser: async () => undefined,
    browserControl: async () => ({ running: true, control: { holder: "agent", since: 1, pending: false }, session: 1 }),
    browserLive: async (): Promise<BrowserLiveStream> => {
      let end = () => {};
      return { write: () => undefined, onData: (fn) => { fn(Buffer.from("RFB 003.008\n")); }, onEnd: (fn) => { end = fn; }, close: () => { end(); } };
    },
    egressHold: async () => true,
  } as unknown as AgentContainers;
}

type Who = { cookie: string; csrf: string };
type Ws = { status: number; sock?: Duplex; openedAt?: number; closeCode?: number; closeReason?: string; closedAt?: number };
/** A WebSocket client that records the close frame's code and reason. */
function openWs(url: string, headers: Record<string, string>): Promise<Ws> {
  return new Promise((resolve) => {
    const c: Ws = { status: 0 };
    const req = request(url, { setHost: false, headers: { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-protocol": "binary", ...headers } });
    req.on("response", (r) => { c.status = r.statusCode ?? 0; r.resume(); resolve(c); });
    req.on("upgrade", (r, sock, head: Buffer) => {
      c.status = r.statusCode ?? 0; c.sock = sock; c.openedAt = Date.now();
      let buf = Buffer.alloc(0);
      const feed = (d: Buffer) => {
        buf = Buffer.concat([buf, d]);
        while (buf.length >= 2) {
          const len = buf[1]! & 0x7f; if (len > 125 || buf.length < 2 + len) break;
          const op = buf[0]! & 0x0f, p = buf.subarray(2, 2 + len); buf = buf.subarray(2 + len);
          if (op === 8 && c.closeCode === undefined) { c.closeCode = p.length >= 2 ? p.readUInt16BE(0) : 1005; c.closeReason = p.subarray(2).toString("utf8"); c.closedAt = Date.now(); }
        }
      };
      sock.on("data", feed);
      sock.on("error", () => undefined);
      if (head.length) feed(head);
      resolve(c);
    });
    req.on("error", () => resolve(c));
    req.end();
  });
}

/** An open GET /api/events stream; `ended` turns true when the server ends it. */
async function sse(url: string, w: Who) {
  const ac = new AbortController();
  const r = await fetch(`${url}/api/events`, { headers: { cookie: w.cookie }, signal: ac.signal });
  expect(r.status).toBe(200);
  const s = { ended: false, endedAt: 0, stop: () => ac.abort() };
  const rd = r.body!.getReader();
  void (async () => { for (;;) { const x = await rd.read(); if (x.done) break; } })().catch(() => undefined).finally(() => { s.ended = true; s.endedAt = Date.now(); });
  return s;
}
/**
 * The live view also re-checks its sign-in every 1.5 s (LIVE_CHECK_MS) and would close it too, later. A close sooner than that
 * after the view opened can only come from cutStreams walking connsByKey, so this proves "right away" (lead on PR 1700).
 */
const LIVE_CHECK_MS = 1500;
const closedRightAway = (v: Ws) => v.closedAt! - v.openedAt! < LIVE_CHECK_MS - 200;
const until = async (ok: () => boolean, ms = 5000) => { const t = Date.now(); while (!ok() && Date.now() - t < ms) await new Promise((r) => setTimeout(r, 20)); return ok(); };

async function boot(extra: Record<string, unknown> = {}, enroll = false) {
  dir = mkdtempSync(join(tmpdir(), "orcie-1660so-"));
  const key = keyPath(); keyDir = dirname(dirname(key));
  const clock = { ms: Date.now() };
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, serverKeyPath: key, containers: containers(), browserAvailable: true, clock: { now: () => new Date(clock.ms) }, ...extra });
  const url = srv.url, host = new URL(url).host;
  const owner = await ownerSession(url, dir, enroll);
  const api = (w: Who | undefined, method: string, path: string, body?: unknown) => fetch(`${url}${path}`, {
    method, headers: { "content-type": "application/json", ...(w ? { cookie: w.cookie, "x-csrf-token": w.csrf } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const login = async (as: Record<string, string>): Promise<Who & { id: string }> => {
    const r = await fetch(`${url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify(as) });
    const cookie = (r.headers.getSetCookie().find((c) => /^(__Host-)?sid=/.test(c)) ?? "").split(";")[0]!;
    const me = (await (await fetch(`${url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string; personId: string };
    return { cookie, csrf: me.csrfToken, id: me.personId };
  };
  const member = async (email: string) => {
    const m = await login({ as: "person", email });
    expect((await api(owner, "PATCH", `/api/people/${m.id}`, { state: "approved" })).status).toBe(200);
    return m;
  };
  const alive = async (w: Who) => (await fetch(`${url}/api/session`, { headers: { cookie: w.cookie } })).status;
  const audit = async () => ((await (await api(owner, "GET", "/api/audit")).json()) as { entries: Array<{ kind: string; detail?: string }> }).entries;
  const rows = () => { const s = openSqliteWebSessions(dir, "default"); try { return s.list(); } finally { s.close(); } };
  expect((await api(owner, "POST", "/api/agents", { name: "Cy", providerId: "fake", web: true, browser: true })).status).toBeLessThan(300);
  const live = async (w: Who) => {
    const c = await openWs(`${url}/api/agents/cy/browser/live`, { host, origin: `http://${host}`, cookie: w.cookie });
    expect(c.status).toBe(101);
    return c;
  };
  return { url, owner, api, login, member, alive, audit, rows, live, clock };
}

describe("#1660 §5 force sign-out", { timeout: 60_000 }, () => {
  it("the owner signs themself out everywhere: 204, cookie cleared, every SSE and WebSocket ends within 5 s, rows gone, audited", async () => {
    const w = await boot();
    const second = await w.login({ as: "owner" });
    const streams = [await sse(w.url, w.owner), await sse(w.url, second)];
    const views = [await w.live(w.owner), await w.live(second)];
    expect(w.rows().filter((r) => r.personId === "owner")).toHaveLength(2);
    const t0 = Date.now();
    const r = await w.api(w.owner, "POST", "/api/people/owner/signout");
    expect(r.status).toBe(204);
    expect(r.headers.getSetCookie().join("\n")).toMatch(/sid=;.*Max-Age=0/);
    expect(await until(() => streams.every((s) => s.ended) && views.every((v) => v.closeCode !== undefined))).toBe(true);
    for (const v of views) expect([v.closeCode, v.closeReason]).toEqual([1008, "signed_out"]);
    for (const v of views) expect(closedRightAway(v), `closed ${v.closedAt! - v.openedAt!} ms after it opened`).toBe(true);
    expect(Math.max(...streams.map((s) => s.endedAt), ...views.map((v) => v.closedAt!)) - t0).toBeLessThan(5000);
    expect(w.rows().filter((r) => r.personId === "owner")).toEqual([]);
    expect(await w.alive(w.owner)).toBe(401);
    expect(await w.alive(second)).toBe(401);
    // the audit line names who and by whom; read it from a fresh sign-in
    const again = await w.login({ as: "owner" });
    const entries = ((await (await w.api(again, "GET", "/api/audit")).json()) as { entries: Array<{ kind: string; detail?: string }> }).entries;
    expect(entries.filter((e) => e.kind === "person.signed_out").map((e) => e.detail)).toEqual(["owner by owner"]);
  });

  it("the owner signs a member out: both of the member's sign-ins and streams end, the owner's stays, audited", async () => {
    const w = await boot();
    const mia = await w.member("mia@example.com");
    const mia2 = await w.login({ as: "person", email: "mia@example.com" });
    const streams = [await sse(w.url, mia), await sse(w.url, mia2)];
    const mine = await sse(w.url, w.owner);
    const r = await w.api(w.owner, "POST", `/api/people/${mia.id}/signout`);
    expect(r.status).toBe(204);
    expect(r.headers.getSetCookie()).toEqual([]); // not the caller's own sign-in: no cookie is cleared
    expect(await until(() => streams.every((s) => s.ended))).toBe(true);
    expect(w.rows().filter((x) => x.personId === mia.id)).toEqual([]);
    expect([await w.alive(mia), await w.alive(mia2), await w.alive(w.owner)]).toEqual([401, 401, 200]);
    expect(mine.ended).toBe(false);
    mine.stop();
    expect((await w.audit()).filter((e) => e.kind === "person.signed_out").map((e) => e.detail)).toEqual([`${mia.id} by owner`]);
  });

  it("a member gets 404 (an owner route), an unknown person 404, and a co-owner may not sign out the first owner", async () => {
    const w = await boot();
    const mia = await w.member("mia@example.com");
    expect((await w.api(mia, "POST", "/api/people/owner/signout")).status).toBe(404);
    expect(await w.alive(w.owner)).toBe(200);
    expect((await w.api(w.owner, "POST", "/api/people/nobody/signout")).status).toBe(404);
    // A co-owner (D115), made the way PATCH role does it.
    const bo = await w.member("bo@example.com");
    const p = openSqlitePeople(dir, "default", new Date());
    try { expect(p.makeOwner(bo.id)).toBe(true); } finally { (p as { close?: () => void }).close?.(); }
    // a co-owner must pass their own second step first (D115)
    const en = (await (await w.api(bo, "POST", "/api/2fa/enroll", {})).json()) as { secret: string };
    const conf = await w.api(bo, "POST", "/api/2fa/confirm", { code: codeAt(base32Decode(en.secret), Math.floor(w.clock.ms / 30_000)) });
    expect(conf.status).toBe(200);
    const sid = (conf.headers.getSetCookie().find((c) => /^(__Host-)?sid=/.test(c)) ?? "").split(";")[0]!;
    if (sid) bo.cookie = sid;
    bo.csrf = ((await (await fetch(`${w.url}/api/session`, { headers: { cookie: bo.cookie } })).json()) as { csrfToken: string }).csrfToken;
    const r = await w.api(bo, "POST", "/api/people/owner/signout");
    if (r.status !== 403) throw new Error(`co-owner got ${r.status}: ${await r.text()}`);
    const body = await r.text();
    expect(body, body).toMatch(/"code":"first_owner_only"/);
    expect(await w.alive(w.owner)).toBe(200);
    // ...but may end their own sign-ins
    expect((await w.api(bo, "POST", `/api/people/${bo.id}/signout`)).status).toBe(204);
    expect(await w.alive(bo)).toBe(401);
  });

  it("revoking one session closes its live view 1008 signed_out within 5 s; the other session's view stays open", async () => {
    const w = await boot();
    const second = await w.login({ as: "owner" });
    const keep = await w.live(w.owner), gone = await w.live(second);
    const list = ((await (await w.api(w.owner, "GET", "/api/sessions")).json()) as { sessions: Array<{ id: string; current?: boolean }> }).sessions;
    const target = list.find((s) => s.current !== true)!; // listed with the owner's cookie: the other one is `second`
    const t0 = Date.now();
    expect((await w.api(w.owner, "POST", `/api/sessions/${target.id}/revoke`)).status).toBeLessThan(300);
    expect(await until(() => gone.closeCode !== undefined)).toBe(true);
    expect([gone.closeCode, gone.closeReason]).toEqual([1008, "signed_out"]);
    expect(gone.closedAt! - t0).toBeLessThan(5000);
    expect(closedRightAway(gone), `closed ${gone.closedAt! - gone.openedAt!} ms after it opened`).toBe(true);
    await new Promise((r) => setTimeout(r, 200));
    expect(keep.closeCode).toBeUndefined();
    expect(await w.alive(w.owner)).toBe(200);
    keep.sock?.destroy();
  });

  it("disabling a member ends their SSE within 5 s", async () => {
    const w = await boot();
    const mia = await w.member("mia@example.com");
    const s = await sse(w.url, mia);
    const t0 = Date.now();
    expect((await w.api(w.owner, "PATCH", `/api/people/${mia.id}`, { state: "disabled" })).status).toBe(200);
    expect(await until(() => s.ended)).toBe(true);
    expect(s.endedAt - t0).toBeLessThan(5000);
  });

  it("people.signout is a key, owner-only in v1", () => {
    expect(PERMISSION_KEYS).toContain("people.signout");
    expect(OWNER_ONLY_PERMISSIONS).toContain("people.signout");
  });

  it("every WebSocket the server accepts registers in connsByKey (trackConn) right after acceptUpgrade", () => {
    const src = join(dirname(fileURLToPath(import.meta.url)), "../../src");
    const files: string[] = [];
    const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith(".ts")) files.push(p); } };
    walk(src);
    let calls = 0;
    for (const f of files) {
      const lines = readFileSync(f, "utf8").split("\n");
      lines.forEach((l, i) => {
        if (!/\bacceptUpgrade\(/.test(l) || /export function acceptUpgrade/.test(l)) return;
        calls++;
        expect(lines.slice(i, i + 4).join("\n"), `${f}:${i + 1} accepts a WebSocket without trackConn`).toMatch(/\btrackConn\(/);
      });
    }
    expect(calls).toBeGreaterThan(0);
  });
});

describe("#1660 §2 plain-http LAN clamps (lead's note on PR 1694)", { timeout: 60_000 }, () => {
  it("a '*' policy with idle 7 d still ends a plain-http LAN session at 20 min idle and at 2 h", async () => {
    const probe = createServer(); await new Promise<void>((ok) => probe.listen(0, "127.0.0.1", ok)); const port = (probe.address() as AddressInfo).port; await new Promise<void>((ok) => probe.close(() => ok()));
    const w = await boot({ lan: { on: true, port, test: { ifaces: () => FAKE as never, listenOn: () => "127.0.0.1", sourceCheck: () => ({ ok: true }) } } }, true); // the policy PUT needs the second step
    expect((await w.api(w.owner, "PUT", "/api/settings/sessions", { workspace: W })).status).toBe(200);
    const lanGet = (path: string, cookie = "") => new Promise<{ status: number; cookie: string }>((ok, bad) => {
      const r = request({ host: "127.0.0.1", port, path, setHost: false, headers: { Host: `${LAN_IP}:${port}`, ...(cookie ? { cookie } : {}) } }, (res) => { res.resume(); ok({ status: res.statusCode ?? 0, cookie: String(res.headers["set-cookie"]?.[0] ?? "").split(";")[0]! }); });
      r.on("error", bad); r.end();
    });
    const lanSignIn = async () => {
      const link = new URL(((await (await fetch(`${w.url}/api/local-signin/new?lan=1`, { method: "POST", headers: { authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` } })).json()) as { link: string }).link);
      const c = (await lanGet(link.pathname + link.search)).cookie;
      expect((await lanGet("/api/session", c)).status).toBe(200);
      return c;
    };
    const start = w.clock.ms;
    // idle: 19 min is fine, 21 min more without use is not (the policy alone would allow 7 days)
    const idle = await lanSignIn();
    w.clock.ms = start + 19 * MIN;
    expect((await lanGet("/api/session", idle)).status).toBe(200);
    w.clock.ms = start + 40 * MIN;
    expect((await lanGet("/api/session", idle)).status).toBe(401);
    // max: used every 15 min, it still ends 2 h after sign-in (the policy alone would allow 30 days)
    const used = await lanSignIn();
    const signedIn = w.clock.ms;
    for (let t = 15; t <= 115; t += 15) { w.clock.ms = signedIn + t * MIN; expect((await lanGet("/api/session", used)).status).toBe(200); }
    w.clock.ms = signedIn + 2 * HOUR + MIN;
    expect((await lanGet("/api/session", used)).status).toBe(401);
    // the local sign-in, under the same policy, is still alive after both
    expect(await w.alive(w.owner)).toBe(200);
  });
});
