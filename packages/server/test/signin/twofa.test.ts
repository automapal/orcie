import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { base32Decode, base32Encode, codeAt, matchStep } from "../../src/domain/totp.js";

describe("TOTP (RFC 6238)", () => {
  it("matches the RFC test vector and round-trips base32", () => {
    const key = Buffer.from("12345678901234567890");
    expect(codeAt(key, Math.floor(59 / 30))).toBe("287082"); // RFC 6238, T=59, last 6 digits of 94287082
    expect(codeAt(key, Math.floor(1111111109 / 30))).toBe("081804");
    expect(base32Decode(base32Encode(key)).equals(key)).toBe(true);
  });
  it("accepts the previous, current and next step only, and never a step at or before the last used one", () => {
    const key = Buffer.from("12345678901234567890");
    const now = 1_000_000 * 30_000;
    expect(matchStep(key, codeAt(key, 1_000_000 - 1), now, 0)).toBe(1_000_000 - 1);
    expect(matchStep(key, codeAt(key, 1_000_000 + 1), now, 0)).toBe(1_000_000 + 1);
    expect(matchStep(key, codeAt(key, 1_000_000 + 2), now, 0)).toBeUndefined();
    expect(matchStep(key, codeAt(key, 1_000_000), now, 1_000_000)).toBeUndefined();
    expect(matchStep(key, "12345", now, 0)).toBeUndefined();
  });
});

let dir: string, keyDir: string, srv: RunningServer, now: number;
const clock = { now: () => new Date(now) };
const keyPath = () => join(keyDir, "automapal-orcie", "server.key");
const start = (extra: Record<string, unknown> = {}) => startServer({ port: 0, dataDir: dir, testLogin: true, clock, serverKeyPath: keyPath(), ...extra });
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "orcie-2fa-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-2fa-key-"));
  now = Date.parse("2026-12-04T10:00:00Z");
  srv = await start();
});
afterEach(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); rmSync(keyDir, { recursive: true, force: true }); });

const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
class Client {
  cookie = ""; csrf = "";
  async req(method: string, route: string, body?: unknown, headers: Record<string, string> = {}) {
    const h: Record<string, string> = { ...headers };
    if (this.cookie) h["cookie"] = this.cookie;
    if (method !== "GET" && this.csrf) h["x-csrf-token"] = this.csrf;
    if (body !== undefined) h["content-type"] = "application/json";
    const r = await fetch(srv.url + route, { method, headers: h, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const set = r.headers.get("set-cookie");
    if (set) this.cookie = set.split(";")[0]!;
    const text = await r.text(); let json: any; try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: r.status, json };
  }
  async session() { const s = await this.req("GET", "/api/session"); if (s.status === 200) this.csrf = s.json.csrfToken; return s.json; }
}
async function login() {
  const c = new Client();
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify({ as: "owner" }) });
  c.cookie = (r.headers.get("set-cookie") ?? "").split(";")[0]!;
  await c.session();
  return c;
}
const code = (secret: string, at = now) => codeAt(base32Decode(secret), Math.floor(at / 30_000));
async function enroll() {
  const c = await login();
  const e = await c.req("POST", "/api/2fa/enroll", {});
  expect(e.status).toBe(200);
  const conf = await c.req("POST", "/api/2fa/confirm", { code: code(e.json.secret) });
  expect(conf.status).toBe(200);
  await c.session();
  now += 30_000;
  return { c, secret: e.json.secret as string, recovery: conf.json.recoveryCodes as string[] };
}

