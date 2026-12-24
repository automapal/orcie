// `orcie lan on|off` and `orcie public tailscale on|off` apply to the running server (POST /api/listeners, local plus the service
// token), so neither needs `orcie restart` (the commander's D136 walk nit). Author: automapal-backend-dev.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer as netServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { lanCommand, type Deps } from "../../src/cli/ops.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import type { Ifaces } from "../../src/domain/lan-net.js";
import { keyPath, ownerSession } from "../../test-support/browser-auth.js";

const NAME = "box.tail1234.ts.net";
const IP = "192.168.1.20";
const FAKE: Ifaces = { eth0: [{ address: IP, netmask: "255.255.255.0", family: "IPv4", internal: false, cidr: `${IP}/24` }] };
let dir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

const freePort = () => new Promise<number>((ok) => { const s = netServer().listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => ok(p)); }); });
type Res = { status: number; headers: Record<string, string | string[] | undefined>; body: string };
const raw = (port: number, path: string, headers: Record<string, string>) => new Promise<Res | "refused">((ok) => {
  const r = request({ host: "127.0.0.1", port, path, headers, setHost: false, timeout: 1500 }, (res) => {
    let b = ""; res.setEncoding("utf8"); res.on("data", (c) => (b += c)); res.on("end", () => ok({ status: res.statusCode ?? 0, headers: res.headers, body: b }));
  });
  r.on("timeout", () => { r.destroy(); ok("refused"); }); r.on("error", () => ok("refused")); r.end();
});
const serveCfg = (port: number) => ({ TCP: { "443": { HTTPS: true } }, Web: { [`${NAME}:443`]: { Handlers: { "/": { Proxy: `http://127.0.0.1:${port}` } } } } });

async function boot() {
  dir = mkdtempSync(join(tmpdir(), "orcie-live-"));
  const lanPort = await freePort(), tsPort = await freePort();
  const status = { current: serveCfg(tsPort) as unknown };
  // Both off at start; the test hooks (fake interfaces, a status reader) are what a live `on` uses.
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", serverKeyPath: keyPath(),
    lan: { on: false, port: lanPort, test: { ifaces: () => FAKE as never, listenOn: () => "127.0.0.1", sourceCheck: () => ({ ok: true }) } },
    tailscale: { on: false, port: tsPort, name: NAME, statusRead: async () => status.current, statusEveryMs: 10_000 } });
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const listeners = (body: unknown, auth = `Bearer ${token}`) => fetch(`${srv!.url}/api/listeners`, { method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body: JSON.stringify(body) });
  const mint = async (q: string) => { const r = await fetch(`${srv!.url}/api/local-signin/new?${q}=1`, { method: "POST", headers: { authorization: `Bearer ${token}` } }); return r.status === 200 ? new URL(((await r.json()) as { link: string }).link) : r.status; };
  const tsSignIn = async () => {
    const link = await mint("tailscale"); if (typeof link === "number") throw new Error(`mint ${link}`);
    const r = await raw(tsPort, `${link.pathname}${link.search}`, { Host: NAME, "X-Forwarded-For": "100.64.0.7" });
    if (r === "refused") throw new Error("refused");
    return String(([] as string[]).concat(r.headers["set-cookie"] ?? [])[0]).split(";")[0]!;
  };
  const lanSignIn = async () => {
    const link = await mint("lan"); if (typeof link === "number") throw new Error(`mint ${link}`);
    const r = await raw(lanPort, `${link.pathname}${link.search}`, { Host: `${IP}:${lanPort}` });
    if (r === "refused") throw new Error("refused");
    return String(([] as string[]).concat(r.headers["set-cookie"] ?? [])[0]).split(";")[0]!;
  };
  return { lanPort, tsPort, token, listeners, mint, tsSignIn, lanSignIn, status };
}

