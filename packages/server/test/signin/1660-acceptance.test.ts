// #1660 acceptance audit [automapal-orcie-be-3]: one test per acceptance criterion of issue #1660 (docs/design/d1660-sessions.md
// §7), against main as it is. A plain `it` is a criterion main meets; each `it.fails` marks a gap, with the reason on the line
// above it. The two §6 session-ended codes were gaps and are met now (be3/1660-codes). The web half (the three messages in en and zh-CN) is apps/web/test/app/1660-acceptance.test.tsx.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Duplex } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PLUGIN_API_VERSION, SIGNIN_UNAVAILABLE_HEADER, type PluginGrants } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import type { InstalledPlugin } from "../../src/domain/plugin-host.js";
import type { AgentContainers } from "../../src/domain/agent-containers.js";
import type { BrowserLiveStream, PluginProcess, PluginProcessSpec } from "../../src/ports.js";
import { openSqliteSigninSources } from "../../src/adapters/sqlite-signin-sources.js";
import { keyPath, ownerSession } from "../../test-support/browser-auth.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const W = { idleMs: 7 * DAY, maxMs: 30 * DAY, renew: true, recheckMs: 15 * MIN, graceMs: HOUR, geo: "off" as const };

let dir = "", keyDir = "", srv: RunningServer | undefined;
afterEach(async () => {
  await srv?.stop(); srv = undefined;
  for (const d of [dir, keyDir]) if (d) rmSync(d, { recursive: true, force: true });
  dir = ""; keyDir = "";
});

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

