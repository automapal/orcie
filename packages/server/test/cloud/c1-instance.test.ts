// C1 on the instance, end to end on loopback: the real server (test login, the in-process cloud), the real relay and tunnel. The
// owner claims a name; once the cloud confirms it the tunnel opens and the public address works through the relay with the
// public listener's own rules. Sessions are bound to the Host they were made on, and a rename ends every one.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRelay, rawKey, TrafficCap, type Lookup, type Relay } from "@orcie/relay";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteCloud } from "../../src/adapters/sqlite-cloud.js";
import { newInProcessCloudKeep, type InProcessCloudKeep } from "../../src/adapters/test-cloud.js";
import { openSqliteAudit } from "../../src/adapters/sqlite-audit.js";
import { base32Decode, codeAt } from "../../src/domain/totp.js";

// Passes straight through; only remembers the options the server opened its tunnel with (the late-callback test below).
const tunnelOpts = vi.hoisted(() => ({ last: undefined as { onState?: (s: { kind: string }) => void } | undefined }));
vi.mock("@orcie/relay", async (orig) => {
  const m = await orig<typeof import("@orcie/relay")>();
  return { ...m, openTunnel: ((o: Parameters<typeof m.openTunnel>[0]) => { tunnelOpts.last = o as never; return m.openTunnel(o); }) as typeof m.openTunnel };
});

const DOMAIN = "user.orcie.automapal.com";
let dir = "", srv: RunningServer | undefined, relay: Relay | undefined, relayPort = 0, cloudDown = false, unknownTimes = 0;
afterEach(async () => { await srv?.stop(); srv = undefined; relay?.close(); relay = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; cloudDown = false; unknownTimes = 0; });
const until = async (f: () => Promise<boolean> | boolean, ms = 30_000) => { const t = Date.now(); while (!(await f())) { if (Date.now() - t > ms) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 25)); } };
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();

/** The relay's view of one name, when a test needs it to differ from the cloud's (a lookup cached before the name moved). */
let relayAs: { name: string; instanceId: string; key: string } | undefined;
async function boot(keepDir = false, keep?: InProcessCloudKeep) {
  if (!keepDir) dir = mkdtempSync(join(tmpdir(), "orcie-c1-"));
  if (!relay) {
    const lookups = { get: async (name: string): Promise<Lookup> => {
      if (cloudDown) return { kind: "unreachable" };
      if (unknownTimes > 0) { unknownTimes--; return { kind: "unknown" }; } // the cloud hasn't caught up yet
      if (relayAs?.name === name) return { kind: "ok", rec: { name, instanceId: relayAs.instanceId, publicKey: rawKey(relayAs.key)!, revoked: false } };
      const r = srv?.testCloudNames?.lookup(name);
      const key = r ? rawKey(r.publicKey) : undefined;
      return r && key && !r.revoked ? { kind: "ok", rec: { name, instanceId: r.instanceId, publicKey: key, revoked: false } } : { kind: "unknown" };
    }, forget: () => undefined, cached: () => true, allowNew: () => true };
    relay = createRelay({ tunnelHost: "relay.orcie.automapal.com", lookups, cap: new TrafficCap({ file: join(mkdtempSync(join(tmpdir(), "c1-cap-")), "cap.json"), readIface: () => undefined }), domain: DOMAIN, log: () => undefined, recheckMs: 100 });
    relayPort = await new Promise<number>((r) => (relay!.server as Server).listen(0, "127.0.0.1", () => r((relay!.server.address() as { port: number }).port)));
  }
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, ...(keep ? { testCloudKeep: keep } : {}), relay: { url: `http://127.0.0.1:${relayPort}`, tunnelHost: "relay.orcie.automapal.com" } });
}
/** Through the relay, as a visitor's browser would come (Origin set for writes, as browsers do). */
function via(name: string, method: string, path: string, o: { cookie?: string; body?: string; csrf?: string; origin?: string | null; auth?: string } = {}) {
  return new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }>((resolve, reject) => {
    const headers: Record<string, string> = { host: `${name}.${DOMAIN}` };
    if (o.cookie) headers["cookie"] = o.cookie;
    if (method !== "GET") { headers["content-type"] = "application/json"; if (o.origin !== null) headers["origin"] = o.origin ?? `https://${name}.${DOMAIN}`; }
    if (o.auth) headers["authorization"] = o.auth;
    if (o.csrf) headers["x-csrf-token"] = o.csrf;
    const r = request({ host: "127.0.0.1", port: relayPort, method, path, headers, setHost: false }, (res) => {
      let b = ""; res.on("data", (d) => { b += d; }); res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: b }));
    });
    r.on("error", reject); r.end(o.body);
  });
}
const cookieOf = (h: Record<string, string | string[] | undefined>, name: string) => ([] as string[]).concat(h["set-cookie"] ?? []).find((c) => c.startsWith(`${name}=`))?.split(";")[0] ?? "";