describe("live listeners: on and off without a restart", () => {
  it("opens and closes the Tailscale listener; off ends its sessions; on again doesn't bring them back", { timeout: 60_000 }, async () => {
    const b = await boot();
    const ts = () => raw(b.tsPort, "/api/session", { Host: NAME, "X-Forwarded-For": "100.64.0.7" });
    expect(await ts()).toBe("refused");
    expect(await b.mint("tailscale")).toBe(409);
    const on = await b.listeners({ tailscale: { port: b.tsPort, name: NAME } });
    expect(on.status).toBe(200);
    expect(await on.json()).toMatchObject({ tailscale: { on: true, port: b.tsPort, name: NAME }, lan: { on: false } });
    const cookie = await b.tsSignIn();
    const me = await raw(b.tsPort, "/api/session", { Host: NAME, "X-Forwarded-For": "100.64.0.7", cookie });
    expect(me !== "refused" && me.status).toBe(200);
    expect((await b.listeners({ tailscale: null })).status).toBe(200);
    expect(await ts()).toBe("refused");
    expect(await b.mint("tailscale")).toBe(409);
    expect((await b.listeners({ tailscale: { port: b.tsPort, name: NAME } })).status).toBe(200);
    const again = await raw(b.tsPort, "/api/session", { Host: NAME, "X-Forwarded-For": "100.64.0.7", cookie });
    expect(again !== "refused" && again.status).toBe(401); // turning it off signed that session out
    const early = await b.mint("tailscale");
    if (typeof early === "number") throw new Error("mint");
    expect((await b.listeners({ tailscale: null })).status).toBe(200);
    // A live on reads Tailscale's status before it opens: with funnel on, the very first request is refused (QA on 01631c1d).
    b.status.current = { ...serveCfg(b.tsPort), AllowFunnel: { [`${NAME}:443`]: true } };
    expect((await b.listeners({ tailscale: { port: b.tsPort, name: NAME } })).status).toBe(200);
    const first = await ts();
    expect(first !== "refused" && [first.status, (JSON.parse(first.body) as { code?: string }).code]).toEqual([503, "tailscale_funnel_on"]);
    b.status.current = serveCfg(b.tsPort);
    expect((await b.listeners({ tailscale: null })).status).toBe(200);
    expect((await b.listeners({ tailscale: { port: b.tsPort, name: NAME } })).status).toBe(200);
    const old = await raw(b.tsPort, `${early.pathname}${early.search}`, { Host: NAME, "X-Forwarded-For": "100.64.0.7" });
    expect(old !== "refused" && old.status).toBe(401); // a link made before off doesn't work after on
  });

  it("opens and closes the LAN listener the same way", { timeout: 60_000 }, async () => {
    const b = await boot();
    const lan = () => raw(b.lanPort, "/api/session", { Host: `${IP}:${b.lanPort}` });
    expect(await lan()).toBe("refused");
    expect((await b.listeners({ lan: { port: b.lanPort } })).status).toBe(200);
    const r = await lan();
    expect(r !== "refused" && r.status).toBe(401);
    const cookie = await b.lanSignIn();
    const me = await raw(b.lanPort, "/api/session", { Host: `${IP}:${b.lanPort}`, cookie });
    expect(me !== "refused" && me.status).toBe(200);
    const early = await b.mint("lan"); // made before off
    expect((await b.listeners({ lan: null })).status).toBe(200);
    expect(await lan()).toBe("refused");
    expect((await b.listeners({ lan: { port: b.lanPort } })).status).toBe(200);
    const after = await raw(b.lanPort, "/api/session", { Host: `${IP}:${b.lanPort}`, cookie });
    expect(after !== "refused" && after.status).toBe(401); // off signed the LAN session out (QA on 01631c1d)
    if (typeof early === "number") throw new Error("mint");
    const old = await raw(b.lanPort, `${early.pathname}${early.search}`, { Host: `${IP}:${b.lanPort}` });
    expect(old !== "refused" && old.status).toBe(401); // and a link made before off doesn't work after on
  });

  it("needs the service token on the local address; refuses a bad port or name; a busy port is 409 and leaves it off", { timeout: 60_000 }, async () => {
    const b = await boot();
    expect((await b.listeners({ lan: { port: b.lanPort } }, "")).status).toBe(401);
    expect((await b.listeners({ lan: { port: b.lanPort } }, "Bearer wrong")).status).toBe(401);
    // Not a local request (a proxy header): refused even with the right token (QA on 01631c1d).
    const proxied = await fetch(`${srv!.url}/api/listeners`, { method: "POST", headers: { authorization: `Bearer ${b.token}`, "content-type": "application/json", "x-forwarded-for": "203.0.113.9" }, body: JSON.stringify({ lan: { port: b.lanPort } }) });
    expect(proxied.status).toBe(401);
    // An owner session that passed two-step doesn't stand in for the token, nor for being on this computer (QA on 95aba16c: the
    // route is CSRF-exempt, so the token and the local check are the real guards).
    const owner = await ownerSession(srv!.url, dir, true);
    const asOwner = (auth: string, extra: Record<string, string> = {}) => fetch(`${srv!.url}/api/listeners`, { method: "POST", headers: { ...(auth ? { authorization: auth } : {}), cookie: owner.cookie, "content-type": "application/json", ...extra }, body: JSON.stringify({ lan: { port: b.lanPort } }) });
    expect((await asOwner("")).status).toBe(401);
    expect((await asOwner("Bearer wrong")).status).toBe(401);
    const proxiedOwner = await fetch(`${srv!.url}/api/listeners`, { method: "POST", headers: { authorization: `Bearer ${b.token}`, cookie: owner.cookie, "content-type": "application/json", "x-forwarded-for": "203.0.113.9" }, body: JSON.stringify({ lan: { port: b.lanPort } }) });
    expect(proxiedOwner.status).toBe(401);
    expect(await raw(b.lanPort, "/api/session", { Host: `${IP}:${b.lanPort}` })).toBe("refused"); // and nothing opened
    expect((await b.listeners({ lan: { port: 80 } })).status).toBe(400);
    expect((await b.listeners({ tailscale: { port: b.tsPort, name: "evil.example.com" } })).status).toBe(400);
    expect((await b.listeners({ tailscale: { port: Number(new URL(srv!.url).port), name: NAME } })).status).toBe(400); // Orcie's own port
    const busy = netServer(); await new Promise<void>((ok) => busy.listen(b.tsPort, "127.0.0.1", () => ok()));
    try {
      const r = await b.listeners({ tailscale: { port: b.tsPort, name: NAME } });
      expect(r.status).toBe(409);
      expect(await r.json()).toMatchObject({ code: "listener_failed", tailscale: { on: false } });
      expect(await b.mint("tailscale")).toBe(409);
    } finally { await new Promise<void>((ok) => busy.close(() => ok())); }
  });

  it("the CLI applies it to the running Orcie, and says when it can't", { timeout: 60_000 }, async () => {
    const b = await boot();
    const port = Number(new URL(srv!.url).port);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ version: 1, port, mode: "fake", image: "orcie-agent:1", model: "m" }));
    const out: string[] = [];
    const deps: Deps = {
      root: dir, dataDir: dir, workspaceId: "default", credentials: openFileCredentials(dir, "default"), runtime: new FakeRuntime(), nodeVersion: "v22.1.0",
      log: (l) => out.push(l), ask: async (_q, f) => f, confirm: async (_q, f) => f,
      run: async () => ({ code: 0, stdout: "", stderr: "" }), portFree: async () => true, get: async () => undefined,
      post: async (u, h, o) => { const r = await fetch(u, { method: "POST", headers: { ...h, "content-type": "application/json" }, ...(o?.json !== undefined ? { body: JSON.stringify(o.json) } : {}) }); return { status: r.status, body: await r.json().catch(() => undefined) }; },
      spawnServer: () => 1, alive: () => false, signal: () => {}, sleep: async () => {}, signInClaude: async () => {},
    };
    expect(await lanCommand(deps, ["on", `--port=${b.lanPort}`])).toBe(0);
    expect(out.join("\n")).toContain("Applied now");
    const r = await raw(b.lanPort, "/api/session", { Host: `${IP}:${b.lanPort}` });
    expect(r !== "refused" && r.status).toBe(401);
    out.length = 0;
    expect(await lanCommand(deps, ["off"])).toBe(0);
    expect(out.join("\n")).toContain("Applied now");
    expect(await raw(b.lanPort, "/api/session", { Host: `${IP}:${b.lanPort}` })).toBe("refused");
    // Not running: the next start applies it.
    await srv!.stop(); srv = undefined;
    out.length = 0;
    expect(await lanCommand({ ...deps, post: async () => undefined }, ["on", `--port=${b.lanPort}`])).toBe(0);
    expect(out.join("\n")).toContain("applies this at the next start");
    // An older server (no such route): restart.
    out.length = 0;
    expect(await lanCommand({ ...deps, post: async () => ({ status: 404, body: undefined }) }, ["off"])).toBe(0);
    expect(out.join("\n")).toContain("run `orcie restart`");
  });
});

