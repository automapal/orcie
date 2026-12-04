import { spawn, type ChildProcess } from "node:child_process";
import { createHmac } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";

// Owner 2FA, spec 04 section 2: scenarios 16 and 17, black box over HTTP.
// Each describe runs its own server with its own data folder and a temporary HOME, so enrolling here never touches the
// suite's shared server or a real key file. Codes are computed from the secret that enroll returns (RFC 6238, SHA-1).
// Written before the server (L2.1): every test is marked as expected to fail until it lands; remove the test.fail lines then.
const PENDING = "L2.1 owner 2FA server not on main yet (routes answer 501)";

const ROOT = path.resolve(__dirname, "../../..");
const freePort = () => new Promise<number>((res, rej) => { const s = net.createServer(); s.once("error", rej); s.listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); }); });

function base32(s: string): Buffer {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; let bits = 0, v = 0; const out: number[] = [];
  for (const c of s.replace(/=+$/, "").toUpperCase()) { v = (v << 5) | A.indexOf(c); bits += 5; if (bits >= 8) { out.push((v >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
/** The 6-digit code for the 30-second step that holds `ms`. */
function totp(secret: string, ms: number): string {
  const step = Math.floor(ms / 30_000); const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", base32(secret)).update(msg).digest(); const o = h[h.length - 1]! & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000)).padStart(6, "0");
}

/** A minimal owner client: cookie jar, CSRF and Origin. */
class Client {
  cookie = ""; csrf = "";
  constructor(readonly port: number) {}
  get base() { return `http://127.0.0.1:${this.port}`; }
  async req(method: string, route: string, body?: unknown, extra: Record<string, string> = {}) {
    const headers: Record<string, string> = { ...extra };
    if (this.cookie) headers.cookie = this.cookie;
    if (method !== "GET") { headers.origin = this.base; if (this.csrf) headers["x-csrf-token"] = this.csrf; }
    if (body !== undefined) headers["content-type"] = "application/json";
    const r = await fetch(this.base + route, { method, headers, redirect: "manual", ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const set = r.headers.getSetCookie();
    if (set.length) this.cookie = set.map((c) => c.split(";")[0]).join("; ");
    const text = await r.text(); let json: any; try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: r.status, json, text };
  }
  async session() { const s = await this.req("GET", "/api/session"); if (s.status === 200) this.csrf = s.json.csrfToken; return s; }
}

/** One isolated server: start, restart on the same data and HOME, stop. */
function harness() {
  const h = { dir: "", home: "", port: 0, server: undefined as ChildProcess | undefined, offsetMs: 0 };
  const token = () => fs.readFileSync(path.join(h.dir, "service-token"), "utf8").trim();
  const start = async () => {
    try { fs.rmSync(path.join(h.dir, "service-token")); } catch { /* first start */ }
    h.server = spawn(process.execPath, ["--no-warnings", "packages/server/dist/main.js"], {
      cwd: ROOT, stdio: "ignore",
      env: { PATH: process.env.PATH, HOME: h.home, XDG_CONFIG_HOME: path.join(h.home, ".config"), ORCIE_TEST_LOGIN: "1", ORCIE_DATA_DIR: h.dir, ORCIE_PORT: String(h.port), ORCIE_HOST: "127.0.0.1", ORCIE_WEB_DIR: "apps/web/dist", ORCIE_WORKSPACE: "qa-2fa" },
    });
    await expect.poll(async () => (await fetch(`http://127.0.0.1:${h.port}/api/health`).catch(() => undefined))?.status, { timeout: 20_000 }).toBe(200);
    await expect.poll(() => fs.existsSync(path.join(h.dir, "service-token"))).toBe(true);
    h.offsetMs = 0; // the test clock is in memory: a restart starts it again at real time
  };
  const stop = async () => { const s = h.server; h.server = undefined; if (!s || s.exitCode !== null) return; const gone = new Promise((r) => s.once("exit", r)); s.kill("SIGTERM"); await gone; };
  const login = async () => {
    const c = new Client(h.port);
    expect((await c.req("POST", "/api/test/login", { as: "owner" }, { authorization: `Bearer ${token()}` })).status).toBe(200);
    await c.session();
    return c;
  };
  const advance = async (ms: number) => {
    expect((await fetch(`http://127.0.0.1:${h.port}/api/test/clock`, { method: "POST", headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" }, body: JSON.stringify({ advanceMs: ms }) })).status).toBe(200);
    h.offsetMs += ms;
  };
  const now = () => Date.now() + h.offsetMs;
  return { h, token, start, stop, login, advance, now,
    setup: async () => { h.dir = fs.mkdtempSync(path.join(os.tmpdir(), "orcie-2fa-")); h.home = fs.mkdtempSync(path.join(os.tmpdir(), "orcie-2fa-home-")); h.port = await freePort(); await start(); },
    teardown: async () => { await stop(); for (const d of [h.dir, h.home]) if (d) fs.rmSync(d, { recursive: true, force: true }); } };
}

/** Enroll and confirm on this session; returns the secret and recovery codes. Leaves the clock on a fresh step. */
async function enroll(c: Client, x: ReturnType<typeof harness>) {
  const e = await c.req("POST", "/api/2fa/enroll", {});
  expect(e.status, e.text).toBe(200);
  expect(e.json.secret).toMatch(/^[A-Z2-7]{16,64}$/);
  expect(e.json.otpauthUri).toMatch(/^otpauth:\/\/totp\//);
  const conf = await c.req("POST", "/api/2fa/confirm", { code: totp(e.json.secret, x.now()) });
  expect(conf.status, conf.text).toBe(200);
  expect(conf.json.recoveryCodes).toHaveLength(10);
  expect((await c.session()).json.secondFactorPassed, "confirm passes 2FA for this browser").toBe(true);
  await x.advance(30_000); // the confirm step is used up
  return { secret: e.json.secret as string, recovery: conf.json.recoveryCodes as string[] };
}

test.describe("scenario 16: owner routes need an owner session that passed 2FA", () => {
  test.describe.configure({ mode: "serial", timeout: 120_000 });
  const x = harness();
  test.beforeAll(x.setup);
  test.afterAll(x.teardown);
  let secret = ""; let recovery: string[] = [];

  test("before enrolling nothing is required; enrolling and confirming pass 2FA and rotate the session", async () => {
    test.fail(true, PENDING);
    const c = await x.login();
    const s = (await c.session()).json;
    expect(s).toMatchObject({ secondFactorRequired: false, secondFactorEnrolled: false });
    const before = c.cookie;
    ({ secret, recovery } = await enroll(c, x));
    expect(c.cookie, "confirm rotates the session cookie").not.toBe(before);
    const old = new Client(x.h.port); old.cookie = before;
    expect((await old.req("GET", "/api/agents")).status, "the pre-confirm cookie no longer works").toBe(401);
    expect((await c.req("GET", "/api/agents")).status).toBe(200);
  });

  test("a session that has not passed 2FA gets 403 2fa_required with no data, no stream, and cannot re-enroll", async () => {
    test.fail(true, PENDING);
    const c = await x.login();
    expect((await c.session()).json).toMatchObject({ secondFactorRequired: true, secondFactorEnrolled: true, secondFactorPassed: false });
    for (const [method, route, body] of [["GET", "/api/agents"], ["GET", "/api/conversations"], ["GET", "/api/conversations/dm-hr/messages"], ["POST", "/api/rooms", { title: "x", agentIds: [] }], ["PATCH", "/api/agents/hr", { profile: { role: "x" } }], ["GET", "/api/nothing-here"]] as const) {
      const r = await c.req(method, route, body);
      expect(r.status, `${method} ${route}`).toBe(403);
      expect(r.json, `${method} ${route} carries only the refusal`).toEqual({ error: "2fa_required" });
    }
    const ev = await c.req("GET", "/api/events");
    expect(ev.status, "the event stream is refused").toBe(403);
    const again = await c.req("POST", "/api/2fa/enroll", {});
    expect(again.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(again.json ?? {})).not.toMatch(/secret|otpauth/i);
    expect((await c.req("GET", "/api/2fa")).status, "2FA details are behind the gate too, or empty").not.toBe(500);
    expect((await c.req("POST", "/api/session/logout", {})).status, "sign-out is allowed").toBeLessThan(400);
  });

  test("the service token alone never stands in for an owner session", async () => {
    const r = await fetch(`http://127.0.0.1:${x.h.port}/api/agents`, { headers: { authorization: `Bearer ${x.token()}` } });
    expect([401, 403, 404]).toContain(r.status);
  });

  test("verify with a code passes 2FA and rotates the session; the same step cannot be used again", async () => {
    test.fail(true, PENDING);
    const c = await x.login();
    const code = totp(secret, x.now());
    const before = c.cookie;
    expect((await c.req("POST", "/api/2fa/verify", { code })).status).toBe(204);
    expect(c.cookie, "verify rotates the session").not.toBe(before);
    await c.session();
    expect((await c.req("GET", "/api/agents")).status).toBe(200);
    const d = await x.login();
    const replay = await d.req("POST", "/api/2fa/verify", { code });
    expect(replay.status, "a used step is refused").toBeGreaterThanOrEqual(400);
    expect(replay.json).toEqual({ error: "bad_code" });
  });

  test("a recovery code works once, then is spent", async () => {
    test.fail(true, PENDING);
    const c = await x.login();
    expect((await c.req("POST", "/api/2fa/verify", { recoveryCode: recovery[0] })).status).toBe(204);
    await c.session();
    expect((await c.req("GET", "/api/2fa")).json).toEqual({ recoveryCodesLeft: 9 });
    const d = await x.login();
    expect((await d.req("POST", "/api/2fa/verify", { recoveryCode: recovery[0] })).json).toEqual({ error: "bad_code" });
  });
});

test.describe("scenario 17: five wrong codes lock verification, even for a correct code, across a restart", () => {
  test.describe.configure({ mode: "serial", timeout: 120_000 });
  const x = harness();
  test.beforeAll(x.setup);
  test.afterAll(x.teardown);
  let secret = ""; let recovery: string[] = [];

  test("five wrong codes, then a correct code and a recovery code both get the same 429", async () => {
    test.fail(true, PENDING);
    ({ secret, recovery } = await enroll(await x.login(), x));
    // Spread over sessions, so it is the account limit (5), not the session limit, that trips.
    for (let i = 0; i < 5; i++) {
      const c = await x.login();
      const wrong = totp(secret, x.now() + 10 * 60_000); // a real code, but for a step far outside the window
      expect((await c.req("POST", "/api/2fa/verify", { code: wrong })).json).toEqual({ error: "bad_code" });
    }
    const c = await x.login();
    const locked = await c.req("POST", "/api/2fa/verify", { code: totp(secret, x.now()) });
    expect(locked.status).toBe(429);
    expect(locked.json).toEqual({ error: "too_many_attempts", retryAfter: 900 });
    const rec = await c.req("POST", "/api/2fa/verify", { recoveryCode: recovery[1] });
    expect(rec.status, "a lockout refuses recovery codes too").toBe(429);
    expect(rec.json).toEqual({ error: "too_many_attempts", retryAfter: 900 });
    expect((await c.req("GET", "/api/agents")).status, "still gated").toBe(403);
  });

  test("the lock survives a restart, and lifts after the 15-minute window", async () => {
    test.fail(true, PENDING);
    await x.stop(); await x.start();
    const c = await x.login();
    const r = await c.req("POST", "/api/2fa/verify", { code: totp(secret, x.now()) });
    expect(r.status, "locked after the restart").toBe(429);
    expect(r.json).toEqual({ error: "too_many_attempts", retryAfter: 900 });
    await x.advance(16 * 60_000);
    const ok = await c.req("POST", "/api/2fa/verify", { code: totp(secret, x.now()) });
    expect(ok.status, ok.text).toBe(204);
  });

  test("a lost key file keeps the gate shut and says so: 503 2fa_key_unavailable, never no-2FA", async () => {
    test.fail(true, PENDING);
    await x.stop();
    const keys = fs.readdirSync(path.join(x.h.home, ".config"), { recursive: true }).map(String).filter((f) => f.endsWith("server.key"));
    expect(keys, "the key file lives under the config folder, outside the data folder").toHaveLength(1);
    expect(fs.statSync(path.join(x.h.home, ".config", keys[0]!)).mode & 0o777).toBe(0o600);
    fs.rmSync(path.join(x.h.home, ".config", keys[0]!));
    await x.start();
    const c = await x.login();
    expect((await c.session()).json).toMatchObject({ secondFactorRequired: true, secondFactorPassed: false });
    const v = await c.req("POST", "/api/2fa/verify", { code: totp(secret, x.now()) });
    expect(v.status).toBe(503);
    expect(v.json).toEqual({ error: "2fa_key_unavailable" });
    expect((await c.req("GET", "/api/agents")).status).toBe(403);
  });
});
