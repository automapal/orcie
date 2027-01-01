// #1660 slice 5 [automapal-orcie-be-4]: the identity re-check (docs/design/d1660-sessions.md §3) and the plugin cookie strip (§1),
// behind the real server with an in-process fake plugin. A 1.1 plugin is asked `signin.check` when a session's check is due
// (older than `recheckMs`, or made before this start); `invalid` signs the person out with 401 `signed_out`; a plugin that can't
// answer puts the session in grace (the request goes on, `Orcie-Signin-Unavailable`, asked again at most once a minute). A 1.0
// plugin is never asked. A plugin reply that tries to set a cookie sets none and is audited once per plugin per start.
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import type { Duplex } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PLUGIN_API_VERSION, SIGNIN_UNAVAILABLE_HEADER, type PluginGrants } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import type { InstalledPlugin } from "../../src/domain/plugin-host.js";
import type { BrowserLiveStream, PluginProcess, PluginProcessSpec } from "../../src/ports.js";
import type { AgentContainers } from "../../src/domain/agent-containers.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import { openSqliteSigninSources } from "../../src/adapters/sqlite-signin-sources.js";
import { openSqliteWebSessions } from "../../src/adapters/sqlite-web-sessions.js";
import { replyCarriesCookie } from "../../src/adapters/plugin-routes.js";

let root = "";
let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (root) rmSync(root, { recursive: true, force: true }); root = ""; });

type Handler = (p: Record<string, unknown>, fp: FakePlugin) => unknown;
class FakePlugin implements PluginProcess {
  calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  private out?: (c: string) => void;
  private exit?: (c: number | null) => void;
  private next = 1000;
  constructor(readonly spec: PluginProcessSpec, readonly handlers: Record<string, Handler>) {}
  write(line: string) {
    const m = JSON.parse(line) as Record<string, unknown>;
    if (typeof m.method !== "string") return;
    this.calls.push({ method: m.method, params: m.params as Record<string, unknown> });
    const h = this.handlers[m.method];
    if (!h || m.id === undefined) return;
    void Promise.resolve().then(async () => {
      try { this.reply({ jsonrpc: "2.0", id: m.id, result: await h(m.params as Record<string, unknown>, this) }); }
      catch { this.reply({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "down" } }); }
    });
  }
  reply(m: object) { this.out?.(`${JSON.stringify(m)}\n`); }
  call(method: string, params: object) { this.reply({ jsonrpc: "2.0", id: this.next++, method, params }); }
  onStdout(cb: (c: string) => void) { this.out = cb; }
  onStderr() { /* unused */ }
  onExit(cb: (c: number | null) => void) { this.exit = cb; }
  kill() { this.exit?.(null); }
}
const grants: PluginGrants = { ports: { signin: [{ id: "main", label: "Acme" }], hooks: [{ path: "events" }] }, net: ["login.acme.example"], secrets: [], people: ["link"] };
const installed: InstalledPlugin = { pluginId: "acme", packageDir: "/srv/plugins/acme", entry: "index.js", grants };
const MIN = 60_000;

/** What the fake plugin answers; tests change it between requests. */
interface Script {
  api?: string;
  check: (p: Record<string, unknown>) => unknown;
  begin: () => unknown;
  hook: () => unknown;
}

