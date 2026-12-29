// D136 slice 2: the home-network listener through a real server. A test machine has no private address of its own, so the
// interfaces are faked and the listener really binds 127.0.0.1 (test seams that only exist with testLogin). Platform-neutral.
// Author: automapal-backend-dev-2.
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
let dir = "", keyDir = "", srv: RunningServer | undefined, port = 0;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "orcie-lan-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-lankey-"));
});
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); rmSync(keyDir, { recursive: true, force: true }); });

// The LAN listener takes its own free port (0): a port probed here and closed could be taken by a parallel test before the listener
// bound it, leaving nothing bound (409 lan_off, the D141 flake under load). Every test reads the port the listener got. [automapal-orcie-be-2]
const start = (allow: boolean) => startServer({
  port: 0, dataDir: dir, serverKeyPath: join(keyDir, "automapal-orcie", "server.key"), testLogin: true,
  lan: { on: true, port: 0, test: { ifaces: () => FAKE as never, listenOn: () => "127.0.0.1", sourceCheck: allow ? () => ({ ok: true }) : (undefined as never) } },
}).then(async (s) => {
  srv = s;
  const st = await (await fetch(`${s.url}/api/local-signin/new?lan-tls=1`, { method: "POST", headers: { authorization: `Bearer ${token()}` } })).json() as { on: boolean; port?: number };
  expect(st.on).toBe(true);
  port = st.port ?? 0;
  expect(port).toBeGreaterThan(0);
  return s;
});

interface Res { status: number; headers: Record<string, string | string[] | undefined>; body: string }
const lanReq = (method: string, path: string, headers: Array<[string, string]>, body?: string): Promise<Res> => new Promise((ok, bad) => {
  const r = request({ host: "127.0.0.1", port, method, path, setHost: false }, (res) => {
    let b = ""; res.setEncoding("utf8"); res.on("data", (d: string) => { b += d; }); res.on("end", () => ok({ status: res.statusCode ?? 0, headers: res.headers, body: b }));
  });
  r.on("error", bad);
  for (const [k, v] of headers) r.appendHeader(k, v);
  if (body !== undefined) { r.setHeader("Content-Length", Buffer.byteLength(body)); r.end(body); } else r.end();
});
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
const mint = async () => (await (await fetch(`${srv!.url}/api/local-signin/new?lan=1`, { method: "POST", headers: { authorization: `Bearer ${token()}` } })).json() as { link: string }).link;
const hostH = (): [string, string] => ["Host", `${IP}:${port}`];
async function lanOwner(): Promise<{ cookie: string; csrf: string; setCookie: string }> {
  const link = new URL(await mint());
  const r = await lanReq("GET", link.pathname + link.search, [hostH()]);
  const setCookie = String([r.headers["set-cookie"]].flat().find((c) => String(c).startsWith("orcie_lan_sid=")) ?? "");
  const cookie = setCookie.split(";")[0]!;
  const me = JSON.parse((await lanReq("GET", "/api/session", [hostH(), ["Cookie", cookie]])).body);
  return { cookie, csrf: me.csrfToken, setCookie };
}

