// D107 (Author: automapal-backend-dev): the Tailscale listener. `tailscale serve` forwards the tailnet name's https to a loopback
// port; every request there is a public request under the tailnet name (one Host, Origin, the public routes, the owner's
// two-step, never local trust), with its own sessions, the last X-Forwarded-For entry as the client, and no Google.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import { base32Decode, codeAt } from "../src/domain/totp.js";
import { createFakeIdp } from "../src/adapters/google-idp.js";
import { openFileCredentials } from "../src/adapters/file-credentials.js";

const TS = "mac.tail1234.ts.net";
const TS_ORIGIN = `https://${TS}`;
const PUB = "app.example.com";
let dir: string, keyDir: string, srv: RunningServer | undefined;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-ts-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-tskey-")); });
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); rmSync(keyDir, { recursive: true, force: true }); });

const start = async (o: { publicToo?: boolean; google?: boolean } = {}) => {
  if (o.google) { const c = openFileCredentials(dir, "default"); c.put("signin", "google-client-id", "123-abc.apps.googleusercontent.com"); c.put("signin", "google-client-secret", "GOCSPX-secretvalue"); }
  srv = await startServer({ port: 0, dataDir: dir, serverKeyPath: join(keyDir, "automapal-orcie", "server.key"), tailscaleHost: "Mac.Tail1234.ts.net", tailscalePort: 0, ...(o.publicToo ? { publicHost: PUB, publicPort: 0 } : {}), ...(o.google ? { googleIdp: createFakeIdp({ now: () => new Date() }) } : {}) });
  return srv;
};
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();

interface Res { status: number; headers: Record<string, string | string[] | undefined>; body: string }
function raw(base: string, method: string, path: string, headers: Array<[string, string]>, body?: string): Promise<Res> {
  const u = new URL(base);
  return new Promise((ok, bad) => {
    const r = request({ host: u.hostname, port: Number(u.port), method, path, setHost: false }, (res) => {
      let b = ""; res.setEncoding("utf8"); res.on("data", (d: string) => { b += d; }); res.on("end", () => ok({ status: res.statusCode ?? 0, headers: res.headers, body: b }));
    });
    r.on("error", bad);
    for (const [k, v] of headers) r.appendHeader(k, v);
    if (body !== undefined) { r.setHeader("Content-Length", Buffer.byteLength(body)); r.end(body); } else r.end();
  });
}
/** A request as tailscale serve sends it: the tailnet Host and X-Forwarded-For ending in the visitor's address. */
const ts = (method: string, path: string, headers: Array<[string, string]> = [], body?: string) =>
  raw(srv!.tailscaleListenUrl!, method, path, [["Host", TS], ...(headers.some(([k]) => k.toLowerCase() === "x-forwarded-for") ? [] : [["X-Forwarded-For", "100.64.0.7"] as [string, string]]), ...headers], body);