async function boot(script: Script, dir?: string, startMs = Date.now(), reuse?: { cookie: string; csrf: string }, extra: Record<string, unknown> = {}) {
  if (!dir) {
    root = mkdtempSync(join(tmpdir(), "orcie-1660s5-"));
    dir = join(root, "data");
    const s0 = openSqliteSigninSources(dir, "default");
    s0.setEnabled("acme--main", true, new Date());
    s0.close();
  }
  const clock = { ms: startMs };
  const procs: FakePlugin[] = [];
  const handlers: Record<string, Handler> = {
    initialize: (_p, fp) => {
      fp.call("register", { port: "signin", id: "main", label: "Acme" });
      fp.call("register", { port: "hooks", path: "events" });
      fp.call("ready", {});
      return script.api === undefined ? {} : { api: script.api };
    },
    "signin.begin": () => script.begin(),
    "signin.complete": () => ({ sub: "u-1", email: "ann@acme.example" }),
    "signin.check": (p) => script.check(p),
    "hook.request": () => script.hook(),
  };
  srv = await startServer({
    port: 0, dataDir: dir, testLogin: true, serverKeyPath: join(root, "key", "server.key"), ownerEmail: "Boss@Example.com", passwordLogN: 12,
    clock: { now: () => new Date(clock.ms) },
    plugins: { installed: [installed], processes: (spec: PluginProcessSpec) => { const p = new FakePlugin(spec, handlers); procs.push(p); return p; } },
    ...extra,
  });
  const s = srv;
  const owner = reuse ?? await ownerSession(s.url, dir, true);
  const json = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`${s.url}${path}`, { method, headers: { "content-type": "application/json", cookie: owner.cookie, "x-csrf-token": owner.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return (await r.json()) as any;
  };
  const row = async () => ((await json("GET", "/api/settings/signin")).sources as any[]).find((x) => x.id === "acme--main");
  for (let i = 0; i < 100 && (await row())?.state !== "ok"; i++) await new Promise((res) => setTimeout(res, 20));
  const calls = (method: string) => procs.flatMap((p) => p.calls).filter((c) => c.method === method);
  const get = (path: string, cookie?: string) => fetch(`${s.url}${path}`, { redirect: "manual", ...(cookie ? { headers: { cookie } } : {}) });
  /** A whole plugin sign-in; returns the session cookie. */
  const signIn = async () => {
    const start = await get("/plugins/acme/signin/start?entry=main");
    expect(start.status).toBe(302);
    const cookie = (start.headers.getSetCookie().find((x) => x.includes("orcie_plugin_signin=")) ?? "").split(";")[0]!;
    const state = String(calls("signin.begin").at(-1)!.params.state);
    const r = await get(`/plugins/acme/signin/callback?state=${state}&code=c1`, cookie);
    expect(r.status).toBe(302);
    return r.headers.getSetCookie().map((c) => c.split(";")[0]!).find((c) => /^sid=./.test(c))!;
  };
  const audit = async () => (await json("GET", "/api/audit")).entries as Array<{ kind: string; detail?: string }>;
  const rows = () => { const w = openSqliteWebSessions(dir!, "default"); try { return w.list(); } finally { w.close(); } };
  await json("PUT", "/api/settings/signin/acme--main", { joinPolicy: "auto", joinRole: "member" });
  return { s, dir, clock, owner, get, signIn, calls, audit, rows };
}

const ok = () => ({ url: "https://login.acme.example/auth" });

/** A browser sidecar that is always there and sends only the RFB greeting (as in 1660-signout.test.ts). */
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
type Ws = { status: number; sock?: Duplex; closeCode?: number; closeReason?: string; closedAt?: number };
/** A WebSocket client that records the close frame's code and reason. */
function openWs(url: string, headers: Record<string, string>): Promise<Ws> {
  return new Promise((resolve) => {
    const c: Ws = { status: 0 };
    const req = request(url, { setHost: false, headers: { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-protocol": "binary", ...headers } });
    req.on("response", (r) => { c.status = r.statusCode ?? 0; r.resume(); resolve(c); });
    req.on("upgrade", (r, sock, head: Buffer) => {
      c.status = r.statusCode ?? 0; c.sock = sock;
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
const until = async (ok: () => boolean, ms = 5000) => { const t = Date.now(); while (!ok() && Date.now() - t < ms) await new Promise((r) => setTimeout(r, 20)); return ok(); };

describe("#1660 slice 5: the identity re-check", { timeout: 60_000 }, () => {
  it("asks a 1.1 plugin only when due; grace on error with the header, asked at most once a minute; invalid signs out", async () => {
    let answer: () => unknown = () => ({ valid: true });
    const w = await boot({ api: PLUGIN_API_VERSION, check: () => answer(), begin: ok, hook: () => ({ status: 204 }) });
    const sid = await w.signIn();
    const mine = () => w.rows().find((r) => r.source === "acme--main")!;
    const signedInAt = w.clock.ms;
    expect(mine().checkedAt).toBe(signedInAt);

    // Just signed in: not due, the plugin isn't asked.
    expect((await w.get("/api/session", sid)).status).toBe(200);
    expect(w.calls("signin.check")).toHaveLength(0);

    // Past recheckMs (15 min by default): asked once, with the sub and a personRef (never core's person id), and checked_at moves.
    w.clock.ms += 16 * MIN;
    let r = await w.get("/api/session", sid);
    expect(r.status).toBe(200);
    expect(r.headers.get(SIGNIN_UNAVAILABLE_HEADER)).toBeNull();
    expect(w.calls("signin.check")).toHaveLength(1);
    const asked = w.calls("signin.check")[0]!.params;
    expect(asked).toMatchObject({ id: "main", sub: "u-1" });
    expect(String(asked.personRef)).not.toBe(mine().personId);
    expect(mine().checkedAt).toBe(w.clock.ms);
    const goodAt = w.clock.ms;

    // The plugin errors: grace. The request goes on with the header; checked_at stays.
    answer = () => { throw new Error("down"); };
    w.clock.ms += 16 * MIN;
    r = await w.get("/api/session", sid);
    expect(r.status).toBe(200);
    expect(r.headers.get(SIGNIN_UNAVAILABLE_HEADER)).toBe("acme--main");
    expect(w.calls("signin.check")).toHaveLength(2);
    expect(mine()).toMatchObject({ checkedAt: goodAt, checkFailedAt: w.clock.ms, checkTriedAt: w.clock.ms });
    const failedAt = w.clock.ms;

    // Within the minute: not asked again, still the header.
    w.clock.ms += 30_000;
    r = await w.get("/api/session", sid);
    expect(r.status).toBe(200);
    expect(r.headers.get(SIGNIN_UNAVAILABLE_HEADER)).toBe("acme--main");
    expect(w.calls("signin.check")).toHaveLength(2);

    // A not-an-answer reply is a failure too; past graceMs (1 h) it still never signs out.
    answer = () => ({ valid: "yes" });
    w.clock.ms += 2 * 60 * MIN;
    r = await w.get("/api/session", sid);
    expect(r.status).toBe(200);
    expect(r.headers.get(SIGNIN_UNAVAILABLE_HEADER)).toBe("acme--main");
    expect(w.calls("signin.check")).toHaveLength(3);
    expect(mine()).toMatchObject({ checkedAt: goodAt, checkFailedAt: failedAt, checkTriedAt: w.clock.ms });

    // Back: the grace ends.
    answer = () => ({ valid: true });
    w.clock.ms += MIN + 1;
    r = await w.get("/api/session", sid);
    expect(r.headers.get(SIGNIN_UNAVAILABLE_HEADER)).toBeNull();
    expect(mine().checkFailedAt).toBeUndefined();
    expect(mine().checkTriedAt).toBeUndefined();
    expect(mine().checkedAt).toBe(w.clock.ms);

    // Invalid: 401 signed_out, the row is gone, audited once with the reason; the next request answers signed_out too, without a new ask. The plugin
    // answers slowly, so both parallel requests are waiting on the one ask they share.
    answer = () => new Promise((res) => setTimeout(() => res({ valid: false, reason: "revoked" }), 150));
    w.clock.ms += 16 * MIN;
    const publicId = mine().publicId;
    const out = await Promise.all([w.get("/api/session", sid), w.get("/api/session", sid)]);
    for (const o of out) {
      expect(o.status).toBe(401);
      expect(await o.json()).toEqual({ error: "signed_out", code: "signed_out" });
    }
    expect(w.calls("signin.check")).toHaveLength(5);
    expect(w.rows().some((x) => x.source === "acme--main")).toBe(false);
    expect((await w.audit()).filter((e) => e.kind === "session.ended" && e.detail === `${publicId} plugin_check revoked`)).toHaveLength(1);
    const after = await w.get("/api/session", sid);
    expect(after.status).toBe(401);
    expect(await after.json()).toEqual({ error: "signed_out", code: "signed_out" }); // #1660 §6 [automapal-orcie-be-3]: still says why
    expect(w.calls("signin.check")).toHaveLength(5);
  });

  it("an unnamed reason ends the session without one in the audit", async () => {
    const w = await boot({ api: "1.1.0", check: () => ({ valid: false, reason: "because" }), begin: ok, hook: () => ({ status: 204 }) });
    const sid = await w.signIn();
    const publicId = w.rows().find((r) => r.source === "acme--main")!.publicId;
    w.clock.ms += 16 * MIN;
    expect((await w.get("/api/session", sid)).status).toBe(401);
    expect((await w.audit()).some((e) => e.kind === "session.ended" && e.detail === `${publicId} plugin_check`)).toBe(true);
  });

  it("a 1.0 plugin is never asked; the check is recorded as passed", async () => {
    const w = await boot({ check: () => ({ valid: false }), begin: ok, hook: () => ({ status: 204 }) });
    const sid = await w.signIn();
    w.clock.ms += 16 * MIN;
    const r = await w.get("/api/session", sid);
    expect(r.status).toBe(200);
    expect(r.headers.get(SIGNIN_UNAVAILABLE_HEADER)).toBeNull();
    expect(w.calls("signin.check")).toHaveLength(0);
    expect(w.rows().find((x) => x.source === "acme--main")!.checkedAt).toBe(w.clock.ms);
  });

  it("a session checked before this start is due at once; a non-plugin session is never sent to a plugin", async () => {
    const script: Script = { api: "1.1.0", check: () => ({ valid: false, reason: "disabled" }), begin: ok, hook: () => ({ status: 204 }) };
    const w = await boot(script);
    const sid = await w.signIn();
    const ownerAt = w.rows().find((x) => x.personId === "owner")!;
    // Owner's (non-plugin) session past recheckMs: just recorded, no plugin asked.
    w.clock.ms += 16 * MIN;
    expect((await fetch(`${w.s.url}/api/session`, { headers: { cookie: w.owner.cookie } })).status).toBe(200);
    expect(w.calls("signin.check")).toHaveLength(0);
    expect(w.rows().find((x) => x.keyHash === ownerAt.keyHash)!.checkedAt).toBe(w.clock.ms);
    // A restart five minutes after the sign-in: the plugin session's check is well within recheckMs but older than this start,
    // so the first request asks the plugin.
    const signedInAt = w.rows().find((x) => x.source === "acme--main")!.checkedAt!;
    await srv!.stop(); srv = undefined;
    const w2 = await boot(script, w.dir, signedInAt + 5 * MIN, w.owner);
    const r = await w2.get("/api/session", sid);
    expect(w2.calls("signin.check")).toHaveLength(1);
    expect(r.status).toBe(401);
  });
});

describe("#1660 slice 5: the re-check on the live view and the link callback", { timeout: 60_000 }, () => {
  /** The plugin-signed-in member manages agent Cy, so its live view opens; `live(sid)` upgrades with that cookie. */
  async function liveWorld() {
    let answer: () => unknown = () => ({ valid: true });
    const w = await boot({ api: "1.1.0", check: () => answer(), begin: ok, hook: () => ({ status: 204 }) }, undefined, Date.now(), undefined, { containers: containers(), browserAvailable: true });
    const sid = await w.signIn();
    const mine = () => w.rows().find((r) => r.source === "acme--main");
    const personId = mine()!.personId;
    const call = (method: string, path: string, body?: unknown) => fetch(`${w.s.url}${path}`, { method, headers: { "content-type": "application/json", cookie: w.owner.cookie, "x-csrf-token": w.owner.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    expect((await call("POST", "/api/agents", { name: "Cy", providerId: "fake", web: true, browser: true })).status).toBe(201);
    const first = await call("PATCH", "/api/agents/cy", { org: { managerPerson: personId } });
    const confirmAgents = ((await first.json()) as { agents?: Array<{ id: string }> }).agents?.map((a) => a.id) ?? [];
    if (first.status === 409) expect((await call("PATCH", "/api/agents/cy", { org: { managerPerson: personId }, confirmAgents })).status).toBe(200);
    const host = new URL(w.s.url).host;
    const live = (cookie: string) => openWs(`${w.s.url}/api/agents/cy/browser/live`, { host, origin: `http://${host}`, cookie });
    const ended = async (publicId: string) => (await w.audit()).filter((e) => e.kind === "session.ended" && e.detail === `${publicId} plugin_check revoked`);
    return { w, sid, mine, live, ended, set: (a: () => unknown) => { answer = a; } };
  }

  it("the upgrade asks when due: invalid refuses it 401 and ends the session; valid opens it", async () => {
    const x = await liveWorld();
    const ok1 = await x.live(x.sid);
    expect(ok1.status).toBe(101);
    expect(x.w.calls("signin.check")).toHaveLength(0);
    ok1.sock!.destroy();
    x.set(() => ({ valid: false, reason: "revoked" }));
    x.w.clock.ms += 16 * MIN;
    const publicId = x.mine()!.publicId;
    const r = await x.live(x.sid);
    expect(r.status).toBe(401);
    expect(x.w.calls("signin.check")).toHaveLength(1);
    expect(x.mine()).toBeUndefined();
    expect(await x.ended(publicId)).toHaveLength(1);
  });

  it("a revoke found by an HTTP request closes the open live view 1008 signed_out right away (cutStreams)", async () => {
    const x = await liveWorld();
    const v = await x.live(x.sid);
    expect(v.status).toBe(101);
    x.set(() => ({ valid: false, reason: "revoked" }));
    x.w.clock.ms += 16 * MIN;
    const r = await x.w.get("/api/session", x.sid);
    const tResp = Date.now();
    expect(r.status).toBe(401);
    expect(await until(() => v.closeCode !== undefined)).toBe(true);
    expect([v.closeCode, v.closeReason]).toEqual([1008, "signed_out"]);
    // The view's own 1.5 s check would close it too, later: closing by the response (give or take 100 ms) is cutStreams.
    expect(v.closedAt! - tResp, "ms after the response").toBeLessThanOrEqual(100);
  });

  it("a live view making no HTTP requests is re-checked by its 1.5 s check: invalid closes it 1008 signed_out", async () => {
    const x = await liveWorld();
    const v = await x.live(x.sid);
    expect(v.status).toBe(101);
    const publicId = x.mine()!.publicId;
    x.set(() => ({ valid: false, reason: "revoked" }));
    x.w.clock.ms += 16 * MIN;
    expect(await until(() => v.closeCode !== undefined)).toBe(true);
    expect([v.closeCode, v.closeReason]).toEqual([1008, "signed_out"]);
    expect(x.w.calls("signin.check")).toHaveLength(1);
    expect(x.mine()).toBeUndefined();
    expect(await x.ended(publicId)).toHaveLength(1);
  });

  it("the link callback re-checks too: an invalid session ends there and is no session to link", async () => {
    const x = await liveWorld();
    const publicId = x.mine()!.publicId;
    x.set(() => ({ valid: false, reason: "revoked" }));
    x.w.clock.ms += 16 * MIN;
    const r = await x.w.get("/plugins/acme/link/callback?state=nope", x.sid);
    expect(r.status).toBe(302);
    expect(x.w.calls("signin.check")).toHaveLength(1);
    expect(x.mine()).toBeUndefined();
    expect(await x.ended(publicId)).toHaveLength(1);
  });
});

describe("#1660 slice 5: a plugin sets no cookie", { timeout: 60_000 }, () => {
  it("a hook reply's Set-Cookie is dropped and audited once per plugin per start", async () => {
    const w = await boot({ api: "1.1.0", check: () => ({ valid: true }), begin: ok, hook: () => ({ status: 200, headers: { "Set-Cookie": "sid=evil; Path=/" }, body: Buffer.from("hi").toString("base64") }) });
    for (let i = 0; i < 2; i++) {
      const r = await fetch(`${w.s.url}/plugins/acme/hook/events`, { method: "POST", body: "{}" });
      expect(r.status).toBe(200);
      expect(r.headers.getSetCookie()).toEqual([]);
      expect(await r.text()).toBe("hi");
    }
    expect((await w.audit()).filter((e) => e.kind === "plugin.cookie_dropped")).toEqual([expect.objectContaining({ detail: "acme" })]);
  });

  it("a signin.begin reply's cookie is dropped and audited; core's own sign-in cookie is the only one set", async () => {
    const w = await boot({ api: "1.1.0", check: () => ({ valid: true }), begin: () => ({ url: "https://login.acme.example/auth", cookie: "x=1", headers: { "set-cookie": "y=2" } }), hook: () => ({ status: 204 }) });
    const start = await w.get("/plugins/acme/signin/start?entry=main");
    expect(start.status).toBe(302);
    expect(start.headers.getSetCookie().map((c) => c.split("=")[0])).toEqual(["orcie_plugin_signin"]);
    await w.get("/plugins/acme/signin/start?entry=main");
    expect((await w.audit()).filter((e) => e.kind === "plugin.cookie_dropped" && e.detail === "acme")).toHaveLength(1);
  });

  it("replyCarriesCookie: cookie fields at the top or in headers, any case", () => {
    for (const r of [{ cookie: "a" }, { "Set-Cookie": "a" }, { setCookie: ["a"] }, { cookies: {} }, { headers: { "set-cookie": "a" } }, { Headers: { Cookie: "a" } }]) expect(replyCarriesCookie(r)).toBe(true);
    for (const r of [null, "set-cookie", [], { status: 200 }, { headers: "set-cookie" }, { headers: { "x-cookie-ish": "a" } }, { body: "set-cookie: a" }, { cookieJar: 1 }]) expect(replyCarriesCookie(r)).toBe(false);
  });
});

describe("#1660 slice 5: the store's check columns", () => {
  it("checked(passed) moves checked_at and ends the grace; checked(failed) keeps the first failure and the last try", () => {
    root = mkdtempSync(join(tmpdir(), "orcie-1660s5-"));
    const w = openSqliteWebSessions(join(root, "data"), "default");
    try {
      w.add("k1", { csrf: "c", created: 1, last: 1, passed: true, personId: "p1", publicId: "pub1", host: "", device: "", deviceNew: false, source: "acme--main", sub: "u-1", firstIp: "", lastIp: "", checkedAt: 1 }, 10);
      expect(w.get("k1")).toMatchObject({ checkedAt: 1 });
      w.checked("k1", 5, false);
      w.checked("k1", 9, false);
      expect(w.get("k1")).toMatchObject({ checkedAt: 1, checkFailedAt: 5, checkTriedAt: 9 });
      w.checked("k1", 12, true);
      const s = w.get("k1")!;
      expect(s.checkedAt).toBe(12);
      expect(s.checkFailedAt).toBeUndefined();
      expect(s.checkTriedAt).toBeUndefined();
    } finally { w.close(); }
  });
});
