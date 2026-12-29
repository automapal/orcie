// D107: the Tailscale listener over HTTP (design docs/design/d107-tailscale.md, and the ARCHITECTURE row's tests). A fake
// `tailscale serve status` and a real loopback listener; requests carry the Host and X-Forwarded-For that serve would send.
// Author: automapal-backend-dev.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { createServer as netServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import { base32Decode, codeAt } from "../../src/domain/totp.js";

const NAME = "box.tail1234.ts.net";
let dir = "", keyDir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of [dir, keyDir]) if (d) rmSync(d, { recursive: true, force: true }); dir = keyDir = ""; });

const freePort = () => new Promise<number>((ok) => { const s = netServer().listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => ok(p)); }); });
const serveCfg = (port: number, funnel = false) => ({
  TCP: { "443": { HTTPS: true } },
  Web: { [`${NAME}:443`]: { Handlers: { "/": { Proxy: `http://127.0.0.1:${port}` } } } },
  ...(funnel ? { AllowFunnel: { [`${NAME}:443`]: true } } : {}),
});

type Res = { status: number; headers: Record<string, string | string[] | undefined>; body: string };
/** A request to 127.0.0.1:port with exactly the headers given (Host included), as tailscaled would forward it. */
const raw = (port: number, method: string, path: string, headers: Record<string, string>, body?: string) => new Promise<Res>((ok, bad) => {
  const r = request({ host: "127.0.0.1", port, method, path, headers, setHost: false }, (res) => {
    let b = ""; res.setEncoding("utf8"); res.on("data", (c) => (b += c)); res.on("end", () => ok({ status: res.statusCode ?? 0, headers: res.headers, body: b }));
  });
  r.on("error", bad);
  if (body !== undefined) r.write(body);
  r.end();
});
/** A live-view WebSocket upgrade on the Tailscale listener, as tailscaled would forward it; the answer's status. */
const upgrade = (port: number, h: Record<string, string>) => new Promise<number>((ok, bad) => {
  const r = request({ host: "127.0.0.1", port, path: "/api/agents/cy/browser/live", setHost: false,
    headers: { Host: NAME, "X-Forwarded-For": "100.64.0.7", Origin: `https://${NAME}`, Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", ...h } });
  r.on("response", (res) => { res.resume(); ok(res.statusCode ?? 0); }); r.on("upgrade", (res, sock) => { sock.destroy(); ok(res.statusCode ?? 0); }); r.on("error", bad); r.end();
});
const code = (r: Res) => { try { return (JSON.parse(r.body) as { code?: string; error?: string }).code ?? (JSON.parse(r.body) as { error?: string }).error; } catch { return undefined; } };

async function boot(status: { current: unknown }, everyMs = 40) {
  dir = mkdtempSync(join(tmpdir(), "orcie-d107-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-d107k-"));
  const port = await freePort();
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "server.key"),
    tailscale: { on: true, port, name: NAME, statusRead: async () => status.current, statusEveryMs: everyMs } });
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const local = await ownerSession(srv.url, dir, false);
  const ts = (method: string, path: string, h: Record<string, string> = {}, body?: string) =>
    raw(port, method, path, { Host: NAME, "X-Forwarded-For": "100.64.0.7", ...h }, body);
  const mint = async () => {
    const r = await fetch(`${srv!.url}/api/local-signin/new?tailscale=1`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
    expect(r.status).toBe(200);
    return new URL(((await r.json()) as { link: string }).link);
  };
  const signIn = async () => {
    const link = await mint();
    expect(link.host).toBe(NAME);
    const r = await ts("GET", `${link.pathname}${link.search}`);
    expect(r.status).toBe(303);
    const set = ([] as string[]).concat(r.headers["set-cookie"] ?? []);
    const c = set.find((x) => x.startsWith("orcie_ts_sid="))!;
    expect(c).toMatch(/; Secure/);
    expect(c).not.toMatch(/Domain=/i);
    return c.split(";")[0]!;
  };
  return { port, ts, mint, signIn, local, token };
}

describe("D107: the Tailscale listener", () => {
  it("is remote level: one Host, the tailnet name; X-Forwarded-For required; the public route list; identity headers ignored; 127.0.0.1 only", { timeout: 60_000 }, async () => {
    const status = { current: serveCfg(0) as unknown };
    const { port, ts } = await boot(status);
    status.current = serveCfg(port);
    expect((await ts("GET", "/api/session", { Host: "localhost" })).status).toBe(421);
    expect((await ts("GET", "/api/session", { Host: `${NAME}.evil.example` })).status).toBe(421);
    expect((await raw(port, "GET", "/api/session", { Host: NAME })).status).toBe(400); // no X-Forwarded-For
    expect(code(await raw(port, "GET", "/api/session", { Host: NAME }))).toBe("no_client_address");
    expect((await ts("GET", "/api/status")).status).toBe(404); // a local-only route
    expect((await ts("POST", "/host-hook/decide", { Origin: `https://${NAME}` }, "{}")).status).toBe(404); // never the loopback host routes, though tailscaled is loopback
    const plain = await ts("GET", "/api/session");
    const forged = await ts("GET", "/api/session", { "Tailscale-User-Login": "owner@example.com", "Tailscale-User-Name": "Owner" });
    expect([forged.status, forged.body]).toEqual([plain.status, plain.body]); // nobody signed in by a header
    expect((await ts("GET", "/api/auth/methods")).body).toContain('"google":false');
    // Only 127.0.0.1: the same port on another loopback address isn't ours.
    await expect(raw(port, "GET", "/api/session", { Host: NAME }).then(() => "ok")).resolves.toBe("ok");
    // Another address of this machine gets no answer: refused (Linux), or no route and a timeout (macOS has only 127.0.0.1 on lo0).
    const reach = (host: string) => new Promise<string>((ok) => {
      const r = request({ host, port, path: "/api/session", headers: { Host: NAME }, timeout: 1500 }, (res) => { res.resume(); ok("answered"); });
      r.on("timeout", () => { r.destroy(); ok("not ours"); }); r.on("error", () => ok("not ours")); r.end();
    });
    const lanIp = Object.values(networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal)?.address;
    for (const host of ["127.0.0.2", ...(lanIp ? [lanIp] : [])]) expect([host, await reach(host)]).toEqual([host, "not ours"]);
  });

  it("signs in with a one-time link minted on this machine, only there; the cookie is bound to the tailnet name; two-step is required", { timeout: 60_000 }, async () => {
    const status = { current: undefined as unknown };
    const b = await boot(status, 10_000);
    status.current = serveCfg(b.port);
    const cookie = await b.signIn();
    // Two-step not set up: nothing but the session itself.
    const r = await b.ts("GET", "/api/agents", { cookie });
    expect([r.status, code(r)]).toEqual([403, "2fa_setup_required"]);
    expect((await b.ts("GET", "/api/session", { cookie })).body).toContain('"via":"tailscale"');
    // The link works once, and only on this listener.
    const link = await b.mint();
    expect((await b.ts("GET", `${link.pathname}${link.search}`)).status).toBe(303);
    expect((await b.ts("GET", `${link.pathname}${link.search}`)).status).toBe(401);
    const link2 = await b.mint();
    expect((await fetch(`${srv!.url}${link2.pathname}${link2.search}`, { redirect: "manual" })).status).toBe(404);
    // The live view's WebSocket asks for the code too, and refuses the wrong Host or Origin first.
    const up = (h: Record<string, string>) => upgrade(b.port, { cookie, ...h });
    expect(await up({})).toBe(403);
    expect(await up({ Host: "localhost" })).toBe(421);
    expect(await up({ Origin: "http://localhost" })).toBe(403);
    // Cookies don't cross: the Tailscale one is nobody on the local port, the local one nobody here.
    const onLocal = await fetch(`${srv!.url}/api/session`, { headers: { cookie: cookie.replace("orcie_ts_sid", "orcie_sid") } });
    expect(onLocal.status).toBe(401);
    const localCookie = b.local.cookie.split(";")[0]!.split("=")[1]!;
    expect((await b.ts("GET", "/api/session", { cookie: `orcie_ts_sid=${localCookie}` })).status).toBe(401);
    // A request on the local port with Tailscale's headers is still local.
    const s = await fetch(`${srv!.url}/api/session`, { headers: { cookie: b.local.cookie, "Tailscale-User-Login": "x@example.com", "X-Forwarded-For": "100.64.0.7" } });
    expect(((await s.json()) as { via?: string }).via).toBe("local");
  });

  // #7541: the sign-in audit row names the session's public id, never the forwarded address. [automapal-orcie-be-4]
  it("#1660: the tailscale.signin audit row carries the session's public id, never the address", { timeout: 60_000 }, async () => {
    const status = { current: undefined as unknown };
    const b = await boot(status, 10_000);
    status.current = serveCfg(b.port);
    await b.signIn();
    const { entries } = await (await fetch(`${srv!.url}/api/audit?limit=50`, { headers: { cookie: b.local.cookie } })).json() as { entries: Array<{ kind: string; detail: string }> };
    const rows = entries.filter((e) => e.kind === "tailscale.signin");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.detail).not.toBe("");
    expect(rows[0]!.detail).not.toMatch(/\d{1,3}(\.\d{1,3}){3}|::1\b|::ffff|from /i);
  });
  it("30 failures lock sign-in on this listener for everyone, whatever X-Forwarded-For says; this computer still signs in", { timeout: 60_000 }, async () => {
    const status = { current: undefined as unknown };
    const b = await boot(status, 10_000);
    status.current = serveCfg(b.port);
    for (let i = 0; i < 30; i++) expect((await b.ts("GET", `/api/tailscale-signin?token=wrong${i}`, { "X-Forwarded-For": `100.64.1.${i}` })).status).toBe(401);
    const link = await b.mint();
    const locked = await b.ts("GET", `${link.pathname}${link.search}`, { "X-Forwarded-For": "100.64.9.9" });
    expect([locked.status, code(locked)]).toEqual([429, "tailscale_locked"]);
    expect(locked.body).toContain("This computer and your cloud address still work");
    const v = (await (await fetch(`${srv!.url}/api/tailscale`, { headers: { cookie: b.local.cookie } })).json()) as { lockedUntil?: string };
    expect(Date.parse(v.lockedUntil ?? "")).toBeGreaterThan(Date.now());
    expect((await ownerSession(srv!.url, dir, false)).cookie).toMatch(/^\w+=./); // the local listener signs in as before
  });

  it("bad two-step codes count toward the cap; a write without Origin is refused (QA on 993a9f81)", { timeout: 60_000 }, async () => {
    const status = { current: undefined as unknown };
    const b = await boot(status, 10_000);
    status.current = serveCfg(b.port);
    // Two-step is set up on this computer (never over Tailscale).
    const h0 = { "content-type": "application/json", cookie: b.local.cookie, "x-csrf-token": b.local.csrf };
    const secret = ((await (await fetch(`${srv!.url}/api/2fa/enroll`, { method: "POST", headers: h0, body: "{}" })).json()) as { secret: string }).secret;
    expect((await fetch(`${srv!.url}/api/2fa/confirm`, { method: "POST", headers: h0, body: JSON.stringify({ code: codeAt(base32Decode(secret), Math.floor(Date.now() / 30_000)) }) })).status).toBe(200);
    const cookie = await b.signIn();
    const csrf = (JSON.parse((await b.ts("GET", "/api/session", { cookie })).body) as { csrfToken: string }).csrfToken;
    const bad = JSON.stringify({ code: "000000" });
    const verify = (h: Record<string, string>) => b.ts("POST", "/api/2fa/verify", { cookie, "x-csrf-token": csrf, "content-type": "application/json", "content-length": String(Buffer.byteLength(bad)), ...h }, bad);
    const noOrigin = await verify({});
    expect([noOrigin.status, code(noOrigin)]).toEqual([403, "bad_origin"]);
    // 3 bad codes, each from another forged address, and 27 bad links make 30: the listener locks.
    for (let i = 0; i < 3; i++) expect((await verify({ Origin: `https://${NAME}`, "X-Forwarded-For": `100.64.2.${i}` })).status).toBe(400);
    for (let i = 0; i < 27; i++) expect((await b.ts("GET", `/api/tailscale-signin?token=wrong${i}`, { "X-Forwarded-For": `100.64.3.${i}` })).status).toBe(401);
    const link = await b.mint();
    const locked = await b.ts("GET", `${link.pathname}${link.search}`);
    expect([locked.status, code(locked)]).toEqual([429, "tailscale_locked"]);
  });

  it("answers 503 while funnel reaches our port or after two failed status reads, and again once a read is good", { timeout: 60_000 }, async () => {
    const status = { current: undefined as unknown };
    const b = await boot(status, 30);
    const until = async (want: number) => { for (let i = 0; i < 100; i++) { const r = await b.ts("GET", "/api/session"); if (r.status === want) return r; await new Promise((ok) => setTimeout(ok, 20)); } throw new Error(`never ${want}`); };
    // Booted with a failing read: one failure alone still answers; the next makes it 503.
    expect(code(await until(503))).toBe("tailscale_status_unknown");
    expect(await upgrade(b.port, {})).toBe(503); // the live view's WebSocket too (QA on 993a9f81)
    status.current = serveCfg(b.port);
    await until(401);
    status.current = serveCfg(b.port, true);
    expect(code(await until(503))).toBe("tailscale_funnel_on");
    expect(await upgrade(b.port, {})).toBe(503);
    const view = (await (await fetch(`${srv!.url}/api/tailscale`, { headers: { cookie: b.local.cookie } })).json()) as Record<string, unknown>;
    expect(view).toMatchObject({ on: true, name: NAME, port: b.port, funnel: true, pointsHere: true });
    status.current = serveCfg(b.port);
    await until(401);
  });
});