const cookieOf = (r: Res) => String([r.headers["set-cookie"]].flat()[0] ?? "").split(";")[0]!;
const tsLink = async (s: RunningServer) => {
  const r = await fetch(`${s.url}/api/local-signin/new?tailscale=1`, { method: "POST", headers: { authorization: `Bearer ${token()}` } });
  expect(r.status).toBe(200);
  return (await r.json() as { link: string }).link;
};
async function enrolLocally(s: RunningServer): Promise<Buffer> {
  const link = await (await fetch(`${s.url}/api/local-signin/new`, { method: "POST", headers: { authorization: `Bearer ${token()}` } })).json() as { link: string };
  const l = await fetch(link.link, { redirect: "manual" });
  const cookie = (l.headers.get("set-cookie") ?? "").split(";")[0]!;
  const csrf = (await (await fetch(`${s.url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string }).csrfToken;
  const h = { "content-type": "application/json", cookie, "x-csrf-token": csrf };
  const e = await (await fetch(`${s.url}/api/2fa/enroll`, { method: "POST", headers: h, body: "{}" })).json() as { secret: string };
  const key = base32Decode(e.secret);
  expect((await fetch(`${s.url}/api/2fa/confirm`, { method: "POST", headers: h, body: JSON.stringify({ code: codeAt(key, Math.floor(Date.now() / 30_000)) }) })).status).toBe(200);
  return key;
}

describe("D107 Tailscale listener", () => {
  it("refuses to start with a name that isn't a tailnet name, or with test login", async () => {
    await expect(startServer({ port: 0, dataDir: dir, tailscaleHost: "app.example.com", tailscalePort: 0 })).rejects.toThrow(/ts\.net/);
    await expect(startServer({ port: 0, dataDir: dir, testLogin: true, tailscaleHost: TS, tailscalePort: 0 })).rejects.toThrow(/test login/);
  });

  it("answers only its own name, needs the visitor's address and an Origin on writes, and serves only the public routes", async () => {
    const s = await start();
    expect((await ts("GET", "/api/session")).status).toBe(401);
    expect((await raw(s.tailscaleListenUrl!, "GET", "/api/session", [["Host", "localhost"], ["X-Forwarded-For", "100.64.0.7"]])).status).toBe(421);
    expect((await raw(s.tailscaleListenUrl!, "GET", "/api/session", [["Host", "127.0.0.1"], ["X-Forwarded-For", "100.64.0.7"]])).status).toBe(421);
    expect((await raw(s.tailscaleListenUrl!, "GET", "/api/session", [["Host", TS], ["Host", TS], ["X-Forwarded-For", "100.64.0.7"]])).status).toBe(421);
    expect((await raw(s.tailscaleListenUrl!, "GET", "/api/session", [["Host", TS]])).status).toBe(400); // no X-Forwarded-For
    expect((await ts("POST", "/api/auth/password", [["content-type", "application/json"]], "{}")).status).toBe(403); // no Origin
    expect((await ts("POST", "/api/auth/password", [["content-type", "application/json"], ["Origin", "http://localhost"]], "{}")).status).toBe(403);
    // The local trust paths are not here: the service-token route, the host agents' tunnel, hook and MCP endpoints, a local sign-in link
    expect((await ts("POST", "/api/local-signin/new", [["authorization", `Bearer ${token()}`], ["Origin", TS_ORIGIN]])).status).toBe(404);
    for (const p of ["/host-model/v1/messages", "/host-hook/decide", "/host-mcp"]) expect((await ts("POST", p, [["Origin", TS_ORIGIN], ["content-type", "application/json"]], "{}")).status).toBe(404);
    // The tailnet name on the local port is refused too
    expect((await raw(s.url, "GET", "/api/session", [["Host", TS]])).status).toBe(421);
  });

  it("a sign-in link from the machine works once, on this listener only; two-step follows; the session isn't valid elsewhere", async () => {
    const s = await start({ publicToo: true });
    const key = await enrolLocally(s);
    const link = new URL(await tsLink(s));
    expect(link.origin).toBe(TS_ORIGIN);
    // Not on the public (cloud or L2.5) listener, nor the local one
    expect((await raw(s.publicListenUrl!, "GET", link.pathname + link.search, [["Host", PUB], ["CF-Connecting-IP", "192.0.2.10"]])).status).toBe(401);
    expect((await fetch(`${s.url}${link.pathname}${link.search}`, { redirect: "manual" })).status).toBe(404);
    const r = await ts("GET", link.pathname + link.search);
    expect(r.status).toBe(303);
    expect(String([r.headers["set-cookie"]].flat()[0])).toMatch(/; Secure/);
    expect(String([r.headers["set-cookie"]].flat()[0])).not.toMatch(/Domain=/i);
    expect((await ts("GET", link.pathname + link.search)).status).toBe(401); // used once
    // A public (L2.5) link doesn't work here
    const pl = new URL((await (await fetch(`${s.url}/api/local-signin/new?public=1`, { method: "POST", headers: { authorization: `Bearer ${token()}` } })).json() as { link: string }).link);
    expect((await ts("GET", pl.pathname + pl.search)).status).toBe(401);
    let cookie = cookieOf(r);
    // Two-step first
    const sess = JSON.parse((await ts("GET", "/api/session", [["Cookie", cookie]])).body) as { csrfToken: string; secondFactorPassed: boolean };
    expect(sess.secondFactorPassed).toBe(false);
    expect((await ts("GET", "/api/agents", [["Cookie", cookie]])).status).toBe(403);
    const v = await ts("POST", "/api/2fa/verify", [["Cookie", cookie], ["Origin", TS_ORIGIN], ["x-csrf-token", sess.csrfToken], ["content-type", "application/json"]], JSON.stringify({ code: codeAt(key, Math.floor(Date.now() / 30_000) + 1) }));
    expect(v.status).toBe(204);
    cookie = cookieOf(v) || cookie;
    expect((await ts("GET", "/api/agents", [["Cookie", cookie]])).status).toBe(200);
    // The same cookie on the public listener or the local port is nobody's
    expect((await raw(s.publicListenUrl!, "GET", "/api/agents", [["Host", PUB], ["CF-Connecting-IP", "192.0.2.10"], ["Cookie", cookie]])).status).toBe(401);
    expect((await fetch(`${s.url}/api/agents`, { headers: { cookie: cookie.replace(/^__Host-/, "") } })).status).toBe(401);
  });

  it("an owner without two-step set up reaches nothing but the setup routes", async () => {
    const s = await start();
    const link = new URL(await tsLink(s));
    const cookie = cookieOf(await ts("GET", link.pathname + link.search));
    const r = await ts("GET", "/api/agents", [["Cookie", cookie]]);
    expect(r.status).toBe(403);
    expect(r.body).toContain("2fa_setup_required");
  });

  it("Google is not offered on the tailnet name, and Tailscale's identity headers sign nobody in", async () => {
    const s = await start({ publicToo: true, google: true });
    expect(JSON.parse((await raw(s.publicListenUrl!, "GET", "/api/auth/methods", [["Host", PUB], ["CF-Connecting-IP", "192.0.2.10"]])).body)).toEqual({ google: true }); // configured
    expect(JSON.parse((await ts("GET", "/api/auth/methods")).body)).toEqual({ google: false });
    const g = await ts("GET", "/api/auth/google/start");
    expect(g.status).toBe(302);
    expect(g.headers.location).toBe("/?signin=failed");
    const who = await ts("GET", "/api/session", [["Tailscale-User-Login", "owner@example.com"], ["Tailscale-User-Name", "Owner"]]);
    expect(who.status).toBe(401);
  });

  it("QA on dc1b85a7: the last X-Forwarded-For entry is the rate-limit bucket; a forged leading entry changes nothing", async () => {
    await start();
    const tryOnce = (xff: string, email: string) => ts("POST", "/api/auth/password", [["content-type", "application/json"], ["Origin", TS_ORIGIN], ["X-Forwarded-For", xff]], JSON.stringify({ email, password: "wrong-password-123" }));
    // 20 failures from one visitor (100.64.0.9), each with a different forged leading entry and a different email
    for (let i = 0; i < 20; i++) expect((await tryOnce(`198.51.100.${i}, 100.64.0.9`, `p${i}@example.com`)).status).toBe(401);
    expect((await tryOnce("198.51.100.200, 100.64.0.9", "fresh@example.com")).status).toBe(429); // blocked: same last entry
    expect((await tryOnce("100.64.0.9", "fresh2@example.com")).status).toBe(429);
    expect((await tryOnce("100.64.0.9, 100.64.0.10", "fresh3@example.com")).status).toBe(401); // another visitor: own bucket
  });

  it("the local sign-in route says when the Tailscale address is off", async () => {
    const s = await startServer({ port: 0, dataDir: dir, serverKeyPath: join(keyDir, "automapal-orcie", "server.key") }); srv = s;
    const r = await fetch(`${s.url}/api/local-signin/new?tailscale=1`, { method: "POST", headers: { authorization: `Bearer ${token()}` } });
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ code: "tailscale_off" });
    expect(s.tailscaleListenUrl).toBeUndefined();
  });
});