/** The owner locally, two-step set up and passed; registered with the (in-process) cloud. */
async function owner(register = true) {
  const l = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify({ as: "owner" }) });
  let cookie = (l.headers.get("set-cookie") ?? "").split(";")[0]!;
  let csrf = ((await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string }).csrfToken;
  const h = () => ({ "content-type": "application/json", cookie, "x-csrf-token": csrf });
  const e = await (await fetch(`${srv!.url}/api/2fa/enroll`, { method: "POST", headers: h(), body: "{}" })).json() as { secret: string };
  const conf = await fetch(`${srv!.url}/api/2fa/confirm`, { method: "POST", headers: h(), body: JSON.stringify({ code: codeAt(base32Decode(e.secret), Math.floor(Date.now() / 30_000)) }) });
  expect(conf.status).toBe(200);
  cookie = (conf.headers.get("set-cookie") ?? "").split(";")[0] ?? cookie;
  csrf = ((await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string }).csrfToken;
  if (register) expect((await fetch(`${srv!.url}/api/test/cloud/register`, { method: "POST", headers: { authorization: `Bearer ${token()}` } })).status).toBe(200);
  // #388: the cloud address is off until the owner turns it on in Settings (from this computer).
  expect((await fetch(`${srv!.url}/api/cloud/access`, { method: "PUT", headers: h(), body: JSON.stringify({ on: true }) })).status).toBe(200);
  return { cookie, csrf, secret: e.secret, h };
}
const cloudState = async (cookie: string) => (await (await fetch(`${srv!.url}/api/cloud`, { headers: { cookie } })).json()) as Record<string, unknown>;
async function claim(o: Awaited<ReturnType<typeof owner>>, name: string) {
  return fetch(`${srv!.url}/api/cloud/name`, { method: "POST", headers: o.h(), body: JSON.stringify({ name }) });
}
/** The owner signs in on the public address: a one-time link minted locally, then two-step sign-in, all through the relay. */
async function publicSignIn(name: string, secret: string, step = 1) {
  const link = ((await (await fetch(`${srv!.url}/api/local-signin/new?public=1`, { method: "POST", headers: { authorization: `Bearer ${token()}` } })).json()) as { link: string }).link;
  const u = new URL(link);
  expect(u.host).toBe(`${name}.${DOMAIN}`);
  const s = await via(name, "GET", u.pathname + u.search);
  expect(s.status).toBe(303);
  let cookie = cookieOf(s.headers, "__Host-sid");
  const csrf = (JSON.parse((await via(name, "GET", "/api/session", { cookie })).body) as { csrfToken: string }).csrfToken;
  const v = await via(name, "POST", "/api/2fa/verify", { cookie, csrf, body: JSON.stringify({ code: codeAt(base32Decode(secret), Math.floor(Date.now() / 30_000) + step) }) });
  expect(v.status).toBe(204);
  cookie = cookieOf(v.headers, "__Host-sid") || cookie;
  return cookie;
}
const audits = () => { const a = openSqliteAudit(dir, "default"); const r = a.recent(300); a.close(); return r.map((e) => e.kind); };