describe("GET /api/session features (frontend's start-up calls)", () => {
  it("each flag is on exactly when its routes are served: off means the route answers 501", async () => {
    const c = await login();
    const all = (await c.session()).features as { requests: boolean; files: boolean; browser: boolean; vault: boolean; vm: boolean; invites: boolean; exports: boolean; drain: boolean; twoFactor: boolean };
    expect(Object.keys(all).sort()).toEqual(["browser", "drain", "exports", "files", "invites", "requests", "twoFactor", "vault", "vm"]);
    expect(all.exports).toBe(true); // D131: an owner's session (the routes also need two-step: 403 before it, never 501)
    expect(all.vm).toBe(false); // no VM engine wired (D79: only Orcie's own Colima profile); system-vm.test covers it on
    expect(all.vault).toBe(true); // VAULT_ENABLED is on: agents can use their granted vault entries
    expect(all.browser).toBe(false); // BROWSER_AVAILABLE is off: the browser routes answer 409 browser_off, not 501
    await c.req("POST", "/api/agents", { name: "Brw", providerId: "fake" });
    const off = await c.req("GET", "/api/agents/brw/browser");
    expect([off.status, off.json.code]).toEqual([409, "browser_off"]); // off: browser_off, never 501
    const { browser: _b, vault: _v, vm: _vm, ...f } = all;
    const probes = { requests: "/api/requests?state=open", files: "/api/files/f_0000000000000000000000", invites: "/api/peers/invites", exports: "/api/exports", drain: "/api/drain", twoFactor: "/api/2fa" } as const; // D98: no record wired here
    for (const [k, path] of Object.entries(probes)) {
      const st = (await c.req("GET", path)).status;
      expect({ k, served: st !== 501 }).toEqual({ k, served: f[k as keyof typeof f] });
    }
  });
});

