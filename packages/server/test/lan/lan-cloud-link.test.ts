// #2787: Connect from the home network's plain-http page, device-code style. This server starts the link with the cloud; the page
// gets only the short code and the cloud's /link address; the owner approves at the cloud; the confirm on plain http needs a fresh
// two-step code. Through a real server with the LAN listener faked onto 127.0.0.1, as in lan-listener.test.ts.
// Author: automapal-orcie-be-2.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ownerSession } from "../../test-support/browser-auth.js";
import { runEnroll } from "../../src/cli/twofa-enroll-core.js";
import { base32Decode, codeAt } from "../../src/domain/totp.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import type { Ifaces } from "../../src/domain/lan-net.js";

const IP = "192.168.1.20";
const FAKE: Ifaces = { eth0: [{ address: IP, netmask: "255.255.255.0", family: "IPv4", internal: false, cidr: `${IP}/24` }] };
let dir = "", keyDir = "", srv: RunningServer | undefined, port = 0, nowMs = 0;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "orcie-lanlink-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-lanlinkkey-")); nowMs = Date.now();
});
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); rmSync(keyDir, { recursive: true, force: true }); });

const boot = async () => {
  srv = await startServer({
    port: 0, dataDir: dir, serverKeyPath: join(keyDir, "automapal-orcie", "server.key"), testLogin: true, clock: { now: () => new Date(nowMs) },
    lan: { on: true, port: 0, test: { ifaces: () => FAKE as never, listenOn: () => "127.0.0.1", sourceCheck: () => ({ ok: true }) } },
  });
  // LAN port 0: the system picks the listener's port at its bind, so none is probed and raced for; the route says which. [automapal-orcie-be-2]
  const st = await (await fetch(`${srv.url}/api/local-signin/new?lan-tls=1`, { method: "POST", headers: { authorization: `Bearer ${token()}` } })).json() as { on: boolean; port?: number };
  expect(st.on).toBe(true);
  port = st.port ?? 0;
  expect(port).toBeGreaterThan(0);
  return srv.testCloudNames!;
};

interface Res { status: number; headers: Record<string, string | string[] | undefined>; body: string; json: Record<string, any> }
const lanReq = (method: string, path: string, headers: Array<[string, string]>, body?: string): Promise<Res> => new Promise((ok, bad) => {
  const r = request({ host: "127.0.0.1", port, method, path, setHost: false }, (res) => {
    let b = ""; res.setEncoding("utf8"); res.on("data", (d: string) => { b += d; });
    res.on("end", () => { let json: Record<string, any> = {}; try { json = JSON.parse(b); } catch { /* not json */ } ok({ status: res.statusCode ?? 0, headers: res.headers, body: b, json }); });
  });
  r.on("error", bad);
  for (const [k, v] of headers) r.appendHeader(k, v);
  if (body !== undefined) { r.setHeader("Content-Length", Buffer.byteLength(body)); r.end(body); } else r.end();
});
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
const hostH = (): [string, string] => ["Host", `${IP}:${port}`];
const step = () => Math.floor(nowMs / 30_000);