describe("C1 on the instance", () => {
  it("claim: checked early, refused before registering; then pending, active, and the tunnel up; GET /api/cloud shows it all", async () => {
    await boot();
    const l = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify({ as: "owner" }) });
    const c0 = (l.headers.get("set-cookie") ?? "").split(";")[0]!;
    expect(await cloudState(c0)).toMatchObject({ nameState: "none", tunnel: "off" });
    const o = await owner();
    for (const [name, code] of [["ab", "name_invalid"], ["Ann", "name_invalid"], ["www", "name_reserved"]] as const) {
      const r = await claim(o, name);
      expect([r.status, ((await r.json()) as { code: string }).code]).toEqual([400, code]);
    }
    srv!.testCloudNames!.hold(true);
    const r = await claim(o, "ann");
    expect(r.status).toBe(200);
    expect(((await r.json()) as { approveUrl: string }).approveUrl).toMatch(/^https:\/\/cloud\.test\.invalid\/approve\?request=[A-Za-z0-9_-]{22}&purpose=name$/);
    expect(await cloudState(o.cookie)).toMatchObject({ nameState: "pending", pendingName: "ann", tunnel: "off" });
    srv!.testCloudNames!.hold(false);
    await until(async () => (await cloudState(o.cookie))["tunnel"] === "ready");
    expect(await cloudState(o.cookie)).toMatchObject({ name: "ann", address: `https://ann.${DOMAIN}`, nameState: "active", tunnel: "ready" });
    await until(async () => (await cloudState(o.cookie))["traffic"] !== undefined);
    expect((await cloudState(o.cookie))["traffic"]).toMatchObject({ shareBytes: expect.any(Number), globalCapBytes: expect.any(Number) });
    expect(audits()).toEqual(expect.arrayContaining(["cloud.name_claimed", "cloud.name_active", "cloud.tunnel_up"]));
  }, 60_000);

  it("#388: with cloud access off every path on the address is one plain page, never a 429; on, sign-in works; only this network flips the switch", async () => {
    await boot();
    const o = await owner();
    await claim(o, "ann");
    await until(async () => (await cloudState(o.cookie))["tunnel"] === "ready");
    const put = (on: boolean) => fetch(`${srv!.url}/api/cloud/access`, { method: "PUT", headers: o.h(), body: JSON.stringify({ on }) });
    expect((await put(false)).status).toBe(200);
    for (let i = 0; i < 10; i++) { // (the cloud's own unauthenticated allowance is 30 API calls a minute: stay under it) none of these counts at the instance
      for (const path of ["/settings/two-factor", "/api/auth/state", "/api/session"]) {
        const r = await via("ann", "GET", path);
        expect([path, r.status]).toEqual([path, 503]);
        expect(r.body).toContain("its cloud access is turned off"); // #644: the "off" page, not the relay's "never" one
        expect(r.body).not.toMatch(/<form|<script|<input/i);
      }
    }
    expect((await via("ann", "PUT", "/api/cloud/access", { body: '{"on":true}' })).status).toBe(503); // not even the switch is reachable
    expect((await cloudState(o.cookie))["cloudAccess"]).toBe(false);
    expect((await put(true)).status).toBe(200);
    const pub = await publicSignIn("ann", o.secret);
    expect((await via("ann", "GET", "/api/session", { cookie: pub })).status).toBe(200);
    const csrf = (JSON.parse((await via("ann", "GET", "/api/session", { cookie: pub })).body) as { csrfToken: string }).csrfToken;
    const r = await via("ann", "PUT", "/api/cloud/access", { cookie: pub, csrf, body: '{"on":false}' }); // a signed-in owner, but through the cloud
    expect([r.status, (JSON.parse(r.body) as { code: string }).code]).toEqual([403, "local_only"]);
    expect((await cloudState(o.cookie))["cloudAccess"]).toBe(true);
    expect(audits()).toEqual(expect.arrayContaining(["cloud.access_on", "cloud.access_off"]));
  }, 90_000);

  it("#670: the switch, GET /api/cloud and the relay's answer agree, live and after a restart [automapal-orcie-be]", async () => {
    const keep = newInProcessCloudKeep();
    await boot(false, keep);
    const o = await owner(); // turns access on
    await claim(o, "ann");
    await until(async () => (await cloudState(o.cookie))["tunnel"] === "ready");
    const put = async (on: boolean) => expect((await fetch(`${srv!.url}/api/cloud/access`, { method: "PUT", headers: o.h(), body: JSON.stringify({ on }) })).status).toBe(200);
    const answer = async () => { const r = await via("ann", "GET", "/api/session"); return r.status === 503 && r.body.includes("its cloud access is turned off") ? "off" : r.status === 401 ? "instance" : `status ${r.status}`; }; // 401: the instance itself answered
    const agree = async (on: boolean) => {
      expect((await cloudState(o.cookie))["cloudAccess"]).toBe(on);
      expect(await answer()).toBe(on ? "instance" : "off");
    };
    await agree(true);
    await put(false); await agree(false); // read live by the open tunnel: no reconnect needed
    await put(true); await agree(true);
    const restart = async () => {
      await srv!.stop(); srv = undefined;
      await boot(true, keep);
      await until(async () => (await cloudState(o.cookie))["tunnel"] === "ready");
    };
    await restart(); await agree(true);
    await put(false); await restart(); await agree(false);
  }, 90_000);

  it("name_unknown right after the approve is retried in 10 s, not 5 minutes: the tunnel is up in well under a minute (0.0.102)", async () => {
    await boot();
    const o = await owner();
    unknownTimes = 1; // the first HELLO after the approve meets a relay that doesn't know the name yet
    const t0 = Date.now();
    await claim(o, "ann");
    // The retry itself is 10 s (C1_FRESH_RETRY_MS) after the refusal. The bounds are 30 s, not 15: under the full suite's load the
    // refusal and the claim take seconds of their own, and the old 15 s limit failed on timing alone. The 5 minutes the retry
    // replaced is still ten times over the limit, so a regression to it fails.
    await until(() => unknownTimes === 0, 20_000); // refused once with name_unknown...
    await until(async () => (await cloudState(o.cookie))["tunnel"] === "ready", 28_000);
    expect(Date.now() - t0).toBeLessThan(30_000);
    expect(unknownTimes).toBe(0);
  }, 60_000);

  it("through the relay: the public listener's rules hold; a local session is refused there; the owner signs in with a link and two-step", async () => {
    await boot();
    const o = await owner();
    await claim(o, "ann");
    await until(async () => (await cloudState(o.cookie))["tunnel"] === "ready");
    // Signed out: nothing.
    expect((await via("ann", "GET", "/api/session")).status).toBe(401);
    // The local sign-in's token, sent as the public cookie: made for the local address, so refused on the public name.
    const localToken = o.cookie.split("=")[1]!;
    expect((await via("ann", "GET", "/api/session", { cookie: `__Host-sid=${localToken}` })).status).toBe(401);
    const pub = await publicSignIn("ann", o.secret);
    const s = await via("ann", "GET", "/api/session", { cookie: pub });
    expect(s.status).toBe(200);
    expect(JSON.parse(s.body)).toMatchObject({ role: "owner", secondFactorPassed: true });
    expect(s.headers["orcie-auth"]).toBeUndefined(); // the relay strips the mark
    // ...and the public session doesn't work on the local address.
    expect((await fetch(`${srv!.url}/api/session`, { headers: { cookie: `sid=${pub.split("=")[1]}` } })).status).toBe(401);
  });

  it("a cookie write on the public address needs Origin exactly https://<name>.user.orcie.automapal.com (0.0.98)", async () => {
    await boot();
    const o = await owner();
    await claim(o, "ann");
    await until(async () => (await cloudState(o.cookie))["tunnel"] === "ready");
    const cookie = await publicSignIn("ann", o.secret);
    const csrf = (JSON.parse((await via("ann", "GET", "/api/session", { cookie })).body) as { csrfToken: string }).csrfToken;
    const write = (origin: string | null) => via("ann", "POST", "/api/resume", { cookie, csrf, origin, body: "{}" });
    const refused = (r: { status: number; body: string }) => { expect(r.status).toBe(403); expect(JSON.parse(r.body)).toMatchObject({ error: "bad_origin" }); };
    refused(await write(`https://bob.${DOMAIN}`)); // a sibling instance
    refused(await write("https://orcie.automapal.com")); // the cloud itself
    refused(await write(`http://ann.${DOMAIN}`)); // the right name, plain http
    refused(await write("null"));
    refused(await write(null)); // a cookie write with no Origin at all
    const own = await write(`https://ann.${DOMAIN}`);
    expect(own.status).not.toBe(403);
    expect(own.status).toBeLessThan(300);
    // A bearer key carries no ambient authority, but the public listener has no key routes at all: the service token's
    // routes look like they do not exist there, with or without an Origin.
    expect((await via("ann", "POST", "/api/fleet/recreate", { auth: `Bearer ${token()}`, origin: null, body: "{}" })).status).toBe(403);
    expect((await via("ann", "POST", "/api/fleet/recreate", { auth: `Bearer ${token()}`, body: "{}" })).status).toBe(404);
  });

  it("the instance marks only a signed-in, two-step session's responses (seen at the public listener, before the relay strips it)", async () => {
    await boot();
    const o = await owner();
    await claim(o, "ann");
    await until(async () => (await cloudState(o.cookie))["tunnel"] === "ready");
    const pub = await publicSignIn("ann", o.secret);
    const direct = (cookie?: string) => new Promise<string | undefined>((resolve, reject) => {
      const u = new URL(srv!.publicListenUrl!);
      const r = request({ host: u.hostname, port: u.port, path: "/api/session", headers: { host: `ann.${DOMAIN}`, "orcie-client-ip": "192.0.2.1", ...(cookie ? { cookie } : {}) } }, (res) => { res.resume(); resolve(res.headers["orcie-auth"] as string | undefined); });
      r.on("error", reject); r.end();
    });
    expect(await direct(pub)).toBe("session");
    expect(await direct()).toBeUndefined();
    // A body from that session gets an early 100 Continue (the tunnel client's sign to the relay to let it past 256 KB); a
    // stranger's body never does, even when the stranger asks for one.
    const continued = (cookie?: string) => new Promise<boolean>((resolve, reject) => {
      const u = new URL(srv!.publicListenUrl!);
      let got = false;
      const r = request({ host: u.hostname, port: u.port, method: "POST", path: "/api/nothing-here", headers: { host: `ann.${DOMAIN}`, origin: `https://ann.${DOMAIN}`, "orcie-client-ip": "192.0.2.1", "content-type": "application/json", "content-length": "2", ...(cookie ? { cookie } : {}) } }, (res) => { res.resume(); res.on("end", () => resolve(got)); });
      r.on("continue", () => { got = true; });
      r.on("error", reject); r.end("{}");
    });
    expect(await continued(pub)).toBe(true);
    expect(await continued()).toBe(false);
  });

  it("D1660 §4: the device list through the relay carries no address, and the public sign-in's audit row names no IP [automapal-orcie-be-4]", async () => {
    await boot();
    const o = await owner();
    await claim(o, "ann");
    await until(async () => (await cloudState(o.cookie))["tunnel"] === "ready");
    const cookie = await publicSignIn("ann", o.secret);
    const csrf = (JSON.parse((await via("ann", "GET", "/api/session", { cookie })).body) as { csrfToken: string }).csrfToken;
    const r = await via("ann", "GET", "/api/me/sessions", { cookie, csrf });
    expect(r.status).toBe(200);
    const list = (JSON.parse(r.body) as { sessions: Array<{ ip: string | null; current: boolean }> }).sessions;
    expect(list.length).toBeGreaterThanOrEqual(2);
    expect(list.filter((s) => s.current)).toHaveLength(1);
    expect(list.every((s) => s.ip === null)).toBe(true);
    expect(r.body).not.toMatch(/\d{1,3}(\.\d{1,3}){3}|::1|::ffff/i);
    // On this computer the owner sees the addresses.
    const local = (await (await fetch(`${srv!.url}/api/me/sessions`, { headers: { cookie: o.cookie } })).json()) as { sessions: Array<{ ip: string | null }> };
    expect(local.sessions.some((s) => s.ip === "127.0.0.1")).toBe(true);
    const a = openSqliteAudit(dir, "default"); const rows = a.recent(300); a.close();
    expect(rows.some((e) => e.kind === "signin.public")).toBe(true);
    for (const e of rows) expect(`${e.kind} ${e.detail ?? ""}`).not.toMatch(/\d{1,3}(\.\d{1,3}){3}|::1\b|::ffff/i);
  });

  it("a rename ends every session (local and public); the old name stops working, the new one starts", async () => {
    await boot();
    const o = await owner();
    await claim(o, "ann");
    await until(async () => (await cloudState(o.cookie))["tunnel"] === "ready");
    const pub = await publicSignIn("ann", o.secret);
    const r = await claim(o, "bob");
    expect(r.status).toBe(200);
    await until(async () => (await fetch(`${srv!.url}/api/session`, { headers: { cookie: o.cookie } })).status === 401);
    expect((await via("ann", "GET", "/api/session", { cookie: pub })).status).not.toBe(200);
    await until(() => relay!.tunnels().join() === "bob");
    expect(audits()).toContain("cloud.name_changed");
    await until(async () => (await via("ann", "GET", "/api/session")).status === 404); // the relay: name_unknown
    expect((await via("bob", "GET", "/api/session")).status).toBe(401);
  });

  it("a session is bound to its Host even when the instance never heard of a rename (QA)", async () => {
    await boot();
    const o = await owner();
    await claim(o, "ann");
    await until(async () => (await cloudState(o.cookie))["tunnel"] === "ready");
    const pub = await publicSignIn("ann", o.secret);
    // The name is changed behind the instance's back (as if it was offline when the cloud confirmed it), then it restarts.
    await srv!.stop(); srv = undefined;
    const cs = openSqliteCloud(dir); cs.setNameState({ active: "zed" }); cs.close();
    await boot(true);
    await until(() => srv!.publicListenUrl !== undefined); // C1 starts it once the name is known
    const u = new URL(srv!.publicListenUrl!);
    const status = await new Promise<number>((resolve) => {
      const r = request({ host: u.hostname, port: u.port, path: "/api/session", headers: { host: `zed.${DOMAIN}`, "orcie-client-ip": "192.0.2.1", cookie: pub } }, (res) => { res.resume(); resolve(res.statusCode!); });
      r.on("error", () => resolve(0)); r.end();
    });
    expect(status).toBe(401);
  });

  it("names are refused before the cloud is joined; D99 2FA: none set up claims, set up and passed claims, set up and not passed gets 2fa_required", async () => {
    await boot();
    const l = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify({ as: "owner" }) });
    const cookie = (l.headers.get("set-cookie") ?? "").split(";")[0]!;
    const csrf = ((await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string }).csrfToken;
    const post = (h: Record<string, string>) => fetch(`${srv!.url}/api/cloud/name`, { method: "POST", headers: h, body: JSON.stringify({ name: "ann" }) });
    // D99 (lead): an owner with no second factor set up isn't asked for one; here the answer is about the cloud instead.
    const r = await post({ "content-type": "application/json", cookie, "x-csrf-token": csrf });
    expect([r.status, ((await r.json()) as Record<string, unknown>)["code"]]).toEqual([409, "not_registered"]);
    // Set up and passed: the same.
    const o = await owner(false);
    expect((await post(o.h())).status).toBe(409);
    // Set up but not passed (a new sign-in): refused before anything else is said.
    const l2 = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify({ as: "owner" }) });
    const c2 = (l2.headers.get("set-cookie") ?? "").split(";")[0]!;
    const s2 = ((await (await fetch(`${srv!.url}/api/session`, { headers: { cookie: c2 } })).json()) as { csrfToken: string }).csrfToken;
    const r3 = await post({ "content-type": "application/json", cookie: c2, "x-csrf-token": s2 });
    expect([r3.status, await r3.json()]).toEqual([403, { error: "2fa_required" }]);
  });
});

