// #1660 slice 3 (d1660-sessions.md §4, §7 device list) [automapal-orcie-be-4]: GET /api/me/sessions lists a person's own signed-in
// devices (browser, last active, address or network label, from local rules only); DELETE /api/me/sessions/:id signs out that one
// device. The address never leaves: plugin calls, hook headers and audit rows carry none (the relay side is in c1-instance.test.ts).
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import dns from "node:dns";
import net from "node:net";
import tls from "node:tls";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MySession, PluginGrants } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createPluginRoutes, type MountedPlugin } from "../../src/adapters/plugin-routes.js";
import { createRouteRegistry } from "../../src/route-registry.js";
import type { InstalledPlugin } from "../../src/domain/plugin-host.js";
import type { PluginProcess, PluginProcessSpec } from "../../src/ports.js";
import { keyPath, ownerSession } from "../../test-support/browser-auth.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const W = { idleMs: 7 * DAY, maxMs: 30 * DAY, renew: true, recheckMs: 15 * MIN, graceMs: HOUR, geo: "off" as const };
const IP = /\d{1,3}(\.\d{1,3}){3}|::1\b|::ffff/i;

let dir = "", keyDir = "", srv: RunningServer | undefined, hookServer: Server | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await srv?.stop(); srv = undefined;
  await new Promise<void>((r) => (hookServer ? hookServer.close(() => r()) : r())); hookServer = undefined;
  for (const d of [dir, keyDir]) if (d) rmSync(d, { recursive: true, force: true });
  dir = ""; keyDir = "";
});

class FakePlugin implements PluginProcess {
  calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  private out?: (c: string) => void;
  private exit?: (c: number | null) => void;
  private next = 1000;
  constructor(readonly spec: PluginProcessSpec, readonly handlers: Record<string, (p: Record<string, unknown>, fp: FakePlugin) => unknown>) {}
  write(line: string) {
    const m = JSON.parse(line) as Record<string, unknown>;
    if (typeof m.method !== "string") return;
    this.calls.push({ method: m.method, params: m.params as Record<string, unknown> });
    const h = this.handlers[m.method];
    if (!h || m.id === undefined) return;
    void Promise.resolve().then(async () => { this.reply({ jsonrpc: "2.0", id: m.id, result: await h(m.params as Record<string, unknown>, this) }); });
  }
  reply(m: object) { this.out?.(`${JSON.stringify(m)}\n`); }
  call(method: string, params: object) { this.reply({ jsonrpc: "2.0", id: this.next++, method, params }); }
  onStdout(cb: (c: string) => void) { this.out = cb; }
  onStderr() { /* unused */ }
  onExit(cb: (c: number | null) => void) { this.exit = cb; }
  kill() { this.exit?.(null); }
}
const grants: PluginGrants = { ports: { signin: [{ id: "main", label: "Acme" }] }, net: ["login.acme.example"], secrets: [], people: ["link"] };
const installed: InstalledPlugin = { pluginId: "acme", packageDir: "/srv/plugins/acme", entry: "index.js", grants };