type Who = { cookie: string; csrf: string };
async function boot() {
  dir = mkdtempSync(join(tmpdir(), "orcie-1660acc-"));
  const key = keyPath(); keyDir = dirname(dirname(key));
  const clock = { ms: Date.now() };
  const opts = { port: 0, dataDir: dir, testLogin: true, serverKeyPath: key, containers: containers(), browserAvailable: true, clock: { now: () => new Date(clock.ms) } };
  srv = await startServer(opts);
  let url = srv.url;
  const owner = await ownerSession(url, dir, true);
  const api = (w: Who | undefined, method: string, path: string, body?: unknown) => fetch(`${url}${path}`, {
    method, headers: { "content-type": "application/json", ...(w ? { cookie: w.cookie, "x-csrf-token": w.csrf } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const login = async (as: Record<string, string>, ua?: string): Promise<Who & { id: string }> => {
    const r = await fetch(`${url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}`, ...(ua ? { "user-agent": ua } : {}) }, body: JSON.stringify(as) });
    const cookie = (r.headers.getSetCookie().find((c) => /^(__Host-)?sid=/.test(c)) ?? "").split(";")[0]!;
    const me = (await (await fetch(`${url}/api/session`, { headers: { cookie, ...(ua ? { "user-agent": ua } : {}) } })).json()) as { csrfToken: string; personId: string };
    return { cookie, csrf: me.csrfToken, id: me.personId };
  };
  const member = async (email: string) => {
    const m = await login({ as: "person", email });
    expect((await api(owner, "PATCH", `/api/people/${m.id}`, { state: "approved" })).status).toBe(200);
    return m;
  };
  /** Agent Cy with a browser, reporting to the person (a member opens the live view of an agent that reports to them, #1780). */
  const cyFor = async (personId: string) => {
    expect((await api(owner, "POST", "/api/agents", { name: "Cy", providerId: "fake", web: true, browser: true })).status).toBe(201);
    const first = await api(owner, "PATCH", "/api/agents/cy", { org: { managerPerson: personId } });
    expect(first.status).toBe(409);
    const confirmAgents = ((await first.json()) as { agents: Array<{ id: string }> }).agents.map((a) => a.id);
    expect((await api(owner, "PATCH", "/api/agents/cy", { org: { managerPerson: personId }, confirmAgents })).status).toBe(200);
  };
  /** An open GET /api/events stream; `ended()` is true once the server closed it. */
  const sse = async (w: Who) => {
    const r = await fetch(`${url}/api/events`, { headers: { cookie: w.cookie } });
    expect(r.status).toBe(200);
    const s = { ended: false };
    const rd = r.body!.getReader();
    void (async () => { for (;;) if ((await rd.read()).done) break; })().catch(() => {}).finally(() => { s.ended = true; });
    return s;
  };
  const alive = async (w: Who) => (await fetch(`${url}/api/session`, { headers: { cookie: w.cookie } })).status;
  const live = async (w: Who) => {
    const host = new URL(url).host;
    const c = await openWs(`${url}/api/agents/cy/browser/live`, { host, origin: `http://${host}`, cookie: w.cookie });
    expect(c.status).toBe(101);
    return c;
  };
  /** Stops the server and starts it again on the same data dir and key, as a restart or an update does. */
  const restart = async () => { await srv!.stop(); srv = await startServer(opts); url = srv.url; };
  return { get url() { return url; }, owner, api, login, member, cyFor, sse, alive, live, restart, clock };
}

describe("#1660 acceptance: idle 7 d / max 30 d (mocked clock)", () => {
  it("activity on day 29 keeps the session, day 31 asks to sign in, 8 idle days ask", async () => {
    const w = await boot();
    expect((await w.api(w.owner, "PUT", "/api/settings/sessions", { workspace: W })).status).toBe(200);
    const start = w.clock.ms;
    const idle = await w.login({ as: "owner" });
    for (let d = 6; d <= 29; d += 6) { w.clock.ms = start + d * DAY; expect(await w.alive(w.owner)).toBe(200); }
    w.clock.ms = start + 29 * DAY;
    expect(await w.alive(w.owner)).toBe(200);
    w.clock.ms = start + 8 * DAY;
    expect(await w.alive(idle)).toBe(401);
    w.clock.ms = start + 31 * DAY;
    expect(await w.alive(w.owner)).toBe(401);
  });
});

describe("#1660 acceptance: a restart keeps sign-in", () => {
  it("a signed-in browser is still signed in after the server restarts on the same data dir", async () => {
    const w = await boot();
    const mia = await w.member("mia@example.com");
    await w.restart();
    expect(await w.alive(w.owner)).toBe(200);
    expect(await w.alive(mia)).toBe(200);
    expect((await w.api(w.owner, "GET", "/api/settings/sessions")).status).toBe(200);
  });
});

describe("#1660 acceptance: force sign-out and deactivation end every session within 5 s, including WebSockets", () => {
  it("force sign-out closes SSE and the live view (two sessions) 1008 signed_out within 5 s", async () => {
    const w = await boot();
    const mia = await w.member("mia@example.com");
    const mia2 = await w.login({ as: "person", email: "mia@example.com" });
    await w.cyFor(mia.id);
    const view = await w.live(mia), events = await w.sse(mia2);
    const t0 = Date.now();
    expect((await w.api(w.owner, "POST", `/api/people/${mia.id}/signout`)).status).toBe(204);
    expect(await until(() => view.closeCode !== undefined && events.ended)).toBe(true);
    expect([view.closeCode, view.closeReason]).toEqual([1008, "signed_out"]);
    expect(view.closedAt! - t0).toBeLessThan(5000);
    expect([await w.alive(mia), await w.alive(mia2), await w.alive(w.owner)]).toEqual([401, 401, 200]);
  });

  it("deactivation (state disabled) closes the person's SSE and live view 1008 signed_out within 5 s; the owner's stays", async () => {
    const w = await boot();
    const mia = await w.member("mia@example.com");
    await w.cyFor(mia.id);
    const view = await w.live(mia), events = await w.sse(mia), keep = await w.live(w.owner);
    const t0 = Date.now();
    expect((await w.api(w.owner, "PATCH", `/api/people/${mia.id}`, { state: "disabled" })).status).toBe(200);
    expect(await until(() => view.closeCode !== undefined && events.ended)).toBe(true);
    expect([view.closeCode, view.closeReason]).toEqual([1008, "signed_out"]);
    expect(view.closedAt! - t0).toBeLessThan(5000);
    expect(await w.alive(mia)).toBe(401);
    expect(keep.closeCode).toBeUndefined();
    keep.sock?.destroy();
  });
});

describe("#1660 acceptance: device list", () => {
  it("lists browser, last active and IP for each device with no outside lookup; ending one leaves the others", async () => {
    const w = await boot();
    const ua = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
    const a = await w.login({ as: "person", email: "mia@example.com" }, ua);
    expect((await w.api(w.owner, "PATCH", `/api/people/${a.id}`, { state: "approved" })).status).toBe(200);
    const b = await w.login({ as: "person", email: "mia@example.com" }, ua);
    const real = globalThis.fetch;
    const outside: string[] = [];
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation((u, init) => {
      if (!String(u instanceof Request ? u.url : u).startsWith(w.url)) outside.push(String(u));
      return real(u, init);
    });
    let list: Array<{ id: string; device: string; lastUsedAt: string; ip: string | null; network: string | null; current: boolean }>;
    try {
      const r = await w.api(a, "GET", "/api/me/sessions");
      expect(r.status).toBe(200);
      list = ((await r.json()) as { sessions: typeof list }).sessions;
    } finally { spy.mockRestore(); }
    expect(outside).toEqual([]);
    expect(list).toHaveLength(2);
    for (const s of list) {
      expect(s.device).not.toBe("");
      expect(Number.isNaN(Date.parse(s.lastUsedAt))).toBe(false);
      expect(s.ip).toMatch(/127\.0\.0\.1/);
    }
    const other = list.find((s) => !s.current)!;
    expect((await w.api(a, "DELETE", `/api/me/sessions/${other.id}`)).status).toBeLessThan(300);
    expect([await w.alive(a), await w.alive(b)]).toEqual([200, 401]);
  });
});

describe("#1660 acceptance: the three errors (server answers)", () => {
  // d1660 §6: 401 {code: "session_expired"} lets the web sign out at once without the bare-401 re-check.
  it("an expired session answers 401 {code: session_expired}", async () => {
    const w = await boot();
    expect((await w.api(w.owner, "PUT", "/api/settings/sessions", { workspace: W })).status).toBe(200);
    w.clock.ms += 8 * DAY;
    const r = await fetch(`${w.url}/api/session`, { headers: { cookie: w.owner.cookie } });
    expect(r.status).toBe(401);
    expect(await r.json()).toMatchObject({ code: "session_expired" });
  });

  it("a signed-out session answers 401 {code: signed_out}", async () => {
    const w = await boot();
    const mia = await w.member("mia@example.com");
    expect((await w.api(w.owner, "POST", `/api/people/${mia.id}/signout`)).status).toBe(204);
    const r = await fetch(`${w.url}/api/session`, { headers: { cookie: mia.cookie } });
    expect(r.status).toBe(401);
    expect(await r.json()).toMatchObject({ code: "signed_out" });
  });

  // #1660 §6 [automapal-orcie-be-3]: the code also on later requests, on non-GET routes, after an absolute expiry, a
  // deactivation and a revoked device; a cookie the server never issued (or no cookie) stays a bare 401.
  it("the code holds on later and non-GET requests, and for absolute expiry", async () => {
    const w = await boot();
    expect((await w.api(w.owner, "PUT", "/api/settings/sessions", { workspace: W })).status).toBe(200);
    const start = w.clock.ms;
    for (let d = 6; d <= 30; d += 6) { w.clock.ms = start + d * DAY; expect(await w.alive(w.owner)).toBe(200); }
    w.clock.ms = start + 31 * DAY;
    for (let i = 0; i < 2; i++) {
      const r = await fetch(`${w.url}/api/session`, { headers: { cookie: w.owner.cookie } });
      expect([r.status, await r.json()]).toEqual([401, { error: "session_expired", code: "session_expired" }]);
    }
    const p = await w.api(w.owner, "PUT", "/api/settings/sessions", { workspace: W });
    expect([p.status, await p.json()]).toEqual([401, { error: "session_expired", code: "session_expired" }]);
  });

  it("deactivation and a revoked device answer 401 {code: signed_out}", async () => {
    const w = await boot();
    const mia = await w.member("mia@example.com");
    expect((await w.api(w.owner, "PATCH", `/api/people/${mia.id}`, { state: "disabled" })).status).toBe(200);
    const r = await fetch(`${w.url}/api/session`, { headers: { cookie: mia.cookie } });
    expect([r.status, await r.json()]).toMatchObject([401, { code: "signed_out" }]);
    const a = await w.login({ as: "person", email: "ana@example.com" });
    expect((await w.api(w.owner, "PATCH", `/api/people/${a.id}`, { state: "approved" })).status).toBe(200);
    const b = await w.login({ as: "person", email: "ana@example.com" });
    const list = ((await (await w.api(a, "GET", "/api/me/sessions")).json()) as { sessions: Array<{ id: string; current: boolean }> }).sessions;
    expect((await w.api(a, "DELETE", `/api/me/sessions/${list.find((s) => !s.current)!.id}`)).status).toBeLessThan(300);
    const rb = await fetch(`${w.url}/api/session`, { headers: { cookie: b.cookie } });
    expect([rb.status, await rb.json()]).toMatchObject([401, { code: "signed_out" }]);
    expect(await w.alive(a)).toBe(200);
  });

  it("a cookie the server never issued, or none, answers a bare 401", async () => {
    const w = await boot();
    for (const headers of [{ cookie: w.owner.cookie.replace(/=([^;]*)/, "=nope0000000000000000000000000000000000000000") }, {}] as Array<Record<string, string>>) {
      const r = await fetch(`${w.url}/api/session`, { headers });
      expect(r.status).toBe(401);
      expect(await r.text()).not.toMatch(/session_expired|signed_out/);
    }
  });

  // D3667 slice 2 [automapal-orcie-be-2]: roles are fixed, so the refusal is a room owner's action asked by a room member.
  it("no permission answers 403 {code: forbidden_perm, perm} and the person stays signed in", async () => {
    const w = await boot();
    const mia = await w.member("mia@example.com");
    const room = (await (await w.api(w.owner, "POST", "/api/rooms", { title: "Ops", agentIds: [] })).json()) as { id: string };
    expect((await w.api(w.owner, "POST", `/api/rooms/${room.id}/invites`, { personId: mia.id })).status).toBeLessThan(300);
    expect((await w.api(mia, "GET", `/api/conversations/${room.id}/messages`)).status).toBe(200);
    const r = await w.api(mia, "GET", `/api/rooms/${room.id}/invites`);
    expect(r.status).toBe(403);
    expect(await r.json()).toMatchObject({ code: "forbidden_perm", perm: "room.manage" });
    expect((await w.api(w.owner, "PUT", "/api/roles/member", { perms: [] })).status).toBe(410);
    expect(await w.alive(mia)).toBe(200);
  });
});

// ---- plugin unreachable at re-check: an in-process fake plugin (as in test/plugins/1660-recheck.test.ts) ----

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
      try { const result = await h(m.params as Record<string, unknown>, this); if (result !== NO_ANSWER) this.reply({ jsonrpc: "2.0", id: m.id, result }); }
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
const NO_ANSWER = Symbol("no answer");
const grants: PluginGrants = { ports: { signin: [{ id: "main", label: "Acme" }] }, net: ["login.acme.example"], secrets: [], people: ["link"] };
const installed: InstalledPlugin = { pluginId: "acme", packageDir: "/srv/plugins/acme", entry: "index.js", grants };

async function bootPlugin(check: Handler) {
  dir = mkdtempSync(join(tmpdir(), "orcie-1660accp-"));
  const data = join(dir, "data");
  const s0 = openSqliteSigninSources(data, "default");
  s0.setEnabled("acme--main", true, new Date());
  s0.close();
  const clock = { ms: Date.now() };
  const procs: FakePlugin[] = [];
  const handlers: Record<string, Handler> = {
    initialize: (_p, fp) => { fp.call("register", { port: "signin", id: "main", label: "Acme" }); fp.call("ready", {}); return { api: PLUGIN_API_VERSION }; },
    "signin.begin": () => ({ url: "https://login.acme.example/auth" }),
    "signin.complete": () => ({ sub: "u-1", email: "ann@acme.example" }),
    "signin.check": (p, fp) => check(p, fp),
  };
  srv = await startServer({
    port: 0, dataDir: data, testLogin: true, serverKeyPath: join(dir, "key", "server.key"), ownerEmail: "Boss@Example.com", passwordLogN: 12,
    clock: { now: () => new Date(clock.ms) },
    plugins: { installed: [installed], processes: (spec: PluginProcessSpec) => { const p = new FakePlugin(spec, handlers); procs.push(p); return p; } },
  });
  const s = srv;
  const owner = await ownerSession(s.url, data, true);
  const json = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`${s.url}${path}`, { method, headers: { "content-type": "application/json", cookie: owner.cookie, "x-csrf-token": owner.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return (await r.json()) as { sources?: Array<{ id: string; state: string }> };
  };
  for (let i = 0; i < 100 && (await json("GET", "/api/settings/signin")).sources?.find((x) => x.id === "acme--main")?.state !== "ok"; i++) await new Promise((res) => setTimeout(res, 20));
  await json("PUT", "/api/settings/signin/acme--main", { joinPolicy: "auto", joinRole: "member" });
  const calls = (method: string) => procs.flatMap((p) => p.calls).filter((c) => c.method === method);
  const get = (path: string, cookie?: string) => fetch(`${s.url}${path}`, { redirect: "manual", ...(cookie ? { headers: { cookie } } : {}) });
  const start = await get("/plugins/acme/signin/start?entry=main");
  expect(start.status).toBe(302);
  const pc = (start.headers.getSetCookie().find((x) => x.includes("orcie_plugin_signin=")) ?? "").split(";")[0]!;
  const r = await get(`/plugins/acme/signin/callback?state=${String(calls("signin.begin").at(-1)!.params.state)}&code=c1`, pc);
  expect(r.status).toBe(302);
  const sid = r.headers.getSetCookie().map((c) => c.split(";")[0]!).find((c) => /^sid=./.test(c))!;
  return { clock, sid, get, calls };
}

describe("#1660 acceptance: plugin unreachable at re-check", () => {
  it("a plugin that does not answer (3 s timeout): still signed in, with the sign-in-unavailable notice header", async () => {
    const p = await bootPlugin(() => NO_ANSWER);
    p.clock.ms += 16 * MIN;
    const r = await p.get("/api/session", p.sid);
    expect(r.status).toBe(200);
    expect(r.headers.get(SIGNIN_UNAVAILABLE_HEADER)).toBe("acme--main");
    expect(p.calls("signin.check")).toHaveLength(1);
  });

  it("a plugin that crashes mid-check: still signed in within grace, with the header", async () => {
    const p = await bootPlugin((_x, fp) => { fp.kill(); return NO_ANSWER; });
    p.clock.ms += 16 * MIN;
    const r = await p.get("/api/session", p.sid);
    expect(r.status).toBe(200);
    expect(r.headers.get(SIGNIN_UNAVAILABLE_HEADER)).toBe("acme--main");
    // still inside the 1 h grace a while later
    p.clock.ms += 30 * MIN;
    expect((await p.get("/api/session", p.sid)).status).toBe(200);
  });
});