describe("owner 2FA over HTTP (spec 04 section 2, scenarios 16 and 17)", () => {
  it("is not required before enrolling; enrolling returns a secret and an otpauth URI, and makes the key file mode 600", async () => {
    const c = await login();
    expect(await c.session()).toMatchObject({ secondFactorRequired: false, secondFactorEnrolled: false, secondFactorPassed: true });
    expect((await c.req("GET", "/api/agents")).status).toBe(200);
    const e = await c.req("POST", "/api/2fa/enroll", {});
    expect(e.json.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(e.json.otpauthUri).toMatch(/^otpauth:\/\/totp\/.+secret=/);
    expect(statSync(keyPath()).mode & 0o777).toBe(0o600);
    expect(statSync(join(keyDir, "automapal-orcie")).mode & 0o777).toBe(0o700);
    expect((await c.req("POST", "/api/2fa/confirm", { code: "000000" })).json).toEqual({ error: "bad_code" });
  });

  it("QA #89: a second Start before confirming replaces the first secret; only the new one confirms", async () => {
    const c = await login();
    const first = await c.req("POST", "/api/2fa/enroll", {});
    const second = await c.req("POST", "/api/2fa/enroll", {});
    expect(second.status).toBe(200);
    expect(second.json.secret).not.toBe(first.json.secret);
    expect((await c.req("POST", "/api/2fa/confirm", { code: code(first.json.secret) })).json).toMatchObject({ error: "bad_code" });
    const ok = await c.req("POST", "/api/2fa/confirm", { code: code(second.json.secret) });
    expect(ok.status).toBe(200);
    now += 30_000;
  });
  it("confirm returns 10 recovery codes, rotates the cookie and signs out every other session", async () => {
    const other = await login();
    const c = await login();
    const before = c.cookie;
    const e = await c.req("POST", "/api/2fa/enroll", {});
    const conf = await c.req("POST", "/api/2fa/confirm", { code: code(e.json.secret) });
    expect(conf.json.recoveryCodes).toHaveLength(10);
    expect(new Set(conf.json.recoveryCodes).size).toBe(10);
    expect(c.cookie).not.toBe(before);
    const stale = new Client(); stale.cookie = before;
    expect((await stale.req("GET", "/api/session")).status).toBe(401);
    expect((await other.req("GET", "/api/session")).status).toBe(401);
    expect(await c.session()).toMatchObject({ secondFactorRequired: true, secondFactorEnrolled: true, secondFactorPassed: true });
    expect((await c.req("GET", "/api/agents")).status).toBe(200);
    expect((await c.req("POST", "/api/2fa/enroll", {})).json).toEqual({ error: "already_enrolled" });
  });

  it("gates every owner route, unknown routes and the stream for a session that has not passed, with only the refusal", async () => {
    await enroll();
    const c = await login();
    expect(await c.session()).toMatchObject({ secondFactorRequired: true, secondFactorPassed: false });
    for (const [m, r] of [["GET", "/api/agents"], ["GET", "/api/conversations"], ["GET", "/api/events"], ["GET", "/api/nothing"], ["POST", "/api/rooms"]] as const) {
      const x = await c.req(m, r, m === "POST" ? { title: "x", agentIds: [] } : undefined);
      expect([r, x.status, x.json]).toEqual([r, 403, { error: "2fa_required" }]);
    }
    expect((await c.req("GET", "/api/2fa")).json).toEqual({ recoveryCodesLeft: 10 });
    const again = await c.req("POST", "/api/2fa/enroll", {});
    expect(again.json).toEqual({ error: "already_enrolled" }); // no new secret for a session that has not passed
    expect((await c.req("POST", "/api/session/logout", {})).status).toBe(204);
  });

  it("resume (U8, spec 06.2) needs a session that passed 2FA; once passed, pause and resume are one call each with no code", async () => {
    const { secret } = await enroll();
    const c = await login();
    expect((await c.req("POST", "/api/resume", {})).json).toEqual({ error: "2fa_required" });
    expect((await c.req("POST", "/api/resume", {})).status).toBe(403);
    expect((await c.req("POST", "/api/2fa/verify", { code: code(secret) })).status).toBe(204);
    await c.session(); // the cookie rotated
    expect((await c.req("POST", "/api/pause", {})).json).toMatchObject({ paused: true });
    expect((await c.req("POST", "/api/resume", {})).json).toEqual({ paused: false });
  });

  it("verify passes and rotates; a used step is refused, also after a restart", async () => {
    const { secret } = await enroll();
    const c = await login();
    const before = c.cookie;
    const good = code(secret);
    expect((await c.req("POST", "/api/2fa/verify", { code: good })).status).toBe(204);
    expect(c.cookie).not.toBe(before);
    await c.session();
    expect((await c.req("GET", "/api/agents")).status).toBe(200);
    await srv.stop(); srv = await start();
    const d = await login();
    expect((await d.req("POST", "/api/2fa/verify", { code: good })).json).toEqual({ error: "bad_code" });
    expect((await d.req("POST", "/api/2fa/verify", { code: good, recoveryCode: "x" })).json).toEqual({ error: "bad_code" });
  });

  it("passing ends only the other sessions that have not passed", async () => {
    const { c: passed, secret } = await enroll();
    const pending = await login();
    const c = await login();
    expect((await c.req("POST", "/api/2fa/verify", { code: code(secret) })).status).toBe(204);
    expect((await pending.req("GET", "/api/session")).status).toBe(401);
    expect((await passed.req("GET", "/api/agents")).status).toBe(200);
  });

  it("a recovery code works once", async () => {
    const { recovery } = await enroll();
    const c = await login();
    expect((await c.req("POST", "/api/2fa/verify", { recoveryCode: recovery[0] })).status).toBe(204);
    await c.session();
    expect((await c.req("GET", "/api/2fa")).json).toEqual({ recoveryCodesLeft: 9 });
    const d = await login();
    expect((await d.req("POST", "/api/2fa/verify", { recoveryCode: recovery[0] })).json).toEqual({ error: "bad_code" });
    expect((await d.req("POST", "/api/2fa/verify", { recoveryCode: recovery[1]!.toUpperCase() })).status).toBe(204);
  });

  it("five wrong codes lock it, for a correct code and a recovery code too, across a restart, until 15 minutes pass", async () => {
    const { secret, recovery } = await enroll();
    for (let i = 0; i < 5; i++) expect((await (await login()).req("POST", "/api/2fa/verify", { code: code(secret, now + 600_000) })).json).toEqual({ error: "bad_code" });
    const c = await login();
    for (const body of [{ code: code(secret) }, { recoveryCode: recovery[0] }]) {
      const r = await c.req("POST", "/api/2fa/verify", body);
      expect([r.status, r.json]).toEqual([429, { error: "too_many_attempts", retryAfter: 900 }]);
    }
    await srv.stop(); srv = await start();
    const d = await login();
    expect((await d.req("POST", "/api/2fa/verify", { code: code(secret) })).status).toBe(429);
    now += 16 * 60_000;
    expect((await d.req("POST", "/api/2fa/verify", { code: code(secret) })).status).toBe(204);
  });

  it("locks one session after 5 failures there, with the same answer", async () => {
    const { secret } = await enroll();
    const c = await login();
    for (let i = 0; i < 5; i++) await c.req("POST", "/api/2fa/verify", { code: "000000" });
    expect((await c.req("POST", "/api/2fa/verify", { code: code(secret) })).json).toEqual({ error: "too_many_attempts", retryAfter: 900 });
  });

  it("a missing or replaced key keeps the gate shut: 503 2fa_key_unavailable, never no-2FA", async () => {
    const { secret } = await enroll();
    await srv.stop();
    rmSync(keyPath());
    srv = await start();
    const c = await login();
    expect(await c.session()).toMatchObject({ secondFactorRequired: true, secondFactorPassed: false });
    expect((await c.req("POST", "/api/2fa/verify", { code: code(secret) })).json).toEqual({ error: "2fa_key_unavailable" });
    expect((await c.req("GET", "/api/agents")).status).toBe(403);
    await srv.stop();
    writeFileSync(keyPath(), Buffer.alloc(32, 7).toString("base64"), { mode: 0o600 });
    srv = await start();
    const d = await login();
    const r = await d.req("POST", "/api/2fa/verify", { code: code(secret) });
    expect([r.status, r.json]).toEqual([503, { error: "2fa_key_unavailable" }]);
  });

  it("2fa-reset needs a local request and the service token, removes 2FA and signs the owner out everywhere", async () => {
    const { c } = await enroll();
    expect((await fetch(`${srv.url}/api/2fa/reset`, { method: "POST" })).status).toBe(401);
    expect((await fetch(`${srv.url}/api/2fa/reset`, { method: "POST", headers: { authorization: "Bearer nope" } })).status).toBe(401);
    expect((await fetch(`${srv.url}/api/2fa/reset`, { method: "POST", headers: { authorization: `Bearer ${token()}` } })).status).toBe(204);
    expect((await c.req("GET", "/api/session")).status).toBe(401);
    const d = await login();
    expect(await d.session()).toMatchObject({ secondFactorRequired: false, secondFactorEnrolled: false });
  });

  it("with require2fa, a new owner must enroll first", async () => {
    await srv.stop(); srv = await start({ require2fa: true });
    const c = await login();
    expect(await c.session()).toMatchObject({ secondFactorRequired: true, secondFactorEnrolled: false, secondFactorPassed: false });
    expect((await c.req("GET", "/api/agents")).status).toBe(403);
    const e = await c.req("POST", "/api/2fa/enroll", {});
    expect((await c.req("POST", "/api/2fa/confirm", { code: code(e.json.secret) })).status).toBe(200);
    await c.session();
    expect((await c.req("GET", "/api/agents")).status).toBe(200);
  });

  it("refuses a key file inside the data folder", async () => {
    await expect(startServer({ port: 0, dataDir: dir + "-k", serverKeyPath: join(dir + "-k", "server.key") })).rejects.toThrow(/outside the data folder/);
    rmSync(dir + "-k", { recursive: true, force: true });
  });
});
