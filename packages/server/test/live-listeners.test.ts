// `orcie lan on|off` and `orcie public tailscale on|off` apply to the running server (POST /api/listeners, local plus the service
// token), so neither needs `orcie restart` (the commander's D136 walk nit). Author: automapal-backend-dev.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer as netServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import { lanCommand, type Deps } from "../src/cli/ops.js";
import { openFileCredentials } from "../src/adapters/file-credentials.js";
import { FakeRuntime } from "../src/adapters/fake-runtime.js";
import type { Ifaces } from "../src/domain/lan-net.js";
import { keyPath } from "./browser-auth.js";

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
  return { lanPort, tsPort, token, listeners, mint, tsSignIn };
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
  });

  it("opens and closes the LAN listener the same way", { timeout: 60_000 }, async () => {
    const b = await boot();
    const lan = () => raw(b.lanPort, "/api/session", { Host: `${IP}:${b.lanPort}` });
    expect(await lan()).toBe("refused");
    expect((await b.listeners({ lan: { port: b.lanPort } })).status).toBe(200);
    const r = await lan();
    expect(r !== "refused" && r.status).toBe(401);
    expect(typeof (await b.mint("lan"))).toBe("object");
    expect((await b.listeners({ lan: null })).status).toBe(200);
    expect(await lan()).toBe("refused");
  });

  it("needs the service token on the local address; refuses a bad port or name; a busy port is 409 and leaves it off", { timeout: 60_000 }, async () => {
    const b = await boot();
    expect((await b.listeners({ lan: { port: b.lanPort } }, "")).status).toBe(401);
    expect((await b.listeners({ lan: { port: b.lanPort } }, "Bearer wrong")).status).toBe(401);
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