describe("D136 LAN listener", () => {
  it("one-time link signs the owner in with the LAN cookie (not Secure, Strict, 2 h); the page reports via=lan", async () => {
    await start(true);
    const link = await mint();
    expect(link.startsWith(`http://${IP}:${port}/api/lan-signin?token=`)).toBe(true);
    const u = new URL(link);
    const first = await lanReq("GET", u.pathname + u.search, [hostH()]);
    expect(first.status).toBe(303);
    const sc = String([first.headers["set-cookie"]].flat()[0]);
    expect(sc).toMatch(/^orcie_lan_sid=/);
    expect(sc).toContain("HttpOnly"); expect(sc).toContain("SameSite=Strict"); expect(sc).toContain("Max-Age=7200");
    expect(sc).not.toContain("Secure"); expect(sc).not.toContain("__Host-");
    expect((await lanReq("GET", u.pathname + u.search, [hostH()])).status).toBe(401); // single use
    const me = JSON.parse((await lanReq("GET", "/api/session", [hostH(), ["Cookie", sc.split(";")[0]!]])).body);
    expect(me.via).toBe("lan"); expect(me.features.lan).toBe(true);
  });
  // #7541: the sign-in audit row names the session's public id, never where the owner signed in from. [automapal-orcie-be-4]
  it("#1660: the lan.signin audit row carries the session's public id, never the address", async () => {
    await start(true);
    await lanOwner();
    const local = await ownerSession(srv!.url, dir, false);
    const { entries } = await (await fetch(`${srv!.url}/api/audit?limit=50`, { headers: { cookie: local.cookie } })).json() as { entries: Array<{ kind: string; detail: string }> };
    const rows = entries.filter((e) => e.kind === "lan.signin");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.detail).not.toBe("");
    expect(rows[0]!.detail).not.toMatch(/\d{1,3}(\.\d{1,3}){3}|::1\b|::ffff|from /i);
  });
  it("the LAN cookie is not a session on the local listener, and the sign-in link is not served there", async () => {
    await start(true);
    const w = await lanOwner();
    const name = w.cookie.split("=")[0]!, val = w.cookie.slice(name.length + 1);
    for (const n of [name, "sid"]) expect((await fetch(`${srv!.url}/api/session`, { headers: { cookie: `${n}=${val}` } })).status, n).toBe(401);
    const link = new URL(await mint());
    expect((await fetch(`${srv!.url}${link.pathname}${link.search}`)).status).toBe(404);
  });
  it("a local session's token is no session on the LAN", async () => {
    await start(true);
    const l = await (await fetch(`${srv!.url}/api/local-signin/new`, { method: "POST", headers: { authorization: `Bearer ${token()}` } })).json() as { link: string };
    const sid = ((await fetch(l.link, { redirect: "manual" })).headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!.slice(4);
    expect((await lanReq("GET", "/api/session", [hostH(), ["Cookie", `orcie_lan_sid=${sid}`]])).status).toBe(401);
  });
  it("refuses secrets and owner-power actions, and says why", async () => {
    await start(true);
    const w = await lanOwner();
    const send = (method: string, path: string, body = "{}") => lanReq(method, path, [hostH(), ["Cookie", w.cookie], ["Origin", `http://${IP}:${port}`], ["x-csrf-token", w.csrf], ["content-type", "application/json"]], body);
    const secret = await send("POST", "/api/2fa/enroll");
    expect([secret.status, JSON.parse(secret.body).code]).toEqual([403, "needs_encrypted_connection"]);
    const take = await send("POST", "/api/agents/a_x/browser/take");
    expect(JSON.parse(take.body).code).toBe("needs_encrypted_connection");
    const power = await send("PUT", "/api/safety/relaxed");
    expect([power.status, JSON.parse(power.body).code]).toEqual([403, "lan_owner_power"]);
    expect((await lanReq("GET", "/api/lan", [hostH(), ["Cookie", w.cookie]])).status).toBe(200); // owner's decision: no two-step set up, so the link alone is enough
  });
  it("D138b: a provider key can't be pasted over plain http (403 needs_encrypted_connection, nothing stored), and signing a provider out is owner-power (403 lan_owner_power)", async () => {
    await start(true);
    const w = await lanOwner();
    const send = (method: string, path: string, body = "{}") => lanReq(method, path, [hostH(), ["Cookie", w.cookie], ["Origin", `http://${IP}:${port}`], ["x-csrf-token", w.csrf], ["content-type", "application/json"]], body);
    const key = `sk-${"q7".repeat(15)}`;
    const put = await send("PUT", "/api/providers/deepseek", JSON.stringify({ token: key }));
    expect([put.status, JSON.parse(put.body).code]).toEqual([403, "needs_encrypted_connection"]);
    expect(put.body).not.toContain(key);
    const del = await send("DELETE", "/api/providers/deepseek");
    expect([del.status, JSON.parse(del.body).code]).toEqual([403, "lan_owner_power"]);
    const audit = await (await fetch(`${srv!.url}/api/audit?limit=50`, { headers: { authorization: `Bearer ${token()}` } })).text();
    expect(audit).not.toContain(key);
  });
  it("no two-step set up: the one-time link alone signs the owner in on the LAN (owner's decision); secrets and owner-power stay refused and local-only routes stay 404", async () => {
    await start(true);
    const w = await lanOwner();
    const get = (path: string) => lanReq("GET", path, [hostH(), ["Cookie", w.cookie]]);
    expect((await get("/api/agents")).status).toBe(200);
    expect((await get("/api/lan")).status).toBe(200);
    expect((await get("/api/status")).status).toBe(404); // a local-only route, classed OK for the LAN but not on the remote route list
    expect((await get("/api/local-signin")).status).toBe(404);
    const enrol = await lanReq("POST", "/api/2fa/enroll", [hostH(), ["Cookie", w.cookie], ["Origin", `http://${IP}:${port}`], ["x-csrf-token", w.csrf], ["content-type", "application/json"]], "{}");
    expect([enrol.status, JSON.parse(enrol.body).code]).toEqual([403, "needs_encrypted_connection"]); // enrolling over plain http is still refused
  });
  it("two-step set up: a link-only session is asked for the code (403 2fa_required) on everything but the session", async () => {
    await start(true);
    const local = await ownerSession(srv!.url, dir, true); // enrolled on this computer
    void local;
    const w = await lanOwner();
    const get = (path: string) => lanReq("GET", path, [hostH(), ["Cookie", w.cookie]]);
    const r = await get("/api/agents");
    expect([r.status, JSON.parse(r.body).error]).toEqual([403, "2fa_required"]);
    expect((await get("/api/session")).status).toBe(200);
  });
  it("D141: a headless server's owner runs `orcie 2fa enroll` at the terminal, then the home network asks for the code, and the LAN still can't enrol", async () => {
    await start(true);
    const w = await lanOwner(); // signed in by the link alone, before two-step exists
    const get = (path: string) => lanReq("GET", path, [hostH(), ["Cookie", w.cookie]]);
    expect((await get("/api/agents")).status).toBe(200);
    const auth = { authorization: `Bearer ${token()}`, "content-type": "application/json" };
    const post = async (p: "/api/2fa/local-enroll" | "/api/2fa/local-confirm", body?: unknown) => { const r = await fetch(`${srv!.url}${p}`, { method: "POST", headers: auth, body: JSON.stringify(body ?? {}) }); return { status: r.status, json: await r.json().catch(() => undefined) }; };
    const lines: string[] = [];
    const rc = await runEnroll({ post, log: (l) => lines.push(l), ask: async () => codeAt(base32Decode(lines.join("\n").match(/by hand: ([A-Z2-7]+)/)![1]!), Math.floor(Date.now() / 30_000)) });
    expect(rc).toBe(0);
    // Enrolling signed every other session out, so the link-only session is gone; a fresh link is asked for the code.
    expect((await get("/api/agents")).status).toBe(401);
    const w2 = await lanOwner();
    const r = await lanReq("GET", "/api/agents", [hostH(), ["Cookie", w2.cookie]]);
    expect([r.status, JSON.parse(r.body).error]).toEqual([403, "2fa_required"]);
    // The terminal routes are not reachable from the LAN at all.
    for (const path of ["/api/2fa/local-enroll", "/api/2fa/local-confirm"]) {
      const viaLan = await lanReq("POST", path, [hostH(), ["Cookie", w2.cookie], ["Authorization", `Bearer ${token()}`], ["Origin", `http://${IP}:${port}`], ["x-csrf-token", w2.csrf], ["content-type", "application/json"]], JSON.stringify({ code: "123456" }));
      expect([path, viaLan.status]).toEqual([path, 404]); // a local-only route isn't on the home network's route list at all, like /api/status
    }
  });
  it("D141: the link response says whether two-step is set up, from the real server (it words `orcie lan link`)", async () => {
    await start(true);
    const link = async () => (await (await fetch(`${srv!.url}/api/local-signin/new?lan=1`, { method: "POST", headers: { authorization: `Bearer ${token()}` } })).json()) as { link: string; twofa?: boolean };
    expect((await link()).twofa).toBe(false);
    const lines: string[] = [];
    const post = async (p: "/api/2fa/local-enroll" | "/api/2fa/local-confirm", body?: unknown) => { const r = await fetch(`${srv!.url}${p}`, { method: "POST", headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" }, body: JSON.stringify(body ?? {}) }); return { status: r.status, json: await r.json().catch(() => undefined) }; };
    expect(await runEnroll({ post, log: (l) => lines.push(l), ask: async () => codeAt(base32Decode(lines.join("\n").match(/by hand: ([A-Z2-7]+)/)![1]!), Math.floor(Date.now() / 30_000)) })).toBe(0);
    expect((await link()).twofa).toBe(true);
  });
  it("Host must be exactly one bound address on this port, else 421", async () => {
    await start(true);
    expect((await lanReq("GET", "/api/health", [hostH()])).status).not.toBe(421);
    for (const h of [`evil.example:${port}`, `192.168.1.21:${port}`, `${IP}:${port + 1}`, `${IP}`, `localhost:${port}`]) expect((await lanReq("GET", "/api/health", [["Host", h]])).status, h).toBe(421);
    expect((await lanReq("GET", "/api/health", [hostH(), hostH()])).status).toBe(421);
    expect((await lanReq("GET", "/api/health", [])).status).toBe(400); // Node itself refuses HTTP/1.1 without a Host
  });
  it("a write needs an Origin equal to the Host; X-Forwarded-For changes nothing", async () => {
    await start(true);
    const w = await lanOwner();
    const base: Array<[string, string]> = [hostH(), ["Cookie", w.cookie], ["x-csrf-token", w.csrf], ["content-type", "application/json"], ["X-Forwarded-For", "203.0.113.9"]];
    expect((await lanReq("POST", "/api/session/logout", base, "{}")).status).toBe(403);
    expect((await lanReq("POST", "/api/session/logout", [...base, ["Origin", "http://evil.example"]], "{}")).status).toBe(403);
  });
  it("the real source check drops a loopback connection (counted, never served)", async () => {
    await start(false);
    await expect(lanReq("GET", "/api/health", [hostH()])).rejects.toBeTruthy();
    const st = await (await fetch(`${srv!.url}/api/lan`, { headers: { authorization: `Bearer ${token()}` } })).json().catch(() => undefined) as any;
    void st; // /api/lan needs a session; the counter is read through the manager below
    const owner = await (async () => { const l = await (await fetch(`${srv!.url}/api/local-signin/new`, { method: "POST", headers: { authorization: `Bearer ${token()}` } })).json() as { link: string }; const r = await fetch(l.link, { redirect: "manual" }); return (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!; })();
    const lan = await (await fetch(`${srv!.url}/api/lan`, { headers: { cookie: owner } })).json() as any;
    expect(lan.on).toBe(true); expect(lan.dropped).toBeGreaterThanOrEqual(1); expect(lan.addresses).toEqual([`http://${IP}:${port}`]);
  });

  it("D142 owner bug: a message posted in an agent's DM over the LAN is stored, and the page's event stream on the LAN delivers it", async () => {
    await start(true);
    const local = await ownerSession(srv!.url, dir, false);
    const made = await fetch(`${srv!.url}/api/agents`, { method: "POST", headers: { "content-type": "application/json", cookie: local.cookie, "x-csrf-token": local.csrf }, body: JSON.stringify({ name: "Cy", providerId: "fake" }) });
    expect(made.status).toBe(201);
    const dm = ((await made.json()) as { dmId: string }).dmId;
    const lan = await lanOwner();
    // The page's live stream, on the LAN listener, as the browser opens it.
    const seen: string[] = [];
    let open!: () => void; const opened = new Promise<void>((ok) => { open = ok; });
    const sse = request({ host: "127.0.0.1", port, method: "GET", path: "/api/events", setHost: false, headers: { Host: `${IP}:${port}`, Cookie: lan.cookie, Accept: "text/event-stream" } }, (res) => {
      expect(res.statusCode).toBe(200); res.setEncoding("utf8"); res.on("data", (d: string) => { seen.push(d); open(); });
    });
    sse.end(); await opened;
    const post = await lanReq("POST", `/api/conversations/${dm}/messages`, [hostH(), ["Origin", `http://${IP}:${port}`], ["Cookie", lan.cookie], ["X-CSRF-Token", lan.csrf], ["Content-Type", "application/json"]], JSON.stringify({ text: "hi from the home network", clientMessageId: "m_lan_0123456789abcdef" }));
    expect(post.status, post.body).toBeLessThan(300);
    const deadline = Date.now() + 5000;
    while (!seen.join("").includes("hi from the home network") && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    sse.destroy();
    expect(seen.join("")).toContain("hi from the home network");
    const list = JSON.parse((await lanReq("GET", `/api/conversations/${dm}/messages`, [hostH(), ["Cookie", lan.cookie]])).body) as { messages?: Array<{ text: string }> } | Array<{ text: string }>;
    expect(JSON.stringify(list)).toContain("hi from the home network");
  });

  it("D142 owner bug: after `orcie 2fa enroll`, the owner passes the code over the LAN and then posts in an agent's DM", async () => {
    await start(true);
    const local = await ownerSession(srv!.url, dir, false);
    const made = await fetch(`${srv!.url}/api/agents`, { method: "POST", headers: { "content-type": "application/json", cookie: local.cookie, "x-csrf-token": local.csrf }, body: JSON.stringify({ name: "Cy", providerId: "fake" }) });
    const dm = ((await made.json()) as { dmId: string }).dmId;
    const auth = { authorization: `Bearer ${token()}`, "content-type": "application/json" };
    const post = async (p: "/api/2fa/local-enroll" | "/api/2fa/local-confirm", body?: unknown) => { const r = await fetch(`${srv!.url}${p}`, { method: "POST", headers: auth, body: JSON.stringify(body ?? {}) }); return { status: r.status, json: await r.json().catch(() => ({})) } as never; };
    const lines: string[] = [];
    expect(await runEnroll({ post, log: (l) => lines.push(l), ask: async () => codeAt(base32Decode(lines.join("\n").match(/by hand: ([A-Z2-7]+)/)![1]!), Math.floor(Date.now() / 30_000)) })).toBe(0);
    const secret = base32Decode(lines.join("\n").match(/by hand: ([A-Z2-7]+)/)![1]!);
    const w = await lanOwner();
    const hdr = (extra: Array<[string, string]> = []): Array<[string, string]> => [hostH(), ["Origin", `http://${IP}:${port}`], ["Cookie", w.cookie], ["X-CSRF-Token", w.csrf], ["Content-Type", "application/json"], ...extra];
    const ver = await lanReq("POST", "/api/2fa/verify", hdr(), JSON.stringify({ code: codeAt(secret, Math.floor(Date.now() / 30_000) + 1) }));
    expect(ver.status, ver.body).toBe(204);
    const cookie2 = String([ver.headers["set-cookie"]].flat().find((c) => String(c).startsWith("orcie_lan_sid=")) ?? w.cookie).split(";")[0]!;
    const me = JSON.parse((await lanReq("GET", "/api/session", [hostH(), ["Cookie", cookie2]])).body);
    const r = await lanReq("POST", `/api/conversations/${dm}/messages`, [hostH(), ["Origin", `http://${IP}:${port}`], ["Cookie", cookie2], ["X-CSRF-Token", me.csrfToken], ["Content-Type", "application/json"]], JSON.stringify({ text: "hi after the code", clientMessageId: "m_lan_0123456789abcdef" }));
    expect(r.status, r.body).toBeLessThan(300);
  });
});

describe("#181 `orcie doctor` home-network HTTPS row through GET /api/fleet", () => {
  it("while the home network is on, GET /api/fleet carries the same lan-https row GET /api/doctor sends", async () => {
    await start(true);
    const fleet = await (await fetch(`${srv!.url}/api/fleet`, { headers: { authorization: `Bearer ${token()}` } })).json() as { lanHttps?: { id: string; code: string; level: string } };
    expect(fleet.lanHttps).toMatchObject({ id: "lan-https", code: "lan-https.not_linked", level: "warn" });
    const s = await ownerSession(srv!.url, dir, false);
    const doctor = await (await fetch(`${srv!.url}/api/doctor`, { headers: { cookie: s.cookie } })).json() as { checks: Array<{ id: string }> };
    expect(fleet.lanHttps).toEqual(doctor.checks.find((c) => c.id === "lan-https"));
  });
});

describe("#187 a point-to-point box (a cloud VM's /32)", () => {
  it("binds no LAN address and the LAN link request says why (no_lan_interface), not a link that can't work", async () => {
    const P2P: Ifaces = { ens4: [{ address: "10.128.0.5", netmask: "255.255.255.255", family: "IPv4", internal: false, cidr: "10.128.0.5/32" }] };
    srv = await startServer({
      port: 0, dataDir: dir, serverKeyPath: join(keyDir, "automapal-orcie", "server.key"), testLogin: true,
      lan: { on: true, port, test: { ifaces: () => P2P as never, listenOn: () => "127.0.0.1", sourceCheck: undefined as never } },
    });
    const r = await fetch(`${srv.url}/api/local-signin/new?lan=1`, { method: "POST", headers: { authorization: `Bearer ${token()}` } });
    expect(r.status).toBe(409);
    expect(((await r.json()) as { code: string }).code).toBe("no_lan_interface");
    // `orcie lan on` asks the listeners route: it says so there too, so the CLI doesn't say it opened anything (#187 walk on 0.1.150).
    const l = await fetch(`${srv.url}/api/listeners`, { method: "POST", headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" }, body: JSON.stringify({ lan: port }) });
    expect([l.status, ((await l.json()) as { lan: unknown }).lan]).toEqual([200, { on: true, port, noLanInterface: true }]);
  });
});