describe("Disconnect (DELETE /api/cloud)", () => {
  const disconnect = (o: Awaited<ReturnType<typeof owner>>, init: { csrf?: boolean; cookie?: string } = {}) =>
    fetch(`${srv!.url}/api/cloud`, { method: "DELETE", headers: { cookie: init.cookie ?? o.cookie, ...(init.csrf === false ? {} : { "x-csrf-token": o.csrf }) } });
  const live = async () => {
    await boot();
    const o = await owner();
    await claim(o, "ann");
    await until(async () => (await cloudState(o.cookie))["tunnel"] === "ready");
    return o;
  };

  it("closes the tunnel, ends public sign-ins only, clears the registration and name, and the cloud deletes the instance", async () => {
    const o = await live();
    const pub = await publicSignIn("ann", o.secret);
    expect((await via("ann", "GET", "/api/session", { cookie: pub })).status).toBe(200);
    const r = await disconnect(o);
    expect([r.status, await r.json()]).toEqual([200, { disconnected: true, cloud: "deleted" }]);
    // 1. the tunnel is closed and doesn't come back
    await until(() => relay!.tunnels().length === 0);
    await new Promise((ok) => setTimeout(ok, 1500));
    expect(relay!.tunnels()).toEqual([]);
    // 2. no registration, no name
    expect(await cloudState(o.cookie)).toMatchObject({ registered: false, nameState: "none", tunnel: "off", signInReady: false });
    // 3. the public sign-in is gone, the local one stays
    expect((await via("ann", "GET", "/api/session", { cookie: pub })).status).not.toBe(200);
    expect((await fetch(`${srv!.url}/api/session`, { headers: { cookie: o.cookie } })).status).toBe(200);
    // 4. the cloud holds no instance and no name; the public address is unknown
    expect(srv!.testCloudNames!.lookup("ann")).toBeUndefined();
    await until(async () => (await via("ann", "GET", "/api/session")).status === 404);
    expect(audits()).toEqual(expect.arrayContaining(["cloud.disconnect", "cloud.disconnect_confirmed"]));
  });

  it("an old cloud sign-in token is refused afterwards", async () => {
    const o = await live();
    const start = await fetch(`${srv!.url}/api/auth/google/start`, { redirect: "manual" });
    const state = new URL(start.headers.get("location")!, "https://x.invalid").searchParams.get("state")!;
    const pre = (start.headers.getSetCookie().find((c) => c.startsWith("orcie_pre=")) ?? "").split(";")[0]!;
    const a = await fetch(`${srv!.url}/api/test/cloud/authorize?${new URLSearchParams({ state, sub: "pairwise-ada", email: "ada@example.com" })}`, { headers: { authorization: `Bearer ${token()}` } });
    const callback = ((await a.json()) as { callback: string }).callback;
    expect((await disconnect(o)).status).toBe(200);
    const r = await fetch(srv!.url + callback, { redirect: "manual", headers: { cookie: pre } });
    expect(r.headers.get("location")).toContain("signin=failed");
    expect(r.headers.getSetCookie().some((c) => c.startsWith("sid="))).toBe(false);
  });

  it("refuses without the CSRF token and when not connected; asks for no second factor (D94)", async () => {
    await boot();
    const l = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify({ as: "owner" }) });
    const cookie = (l.headers.get("set-cookie") ?? "").split(";")[0]!;
    const csrf = ((await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string }).csrfToken;
    // D94: no second-factor gate after sign-in; an owner with no code set up reaches the route (here: not connected yet).
    const noTwo = await fetch(`${srv!.url}/api/cloud`, { method: "DELETE", headers: { cookie, "x-csrf-token": csrf } });
    expect([noTwo.status, ((await noTwo.json()) as { code: string }).code]).toEqual([409, "not_registered"]);
    const o = await owner();
    expect((await disconnect(o, { csrf: false })).status).toBe(403);
    expect((await disconnect(o, { cookie: "" })).status).toBe(401);
    expect((await disconnect(o)).status).toBe(200); // registered, no name: still fine
    const again = await disconnect(o);
    expect([again.status, ((await again.json()) as { code: string }).code]).toEqual([409, "not_registered"]);
  });

  it("the cloud being down doesn't undo steps 1 to 3; the delete is retried until it goes through, and Connect waits for it", async () => {
    const o = await live();
    srv!.testCloudNames!.failDelete(true);
    const r = await disconnect(o);
    expect([r.status, await r.json()]).toEqual([200, { disconnected: true, cloud: "pending", reason: "cloud_unreachable" }]);
    await until(() => relay!.tunnels().length === 0);
    expect(await cloudState(o.cookie)).toMatchObject({ registered: false, tunnel: "off" });
    expect(openSqliteCloud(dir).pendingDelete()).toBe("inst_test");
    // Connect refuses while the cloud hasn't confirmed: a late retry could delete the new registration.
    const reg = await fetch(`${srv!.url}/api/cloud/register`, { method: "POST", headers: o.h(), body: "{}" });
    expect([reg.status, ((await reg.json()) as { code: string }).code]).toEqual([409, "disconnect_pending"]);
    // The cloud comes back: Connect finishes the delete first, then registers.
    srv!.testCloudNames!.failDelete(false);
    const reg2 = await fetch(`${srv!.url}/api/cloud/register`, { method: "POST", headers: o.h(), body: "{}" });
    expect(reg2.status).not.toBe(409);
    expect(openSqliteCloud(dir).pendingDelete()).toBeUndefined();
  });

  it("an older cloud without the delete route (a plain 404) stays pending with the reason; Disconnect never says deleted", async () => {
    const o = await live();
    srv!.testCloudNames!.oldCloud(true);
    const r = await disconnect(o);
    expect([r.status, await r.json()]).toEqual([200, { disconnected: true, cloud: "pending", reason: "cloud_not_updated" }]);
    expect(await cloudState(o.cookie)).toMatchObject({ registered: false, disconnectPending: true, disconnectReason: "cloud_not_updated" });
    expect(openSqliteCloud(dir).pendingDelete()).toBe("inst_test");
    expect(srv!.testCloudNames!.lookup("ann")).toBeDefined(); // the cloud still has it: nothing was deleted
    srv!.testCloudNames!.oldCloud(false);
    const reg = await fetch(`${srv!.url}/api/cloud/register`, { method: "POST", headers: o.h(), body: "{}" });
    expect(reg.status).not.toBe(409); // the retry reaches the new cloud first, then Connect goes on
    expect(openSqliteCloud(dir).pendingDelete()).toBeUndefined();
  });

  it("a delete the cloud never confirmed goes on after a restart", async () => {
    const o = await live();
    srv!.testCloudNames!.failDelete(true);
    expect(((await (await disconnect(o)).json()) as { cloud: string }).cloud).toBe("pending");
    await srv!.stop(); srv = undefined;
    expect(openSqliteCloud(dir).pendingDelete()).toBe("inst_test");
    await boot(true);
    const cs = openSqliteCloud(dir);
    expect(cs.registration()).toBeUndefined();
    expect(cs.pendingDelete()).toBe("inst_test"); // still waiting; the timer retries in the background
    cs.close();
  });

  it("the same key registers and claims a name again afterwards", async () => {
    const o = await live();
    const pub = await publicSignIn("ann", o.secret);
    expect((await disconnect(o)).status).toBe(200);
    expect((await fetch(`${srv!.url}/api/test/cloud/register`, { method: "POST", headers: { authorization: `Bearer ${token()}` } })).status).toBe(200);
    expect((await claim(o, "ann")).status).toBe(200);
    await until(async () => (await cloudState(o.cookie))["tunnel"] === "ready");
    // The same name is back, yet the public sign-in from before is gone for good (its row was deleted, not just unmatched); the local one stays.
    expect((await via("ann", "GET", "/api/session", { cookie: pub })).status).not.toBe(200);
    expect((await fetch(`${srv!.url}/api/session`, { headers: { cookie: o.cookie } })).status).toBe(200);
  });

  // #301 (D99 "Unlink this Orcie"), the server half. Author: automapal-orcie-fe-2.
  const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
  /** A second owner sign-in (as from another device), two-step not passed yet unless `pass` is given the owner's secret. */
  const secondOwner = async (ua?: string, pass?: string) => {
    const l = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}`, ...(ua ? { "user-agent": ua } : {}) }, body: JSON.stringify({ as: "owner" }) });
    let cookie = (l.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    let csrf = ((await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string }).csrfToken;
    if (pass) {
      const v = await fetch(`${srv!.url}/api/2fa/verify`, { method: "POST", headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, body: JSON.stringify({ code: codeAt(base32Decode(pass), Math.floor(Date.now() / 30_000) + 1) }) });
      expect(v.status).toBe(204);
      cookie = (v.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0] || cookie;
      csrf = ((await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string }).csrfToken;
    }
    return { cookie, csrf };
  };
  const sensitive = () => { const a = openSqliteAudit(dir, "default"); try { return a.recent(300).filter((e) => e.kind === "access.sensitive").map((e) => e.detail); } finally { a.close(); } };
  const notices = async (cookie: string) => ((await (await fetch(`${srv!.url}/api/notices`, { headers: { cookie } })).json()) as { notices: Array<Record<string, unknown>> }).notices;

  it("D99 unlink is a sensitive action: recorded as cloud_unlinked; a refused one records nothing (mutation: drop the record)", async () => {
    const o = await live();
    expect((await disconnect(o, { csrf: false })).status).toBe(403);
    expect(sensitive()).toEqual(["name_claimed name ann"]);
    expect((await disconnect(o)).status).toBe(200);
    expect(sensitive()).toEqual(["cloud_unlinked", "name_claimed name ann"]);
    // Not connected any more: a second unlink is refused (409) and isn't recorded again.
    expect((await disconnect(o)).status).toBe(409);
    expect(sensitive().filter((d) => d.startsWith("cloud_unlinked"))).toHaveLength(1);
  });

  it("D99 unlink from a new device raises the Needs-you notice 'cloud_unlinked' (mutation: drop the record)", async () => {
    const o = await live();
    const phone = await secondOwner(ANDROID, o.secret);
    expect((await fetch(`${srv!.url}/api/cloud`, { method: "DELETE", headers: { cookie: phone.cookie, "x-csrf-token": phone.csrf } })).status).toBe(200);
    expect(sensitive()).toContain("cloud_unlinked (new device)");
    expect((await notices(o.cookie)).filter((n) => n["action"] === "cloud_unlinked")).toEqual([expect.objectContaining({ type: "access.unusual_device", action: "cloud_unlinked", device: "Chrome on Android" })]);
  });

  it("D99 unlink: second factor set up but not passed is refused with 2fa_required; nothing is unlinked (a lock: the owner-route gate)", async () => {
    const o = await live();
    const fresh = await secondOwner();
    const r = await fetch(`${srv!.url}/api/cloud`, { method: "DELETE", headers: { cookie: fresh.cookie, "x-csrf-token": fresh.csrf } });
    expect([r.status, await r.json()]).toEqual([403, { error: "2fa_required" }]);
    expect(await cloudState(o.cookie)).toMatchObject({ registered: true, tunnel: "ready" });
    expect(sensitive().some((d) => d.startsWith("cloud_unlinked"))).toBe(false);
  });

  it("D99 unlink is owner only: a person signed in is refused and nothing is unlinked (a lock)", async () => {
    const o = await live();
    const l = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify({ as: "person", email: "bob@example.com" }) });
    const cookie = (l.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    const csrf = ((await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as { csrfToken?: string }).csrfToken ?? "";
    const r = await fetch(`${srv!.url}/api/cloud`, { method: "DELETE", headers: { cookie, "x-csrf-token": csrf } });
    expect(r.status).not.toBe(200);
    expect(await cloudState(o.cookie)).toMatchObject({ registered: true, tunnel: "ready" });
    expect(srv!.testCloudNames!.lookup("ann")).toBeDefined();
  });

  it("D99 unlink: the tunnel closes before the cloud is asked to delete (and hold) the name, even when the cloud never answers (a lock)", async () => {
    const o = await live();
    srv!.testCloudNames!.failDelete(true);
    expect(((await (await disconnect(o)).json()) as { cloud: string }).cloud).toBe("pending");
    await until(() => relay!.tunnels().length === 0);
    // The cloud still has the name (no delete, so no hold yet), and the public address already answers nobody.
    expect(srv!.testCloudNames!.lookup("ann")).toBeDefined();
    expect(await cloudState(o.cookie)).toMatchObject({ tunnel: "off" });
  });
});

describe("Connect with a name (the name is typed once)", () => {
  const connect = (o: Awaited<ReturnType<typeof owner>>, body: unknown) =>
    fetch(`${srv!.url}/api/cloud/register`, { method: "POST", headers: o.h(), body: JSON.stringify(body) });
  const audit = () => { const a = openSqliteAudit(dir, "default"); try { return a.recent(200).map((e) => `${e.kind} ${e.detail}`); } finally { a.close(); } };

  it("D94: the name from Connect is claimed at Google's return, with no second name screen; the relay then knows it", async () => {
    await boot();
    const o = await owner(false);
    const r = await connect(o, { name: "ann" });
    expect(r.status).toBe(200);
    expect(srv!.testCloudNames!.lastRegister()).toMatchObject({ name: "ann" });
    srv!.testCloudNames!.approveConnect({ sub: "111", email: "owner@example.com" });
    await until(async () => (await cloudState(o.cookie))["tunnel"] === "ready");
    expect(await cloudState(o.cookie)).toMatchObject({ registered: true, name: "ann", nameState: "active" });
    expect(audit().filter((l) => l.startsWith("cloud.name_active"))).toEqual(["cloud.name_active ann"]);
    // The registration alone writes no name at the cloud (the relay answered name_unknown): the claim does.
    expect(audit().filter((l) => l.startsWith("cloud.name_claimed"))).toEqual(["cloud.name_claimed ann"]);
    expect(srv!.testCloudNames!.lookup("ann")?.instanceId).toBe("inst_test");
  });

  it("D99 claim route: a first name is active in the reply (no approve link), audited as name_claimed; a rename is pending with its link, then active once approved, with no second claim", async () => {
    await boot();
    const o = await owner(false);
    expect((await connect(o, {})).status).toBe(200); // linked, no name
    await until(async () => (await cloudState(o.cookie))["registered"] === true);
    const s0 = (await (await fetch(`${srv!.url}/api/session`, { headers: { cookie: o.cookie } })).json()) as Record<string, unknown>;
    expect(s0["cloud"]).toMatchObject({ linked: true, name: null });
    expect((s0["cloud"] as Record<string, unknown>)["nameState"]).toBeUndefined();
    const first = await claim(o, "ann");
    expect([first.status, await first.json()]).toEqual([200, { name: { value: "ann", state: "active" } }]);
    expect(audit().filter((l) => l.startsWith("access.sensitive"))).toEqual(["access.sensitive name_claimed name ann"]);
    await until(() => relay!.tunnels().join() === "ann");
    // A rename waits for the owner at the cloud: pending, with the link; the old name stays active meanwhile.
    srv!.testCloudNames!.hold(true);
    const re = await claim(o, "bea");
    const rb = await re.json() as Record<string, unknown>;
    expect(rb).toMatchObject({ name: { value: "bea", state: "pending" }, approveUrl: expect.any(String) });
    const s1 = (await (await fetch(`${srv!.url}/api/session`, { headers: { cookie: o.cookie } })).json()) as Record<string, unknown>;
    expect(s1["cloud"]).toMatchObject({ linked: true, nameState: "pending", name: `ann.${DOMAIN}` });
    // The owner approves at the cloud: the poll picks it up, the name turns active and the tunnel moves, with no new claim.
    srv!.testCloudNames!.hold(false);
    await until(() => relay!.tunnels().join() === "bea", 10_000);
    expect(audit().filter((l) => l.startsWith("cloud.name_claimed"))).toEqual(["cloud.name_claimed bea", "cloud.name_claimed ann"]);
    expect(audit()).toContain("cloud.name_active ann -> bea");
  });

  it("a tunnel state change that arrives after stop() is ignored: nothing is written to the closed audit database", async () => {
    await boot();
    const o = await owner();
    await claim(o, "ann");
    await until(async () => (await cloudState(o.cookie))["tunnel"] === "ready");
    const late = tunnelOpts.last!.onState!;
    await srv!.stop(); srv = undefined;
    expect(() => late({ kind: "ready" })).not.toThrow();
  });

  it("D99 repair: a name another instance holds now is refused on start, not kept active; the tunnel stays down and nothing is claimed", async () => {
    const keep = newInProcessCloudKeep();
    await boot(false, keep);
    const o = await owner(); // the session is kept in the data folder across the restart
    await srv!.stop(); srv = undefined;
    const cs = openSqliteCloud(dir); cs.setNameState({ active: "ann" }); cs.close();
    keep.names.set("inst_other", { name: "ann", revoked: false }); // someone else claimed it meanwhile
    // The relay still routes `ann` to this instance (a cached lookup), so its tunnel opens before the cloud answers the check.
    relayAs = { name: "ann", instanceId: "inst_test", key: keep.instances.get("inst_test")! };
    keep.nameCheckDelayMs = 1500;
    try {
      await boot(true, keep);
      await until(() => relay!.tunnels().join() === "ann");
      const health = () => new Promise<number>((resolve) => {
        const u = new URL(srv!.publicListenUrl!);
        const r = request({ host: u.hostname, port: u.port, path: "/api/health", headers: { host: `ann.${DOMAIN}`, "orcie-client-ip": "192.0.2.1" } }, (res) => { res.resume(); resolve(res.statusCode!); });
        r.on("error", () => resolve(0)); r.setTimeout(3000, () => { r.destroy(); resolve(-1); }); r.end();
      });
      expect(await health()).toBe(200); // the public address answers while the name is still believed to be ours
      await until(() => audit().some((l) => l.startsWith("cloud.name_lost")));
      // QA: the tunnel closes and the public listener no longer answers for the name.
      await until(() => relay!.tunnels().length === 0);
      expect(await health()).not.toBe(200);
    } finally { relayAs = undefined; keep.nameCheckDelayMs = 0; }
    expect(await cloudState(o.cookie)).toMatchObject({ nameState: "refused", nameError: "name_taken" });
    expect((await cloudState(o.cookie))["address"]).toBeUndefined();
    expect(relay!.tunnels()).toEqual([]);
    expect(audit().some((l) => l.startsWith("cloud.name_claimed"))).toBe(false);
  }, 30_000); // lead: a broken version fails fast instead of stalling the run

  it("D99 repair: an Orcie left holding a name the cloud doesn't know claims it once on start; a later start doesn't claim again", async () => {
    const keep = newInProcessCloudKeep();
    await boot(false, keep);
    await owner(); // registered at the (kept) cloud, no name there
    await srv!.stop(); srv = undefined;
    // What the D94 Connect bug left: the name active locally, no `names` row at the cloud.
    const cs = openSqliteCloud(dir); cs.setNameState({ active: "ann" }); cs.close();
    await boot(true, keep);
    await until(() => relay!.tunnels().join() === "ann");
    expect(keep.names.get("inst_test")?.name).toBe("ann");
    const claims = () => audit().filter((l) => l.startsWith("cloud.name_claimed") || l.startsWith("cloud.name_repair"));
    expect(claims()).toEqual(["cloud.name_claimed ann", "cloud.name_repair ann"]);
    // The cloud knows the name now: the next start claims nothing.
    await srv!.stop(); srv = undefined;
    await boot(true, keep);
    await until(() => relay!.tunnels().join() === "ann");
    await new Promise((r) => setTimeout(r, 200));
    expect(claims()).toEqual(["cloud.name_claimed ann", "cloud.name_repair ann"]);
  });

  it("D94: a name taken first by someone else: Connect ends with name_taken and nothing is registered; the owner picks another", async () => {
    await boot();
    const o = await owner(false);
    expect((await connect(o, { name: "ann" })).status).toBe(200);
    srv!.testCloudNames!.approveConnect({ sub: "111", email: "owner@example.com", taken: true });
    await until(async () => (await cloudState(o.cookie))["connectError"] === "name_taken");
    expect(await cloudState(o.cookie)).toMatchObject({ registered: false, nameState: "none" });
    expect(audit().some((l) => l.startsWith("cloud.name_claimed"))).toBe(false);
  });

  it("claiming the name that is already on its way answers with that claim; the cloud isn't asked twice", async () => {
    await boot();
    const o = await owner(false);
    expect((await connect(o, {})).status).toBe(200); // registered without a name (as an Orcie connected before D94)
    await until(async () => (await cloudState(o.cookie))["registered"] === true);
    srv!.testCloudNames!.hold(true); // the owner hasn't approved the name yet
    expect((await claim(o, "ann")).status).toBe(200);
    await until(async () => (await cloudState(o.cookie))["nameState"] === "pending");
    const first = (await cloudState(o.cookie))["nameApproveUrl"];
    const again = await claim(o, "ann");
    expect([again.status, await again.json()]).toEqual([200, { name: { value: "ann", state: "pending" }, approveUrl: first }]);
    expect(audit().filter((l) => l.startsWith("cloud.name_claimed"))).toEqual(["cloud.name_claimed ann"]);
    // another name is a new claim, as before
    expect((await claim(o, "bea")).status).toBe(200);
    expect(audit().filter((l) => l.startsWith("cloud.name_claimed"))).toHaveLength(2);
  });

  it("no name registers as before, and claims nothing", async () => {
    await boot();
    const o = await owner(false);
    expect((await connect(o, {})).status).toBe(200);
    expect(srv!.testCloudNames!.lastRegister()).not.toHaveProperty("name");
    await until(async () => (await cloudState(o.cookie))["registered"] === true);
    await new Promise((ok) => setTimeout(ok, 200));
    expect(await cloudState(o.cookie)).toMatchObject({ nameState: "none" });
    expect(audit().some((l) => l.startsWith("cloud.name_claimed"))).toBe(false);
  });

  it("a bad or reserved name, or another field, is refused before anything reaches the cloud", async () => {
    await boot();
    const o = await owner(false);
    for (const [body, code] of [[{ name: "A" }, "name_invalid"], [{ name: "www" }, "name_reserved"], [{ name: "ann", x: 1 }, "bad_request"], [{ name: 5 }, "bad_request"]] as const) {
      const r = await connect(o, body);
      expect([r.status, ((await r.json()) as { code: string }).code]).toEqual([400, code]);
    }
    expect(srv!.testCloudNames!.lastRegister()).toBeUndefined();
  });
});