type Who = { cookie: string; csrf: string };
async function boot(withPlugin = false) {
  dir = mkdtempSync(join(tmpdir(), "orcie-1660d-"));
  const key = keyPath(); keyDir = dirname(dirname(key));
  const procs: FakePlugin[] = [];
  const handlers = {
    initialize: (_p: unknown, fp: FakePlugin) => { fp.call("register", { port: "signin", id: "main", label: "Acme" }); fp.call("ready", {}); return {}; },
    "signin.begin": () => ({ url: "https://login.acme.example/auth" }),
    "signin.complete": () => ({ sub: "u-42", email: "ann@acme.example" }),
  };
  srv = await startServer({
    port: 0, dataDir: dir, testLogin: true, serverKeyPath: key,
    ...(withPlugin ? { plugins: { installed: [installed], processes: (spec: PluginProcessSpec) => { const p = new FakePlugin(spec, handlers); procs.push(p); return p; }, signedIn: async () => ({ ok: true as const, personId: "owner" }) } } : {}),
  });
  const url = srv.url;
  const owner = await ownerSession(url, dir, true);
  const api = (w: Who | undefined, method: string, path: string, body?: unknown) => fetch(`${url}${path}`, {
    method, redirect: "manual", headers: { "content-type": "application/json", ...(w ? { cookie: w.cookie, "x-csrf-token": w.csrf } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const login = async (as: Record<string, string>): Promise<Who & { id: string }> => {
    const r = await fetch(`${url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify(as) });
    const cookie = (r.headers.getSetCookie().find((c) => /^(__Host-)?sid=/.test(c)) ?? "").split(";")[0]!;
    const me = (await (await fetch(`${url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string; personId: string };
    // A second owner device: mark it past two-step, as a real sign-in would be (the test login never is).
    if (as.as === "owner") sql("UPDATE web_sessions SET passed=1 WHERE person_id='owner'");
    return { cookie, csrf: me.csrfToken, id: me.personId };
  };
  const mine = async (w: Who) => { const r = await api(w, "GET", "/api/me/sessions"); expect(r.status).toBe(200); return ((await r.json()) as { sessions: MySession[] }).sessions; };
  const alive = async (w: Who) => (await fetch(`${url}/api/session`, { headers: { cookie: w.cookie } })).status;
  const audit = async () => ((await (await api(owner, "GET", "/api/audit")).json()) as { entries: Array<{ kind: string; detail?: string }> }).entries;
  const sql = (q: string, ...a: string[]) => { const db = new DatabaseSync(join(dir, "orcie.db")); try { db.prepare(q).run(...a); } finally { db.close(); } };
  return { url, owner, api, login, mine, alive, audit, sql, procs };
}

describe("#1660 GET /api/me/sessions", { timeout: 60_000 }, () => {
  it("lists only my own sessions with device, source, times, address and which one is this; geo off gives no network label", async () => {
    const w = await boot();
    const second = await w.login({ as: "owner" });
    const mia = await w.login({ as: "person", email: "mia@example.com" });
    expect((await w.api(w.owner, "PATCH", `/api/people/${mia.id}`, { state: "approved" })).status).toBe(200);
    const list = await w.mine(w.owner);
    expect(list).toHaveLength(2);
    for (const s of list) {
      expect(Object.keys(s).sort()).toEqual(["createdAt", "current", "device", "id", "ip", "lastUsedAt", "network", "source", "sourceLabel"]);
      expect(s).toMatchObject({ source: "automapal", sourceLabel: null, ip: "127.0.0.1", network: null });
      expect(s.id).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
      expect(Number.isNaN(Date.parse(s.createdAt)) || Number.isNaN(Date.parse(s.lastUsedAt))).toBe(false);
    }
    expect(list.filter((s) => s.current)).toHaveLength(1);
    // The other device sees the same two, the other one marked as its own.
    const fromSecond = await w.mine(second);
    expect(fromSecond.map((s) => s.id).sort()).toEqual(list.map((s) => s.id).sort());
    expect(fromSecond.find((s) => s.current)!.id).not.toBe(list.find((s) => s.current)!.id);
    // A member sees only theirs, never the owner's.
    const hers = await w.mine(mia);
    expect(hers).toHaveLength(1);
    expect(list.some((s) => s.id === hers[0]!.id)).toBe(false);
    expect((await w.api(undefined, "GET", "/api/me/sessions")).status).toBe(401);
  });

  it("geo local labels this computer's address 'local' from fixed ranges", async () => {
    const w = await boot();
    expect((await w.api(w.owner, "PUT", "/api/settings/sessions", { workspace: { ...W, geo: "local" } })).status).toBe(200);
    expect((await w.mine(w.owner)).map((s) => s.network)).toEqual(["local"]);
  });

  it("makes no network call while listing (no DNS, no socket, no fetch)", async () => {
    const w = await boot();
    expect((await w.api(w.owner, "PUT", "/api/settings/sessions", { workspace: { ...W, geo: "local" } })).status).toBe(200);
    const u = new URL(w.url);
    // The request goes out before the spies, on a socket opened first, so only the server's own calls can trip them.
    const agentSocket = net.connect(Number(u.port), u.hostname);
    await new Promise<void>((r) => agentSocket.once("connect", () => r()));
    const spies = [
      vi.spyOn(globalThis, "fetch"), vi.spyOn(dns, "lookup"), vi.spyOn(dns.promises, "lookup"), vi.spyOn(dns, "resolve"),
      vi.spyOn(net, "connect"), vi.spyOn(net, "createConnection"), vi.spyOn(tls, "connect"),
    ];
    const body = await new Promise<string>((resolve, reject) => {
      const rq = request({ createConnection: () => agentSocket, host: u.hostname, port: u.port, path: "/api/me/sessions", headers: { cookie: w.owner.cookie } }, (res) => {
        let b = ""; res.on("data", (d) => { b += d; }); res.on("end", () => resolve(b));
      });
      rq.on("error", reject); rq.end();
    });
    expect((JSON.parse(body) as { sessions: MySession[] }).sessions[0]).toMatchObject({ network: "local", ip: "127.0.0.1" });
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    agentSocket.destroy();
  });

  it("a plugin source shows the plugin's label; plugin calls during its sign-in carry no address", async () => {
    const w = await boot(true);
    for (let i = 0; i < 100; i++) {
      const r = ((await (await w.api(w.owner, "GET", "/api/settings/signin")).json()) as { sources: Array<{ id: string; state: string }> }).sources.find((x) => x.id === "acme--main");
      if (r?.state === "ok") break;
      await new Promise((res) => setTimeout(res, 20));
    }
    expect((await w.api(w.owner, "PUT", "/api/settings/signin/acme--main", { enabled: true })).status).toBe(200);
    const start = await fetch(`${w.url}/plugins/acme/signin/start?entry=main`, { redirect: "manual", headers: { "x-forwarded-for": "198.51.100.4", "x-real-ip": "198.51.100.4" } });
    const cookie = (start.headers.getSetCookie().find((x) => x.includes("orcie_plugin_signin=")) ?? "").split(";")[0]!;
    const state = String(w.procs.flatMap((p) => p.calls).filter((x) => x.method === "signin.begin").at(-1)!.params.state);
    await fetch(`${w.url}/plugins/acme/signin/callback?state=${state}&code=c1`, { redirect: "manual", headers: { cookie } });
    const calls = w.procs.flatMap((p) => p.calls).filter((c) => c.method.startsWith("signin."));
    expect(calls.some((c) => c.method === "signin.complete")).toBe(true);
    // The redirect names this server's own address; the client's must not appear anywhere.
    expect(JSON.stringify(calls).replaceAll(w.url, "")).not.toMatch(/198\.51\.100|127\.0\.0\.1|::1\b|::ffff/i);
    // The label comes from the sign-in source list (a local read), the row's source naming the plugin's entry.
    w.sql("UPDATE web_sessions SET source='acme--main'");
    expect((await w.mine(w.owner)).map((s) => [s.source, s.sourceLabel])).toEqual([["acme--main", "Acme"]]);
  });
});

describe("#1660 DELETE /api/me/sessions/:id", { timeout: 60_000 }, () => {
  it("signs out that one device; the others stay; audited with the public id only", async () => {
    const w = await boot();
    const b = await w.login({ as: "owner" }), c = await w.login({ as: "owner" });
    const target = (await w.mine(b)).find((s) => s.current)!;
    const r = await w.api(w.owner, "DELETE", `/api/me/sessions/${target.id}`);
    expect(r.status).toBe(204);
    expect(r.headers.getSetCookie()).toEqual([]);
    expect([await w.alive(b), await w.alive(c), await w.alive(w.owner)]).toEqual([401, 200, 200]);
    expect((await w.mine(w.owner)).map((s) => s.id)).not.toContain(target.id);
    const revoked = (await w.audit()).filter((e) => e.kind === "session.revoked");
    expect(revoked.map((e) => e.detail)).toEqual([`self ${target.id}`]);
    // Gone already, someone else's, or not an id at all: the same 404.
    expect((await w.api(w.owner, "DELETE", `/api/me/sessions/${target.id}`)).status).toBe(404);
    expect((await w.api(w.owner, "DELETE", "/api/me/sessions/not-an-id!")).status).toBe(404);
  });

  it("someone else's session is 404 and stays signed in", async () => {
    const w = await boot();
    const mia = await w.login({ as: "person", email: "mia@example.com" });
    expect((await w.api(w.owner, "PATCH", `/api/people/${mia.id}`, { state: "approved" })).status).toBe(200);
    const hers = (await w.mine(mia))[0]!;
    const r = await w.api(w.owner, "DELETE", `/api/me/sessions/${hers.id}`);
    expect([r.status, await r.json()]).toEqual([404, { error: "not_found", code: "not_found" }]);
    expect(await w.alive(mia)).toBe(200);
    const mine = (await w.mine(w.owner))[0]!;
    expect((await w.api(mia, "DELETE", `/api/me/sessions/${mine.id}`)).status).toBe(404);
    expect(await w.alive(w.owner)).toBe(200);
  });

  it("this device: signed out, the cookie cleared; needs the CSRF token", async () => {
    const w = await boot();
    const b = await w.login({ as: "owner" });
    const me = (await w.mine(b)).find((s) => s.current)!;
    expect((await w.api({ cookie: b.cookie, csrf: "wrong" }, "DELETE", `/api/me/sessions/${me.id}`)).status).toBe(403);
    expect(await w.alive(b)).toBe(200);
    const r = await w.api(b, "DELETE", `/api/me/sessions/${me.id}`);
    expect(r.status).toBe(204);
    expect(r.headers.getSetCookie().some((x) => /^(__Host-)?sid=;.*Max-Age=0/.test(x))).toBe(true);
    expect([await w.alive(b), await w.alive(w.owner)]).toEqual([401, 200]);
  });

  it("no audit row names an address, sign-ins included", async () => {
    const w = await boot();
    await w.login({ as: "owner" });
    const one = (await w.mine(w.owner)).find((s) => !s.current)!;
    expect((await w.api(w.owner, "DELETE", `/api/me/sessions/${one.id}`)).status).toBe(204);
    for (const e of await w.audit()) expect(`${e.kind} ${e.detail ?? ""}`).not.toMatch(IP);
  });
});

describe("#1660 plugin hooks get no client address", () => {
  it("drops the client-address headers, the configured one included", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const p: MountedPlugin = {
      id: "acme", enabled: true, net: [], people: [], ports: { hooks: [{ path: "inbound" }] },
      async call(_m, params) { calls.push(params as Record<string, unknown>); return { status: 200, body: "" }; },
    };
    const routes = createPluginRoutes({
      registry: createRouteRegistry(), plugins: () => [p],
      audit: { record: () => undefined, recent: () => [] } as never,
      origin: () => "https://orcie.example", signedIn: async () => ({ ok: true, personRef: "p-1" }), clientKey: () => "c-1",
      ipHeaders: ["x-my-client-addr"],
    });
    hookServer = createServer((req, res) => { void routes.handle(req, res); });
    await new Promise<void>((r) => hookServer!.listen(0, "127.0.0.1", () => r()));
    const port = (hookServer.address() as AddressInfo).port;
    const headers = {
      "orcie-client-ip": "198.51.100.1", "cf-connecting-ip": "198.51.100.2", "x-real-ip": "198.51.100.3", "true-client-ip": "198.51.100.4",
      "x-forwarded-for": "198.51.100.5", forwarded: "for=198.51.100.6", "x-my-client-addr": "198.51.100.7", "x-kept": "yes", "content-length": "2",
    };
    await new Promise<void>((resolve, reject) => {
      const rq = request({ host: "127.0.0.1", port, method: "POST", path: "/plugins/acme/hook/inbound", headers }, (res) => { res.resume(); res.on("end", () => resolve()); });
      rq.on("error", reject); rq.end("{}");
    });
    const sent = calls[0]!["headers"] as Record<string, string>;
    expect(sent["x-kept"]).toBe("yes");
    expect(JSON.stringify(sent)).not.toMatch(/198\.51\.100/);
  });
});