describe("sessions.deleteHost", () => {
  it("ends only that host's sign-ins, and never the local address's (an empty host)", async () => {
    const { openSqliteWebSessions } = await import("../../src/adapters/sqlite-web-sessions.js");
    const d = mkdtempSync(join(tmpdir(), "orcie-dh-"));
    try {
      const st = openSqliteWebSessions(d, "default");
      const add = (k: string, host: string) => st.add(k, { csrf: "c", created: 1, last: 1, passed: true, personId: "owner", publicId: k, host, device: "", deviceNew: false }, 100);
      add("local", ""); add("lan", "\u0001lan"); add("ts", "\u0001ts:box.tail1234.ts.net");
      expect(st.deleteHost("")).toEqual([]);
      expect(st.deleteHost("\u0001lan")).toEqual(["lan"]);
      expect(st.list().map((r) => r.keyHash).sort()).toEqual(["local", "ts"]);
      st.close();
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
  it("#82 [automapal-orcie-be-3]: deleteHostPrefix ends the hosts under a prefix except the kept one, never the local address's", async () => {
    const { openSqliteWebSessions } = await import("../../src/adapters/sqlite-web-sessions.js");
    const d = mkdtempSync(join(tmpdir(), "orcie-dhp-"));
    try {
      const st = openSqliteWebSessions(d, "default");
      const add = (k: string, host: string) => st.add(k, { csrf: "c", created: 1, last: 1, passed: true, personId: "owner", publicId: k, host, device: "", deviceNew: false }, 100);
      add("local", ""); add("lan", "\u0001lan"); add("old", "\u0001lan-tls"); add("a", "\u0001lan-tls:8443"); add("b", "\u0001lan-tls:9443");
      expect(st.deleteHostPrefix("")).toEqual([]);
      expect(st.deleteHostPrefix("\u0001lan-tls", "\u0001lan-tls:9443").sort()).toEqual(["a", "old"]);
      expect(st.list().map((r) => r.keyHash).sort()).toEqual(["b", "lan", "local"]);
      expect(st.deleteHostPrefix("\u0001lan-tls")).toEqual(["b"]);
      expect(st.list().map((r) => r.keyHash).sort()).toEqual(["lan", "local"]);
      st.close();
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});