/** A home-network session: the one-time link, then (once two-step is set up) the code at sign-in. */
interface Lan { get(path: string): Promise<Res>; post(path: string, body?: unknown): Promise<Res> }
async function lanOwner(secret?: Buffer): Promise<Lan> {
  const link = new URL((await (await fetch(`${srv!.url}/api/local-signin/new?lan=1`, { method: "POST", headers: { authorization: `Bearer ${token()}` } })).json() as { link: string }).link);
  const r = await lanReq("GET", link.pathname + link.search, [hostH()]);
  let cookie = String([r.headers["set-cookie"]].flat().find((c) => String(c).startsWith("orcie_lan_sid=")) ?? "").split(";")[0]!;
  let csrf = (await lanReq("GET", "/api/session", [hostH(), ["Cookie", cookie]])).json["csrfToken"] as string;
  const hdr = (): Array<[string, string]> => [hostH(), ["Origin", `http://${IP}:${port}`], ["Cookie", cookie], ["X-CSRF-Token", csrf], ["Content-Type", "application/json"]];
  if (secret) {
    nowMs += 30_000; // a code of its own: each step is taken once
    const v = await lanReq("POST", "/api/2fa/verify", hdr(), JSON.stringify({ code: codeAt(secret, step()) }));
    expect(v.status, v.body).toBe(204);
    cookie = String([v.headers["set-cookie"]].flat().find((c) => String(c).startsWith("orcie_lan_sid=")) ?? cookie).split(";")[0]!;
    csrf = (await lanReq("GET", "/api/session", [hostH(), ["Cookie", cookie]])).json["csrfToken"] as string;
  }
  return {
    get: (path) => lanReq("GET", path, [hostH(), ["Cookie", cookie]]),
    post: (path, body = {}) => lanReq("POST", path, hdr(), JSON.stringify(body)),
  };
}
/** `orcie 2fa enroll` at the terminal; returns the TOTP secret. */
async function enroll(): Promise<Buffer> {
  const post = async (p: "/api/2fa/local-enroll" | "/api/2fa/local-confirm", body?: unknown) => { const r = await fetch(`${srv!.url}${p}`, { method: "POST", headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" }, body: JSON.stringify(body ?? {}) }); return { status: r.status, json: await r.json().catch(() => ({})) } as never; };
  const lines: string[] = [];
  const secret = () => base32Decode(lines.join("\n").match(/by hand: ([A-Z2-7]+)/)![1]!);
  expect(await runEnroll({ post, log: (l) => lines.push(l), ask: async () => codeAt(secret(), step()) })).toBe(0);
  return secret();
}
const poll = async (w: Lan) => { nowMs += 2500; return w.get("/api/cloud/lan-link"); };
const SUB = "111222333", EMAIL = "owner@example.com";

describe("#2787 Connect from the home network", () => {
  it("start and poll carry the code and the plain /link address only: no approve link, nonce or token, and GET /api/cloud doesn't show one either", async () => {
    await boot();
    const w = await lanOwner();
    const s = await w.post("/api/cloud/lan-link/start", { name: "alice" });
    expect(s.status, s.body).toBe(200);
    expect(Object.keys(s.json).sort()).toEqual(["expiresIn", "keyPrefix", "linkUrl", "userCode"]);
    expect(s.json["userCode"]).toMatch(/^[BCDFGHJKMNPQRSTVWXZ]{4}-[BCDFGHJKMNPQRSTVWXZ]{4}$/);
    const link = new URL(s.json["linkUrl"]);
    expect([link.pathname, link.search]).toEqual(["/link", ""]);
    const p = await poll(w);
    expect(p.json).toEqual({ state: "waiting", userCode: s.json["userCode"], linkUrl: s.json["linkUrl"] });
    const c = await w.get("/api/cloud");
    expect(c.status).toBe(200);
    expect(c.body).not.toMatch(/approveUrl|nonce/);
    // The terminal's device routes don't see the page's flow (and aren't on the home network at all).
    const d = await fetch(`${srv!.url}/api/cloud/device/poll`, { method: "POST", headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" }, body: "{}" });
    expect((await d.json().catch(() => ({})) as Record<string, unknown>)["state"]).not.toBe("waiting");
    expect((await w.post("/api/cloud/device/poll")).status).toBe(404);
  });

  it("before two-step is set up, the plain-http confirm is refused with needs_two_step and nothing is bound; cancel deletes it at the cloud", async () => {
    const names = await boot();
    const w = await lanOwner();
    await w.post("/api/cloud/lan-link/start", { name: "alice" });
    await poll(w);
    expect(names.approveConnect({ sub: SUB, email: EMAIL })).toBe(true);
    expect((await poll(w)).json).toEqual({ state: "confirm", email: EMAIL, name: "alice", codeNeeded: true, twoStep: false });
    const c = await w.post("/api/cloud/lan-link/confirm", {});
    expect([c.status, c.json["code"]]).toEqual([403, "needs_two_step"]);
    expect((await w.get("/api/session")).json["owner"]).toBeUndefined();
    expect((await w.get("/api/cloud")).json["registered"]).toBe(false);
    expect(names.registered("inst_test")).toBe(true);
    expect((await w.post("/api/cloud/lan-link/cancel")).status).toBe(200);
    expect(names.registered("inst_test")).toBe(false);
    expect((await w.get("/api/cloud/lan-link")).json).toEqual({ state: "none" });
  });

  it("with two-step: no code and a wrong code are refused and bind nothing; a fresh code binds once; the same code is not taken twice", async () => {
    const names = await boot();
    const secret = await enroll();
    const w = await lanOwner(secret);
    const signIn = codeAt(secret, step());
    await w.post("/api/cloud/lan-link/start", { name: "alice" });
    await poll(w);
    names.approveConnect({ sub: SUB, email: EMAIL });
    expect((await poll(w)).json).toMatchObject({ state: "confirm", codeNeeded: true, twoStep: true });
    expect([(await w.post("/api/cloud/lan-link/confirm", {})).json["code"]]).toEqual(["code_required"]);
    nowMs += 30_000;
    const wrong = String((Number(codeAt(secret, step())) + 1) % 1_000_000).padStart(6, "0");
    expect((await w.post("/api/cloud/lan-link/confirm", { code: wrong })).status).toBe(400);
    // The code used at sign-in can't be replayed here.
    expect((await w.post("/api/cloud/lan-link/confirm", { code: signIn })).status).toBe(400);
    expect((await w.post("/api/cloud/lan-link/confirm", { code: 123456 })).status).toBe(400);
    expect((await w.post("/api/cloud/lan-link/confirm", { code: "1", extra: 1 })).status).toBe(400);
    expect((await w.get("/api/session")).json["owner"]).toBeUndefined();
    expect((await w.get("/api/cloud/lan-link")).json["state"]).toBe("confirm"); // still pending: the owner can type it again
    const ok = await w.post("/api/cloud/lan-link/confirm", { code: codeAt(secret, step()) });
    expect([ok.status, ok.json]).toEqual([200, { state: "done", name: "alice" }]);
    expect((await w.get("/api/session")).json["owner"]).toEqual({ email: EMAIL });
    expect((await w.get("/api/cloud")).json["registered"]).toBe(true);
    expect((await w.post("/api/cloud/lan-link/confirm", { code: codeAt(secret, step()) })).status).toBe(409);
    expect((await w.get("/api/cloud/lan-link")).json).toEqual({ state: "done" });
  });

  it("the flow is the session's own: another session can't poll, confirm or cancel it", async () => {
    const names = await boot();
    const secret = await enroll();
    const a = await lanOwner(secret);
    const b = await lanOwner(secret);
    await a.post("/api/cloud/lan-link/start", { name: "alice" });
    await poll(a);
    names.approveConnect({ sub: SUB, email: EMAIL });
    await poll(a);
    expect((await b.get("/api/cloud/lan-link")).json).toEqual({ state: "none" });
    nowMs += 30_000;
    expect((await b.post("/api/cloud/lan-link/confirm", { code: codeAt(secret, step()) })).json["code"]).toBe("not_ready");
    expect((await b.post("/api/cloud/lan-link/cancel")).status).toBe(200);
    expect(names.registered("inst_test")).toBe(true); // b's cancel touched nothing
    expect((await a.get("/api/cloud/lan-link")).json["state"]).toBe("confirm");
  });

  it("a confirm after ten minutes is refused and the registration is deleted at the cloud", async () => {
    const names = await boot();
    const w = await lanOwner();
    await w.post("/api/cloud/lan-link/start", { name: "alice" });
    await poll(w);
    names.approveConnect({ sub: SUB, email: EMAIL });
    await poll(w);
    nowMs += 11 * 60_000;
    expect((await w.post("/api/cloud/lan-link/confirm", {})).json["code"]).toBe("request_expired");
    expect(names.registered("inst_test")).toBe(false);
  });

  it("on the local listener (not plain LAN) the confirm needs no code", async () => {
    const names = await boot();
    const s = await ownerSession(srv!.url, dir, false);
    const h = { cookie: s.cookie, "x-csrf-token": s.csrf, "content-type": "application/json" };
    const st = await fetch(`${srv!.url}/api/cloud/lan-link/start`, { method: "POST", headers: h, body: JSON.stringify({ name: "alice" }) });
    expect(st.status).toBe(200);
    nowMs += 2500; await fetch(`${srv!.url}/api/cloud/lan-link`, { headers: h });
    names.approveConnect({ sub: SUB, email: EMAIL });
    nowMs += 2500;
    expect(await (await fetch(`${srv!.url}/api/cloud/lan-link`, { headers: h })).json()).toMatchObject({ state: "confirm", codeNeeded: false });
    const c = await fetch(`${srv!.url}/api/cloud/lan-link/confirm`, { method: "POST", headers: h, body: "{}" });
    expect([c.status, await c.json()]).toEqual([200, { state: "done", name: "alice" }]);
  });
});
